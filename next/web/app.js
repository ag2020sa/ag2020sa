import { createEngine } from './engine.js';

{
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const NA = '<span class="mute">—</span>';
  const PENDING = '<span class="mute" title="DexScreener يفهرس العملة عادة خلال دقيقة من إطلاقها">يُفهرس…</span>';
  const waitingVol = (r) => r.m.volSrc !== 'live' && !r.m.dexAt && Date.now() - r.createdAt < 3 * 60_000;
  const volCell = (fmt) => (r) => (waitingVol(r) ? PENDING : fmt(r));

  const usd = (v) => {
    if (!isNum(v)) return NA;
    const a = Math.abs(v), s = v < 0 ? '-' : '';
    const t = a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K' : a.toFixed(a >= 100 ? 0 : 2);
    return `<span class="num">${s}$${t}</span>`;
  };
  const pct = (v, sign = false) => isNum(v) ? `<span class="num ${sign ? (v > 0 ? 'up' : v < 0 ? 'down' : '') : ''}">${sign && v > 0 ? '+' : ''}${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%</span>` : NA;
  const times = (v) => isNum(v) ? `<span class="num">${v.toFixed(2)}×</span>` : NA;
  const int = (v) => isNum(v) ? `<span class="num">${Math.round(v).toLocaleString('en-US')}</span>` : NA;
  const sol = (v) => isNum(v) ? `<span class="num">${v.toFixed(v >= 100 ? 1 : 3)} SOL</span>` : NA;
  const acc = (v) => v === 'new' ? '<span class="new">بداية جديدة</span>' : isNum(v) ? `<span class="num ${v > 1 ? 'up' : v < 1 ? 'down' : ''}">${v.toFixed(2)}×</span>` : NA;
  const age = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `${s}ث`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}د ${s % 60}ث`;
    return `${Math.floor(m / 60)}س ${m % 60}د`;
  };

  // أعمدة الجدول = مؤشرات المستند (القسم 1) وعلاقاته (القسم 2)
  const COLS = [
    { id: 'coin', ar: 'العملة', key: (r) => r.name, cell: (r) => coinCell(r) },
    { id: 'age', ar: 'العمر', key: (r) => -r.createdAt, cell: (r) => `<span class="age">${age(Date.now() - r.createdAt)}</span>` },
    { id: 'mc', ar: 'القيمة السوقية', en: 'Market Cap', key: (r) => r.m.mc, cell: (r) => usd(r.m.mc) },
    { id: 'liq', ar: 'السيولة الحقيقية', en: 'Liquidity', key: (r) => r.m.liq, cell: (r) => usd(r.m.liq) },
    { id: 'liqMc', ar: 'السيولة / القيمة', en: 'Liq / MC', key: (r) => r.m.liqMc, cell: (r) => pct(r.m.liqMc) },
    { id: 'vol5', ar: 'فوليوم 5د', en: 'm5 Volume', key: (r) => r.m.vol5, cell: volCell((r) => usd(r.m.vol5)) },
    { id: 'acc', ar: 'التسارع', en: 'V5 / V prev5', key: (r) => r.m.acc === 'new' ? Infinity : r.m.acc, cell: (r) => acc(r.m.acc) },
    { id: 'net', ar: 'صافي الشراء 5د', en: 'Net Buy', key: (r) => r.m.netBuy, cell: (r) => r.m.netBuy == null ? NA : `<span class="${r.m.netBuy > 0 ? 'up' : r.m.netBuy < 0 ? 'down' : ''}">${usd(r.m.netBuy)}</span>` },
    { id: 'nbr', ar: 'نسبة صافي الشراء', en: 'Net Buy Ratio', key: (r) => r.m.netBuyRatio, cell: (r) => pct(r.m.netBuyRatio, true) },
    { id: 'volLiq', ar: 'الفوليوم / السيولة', en: 'V5 / Liq', key: (r) => r.m.volLiq, cell: (r) => pct(r.m.volLiq) },
    { id: 'volMc', ar: 'الفوليوم / القيمة', en: 'V5 / MC', key: (r) => r.m.volMc, cell: (r) => pct(r.m.volMc) },
    { id: 'txs', ar: 'الصفقات 5د', en: 'TXs', key: (r) => r.m.txs5, cell: volCell((r) => int(r.m.txs5)) },
    { id: 'ub', ar: 'مشترون فريدون 5د', en: 'Unique Buyers', key: (r) => r.m.uniqueBuyers5, cell: volCell((r) => int(r.m.uniqueBuyers5)) },
    { id: 'vol', ar: 'الفوليوم الكلي', en: 'Volume 24h', key: (r) => r.m.vol24, cell: (r) => usd(r.m.vol24) },
  ];

  const S = { rows: [], status: null, phase: 'curve', sort: 'new', col: 'mc', dir: -1, q: '', paused: false, order: null, open: null, seen: new Set(), first: true };

  // صفحة العملة في Axiom: عنوان الزوج (حساب منحنى الربط قبل التخرج، ومجمع PumpSwap بعده)
  function axiomUrl(r) {
    const pair = r.m.phase === 'amm' ? (r.ammPool || (r.pair && r.pair !== r.curve ? r.pair : null) || r.curve) : (r.curve || r.pair);
    return pair ? `https://axiom.trade/meme/${encodeURIComponent(pair)}?chain=sol` : null;
  }
  function axBtn(r) {
    const u = axiomUrl(r);
    return u ? `<a class="ax" href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="افتح العملة في Axiom" aria-label="افتح ${esc(r.name || 'العملة')} في Axiom">AX<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 8l4-4M5 4h3v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></a>` : '';
  }

  function coinCell(r) {
    const mono = esc((r.symbol || r.name || r.mint).slice(0, 2).toUpperCase());
    const img = r.image ? `<img class="av" src="${esc(r.image)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'av',textContent:'${mono}'}))">` : `<span class="av">${mono}</span>`;
    const tags = (r.mayhem ? '<span class="tag" title="وضع Mayhem: وكيل آلي يتداول أول 24 ساعة">Mayhem</span>' : '') +
      (r.source === 'chain' ? '<span class="tag" title="لم تصل من البث فاستُردت من البلوكتشين">مُستردة</span>' : '') +
      (r.source === 'backfill' ? '<span class="tag" title="انطلقت قبل فتح الصفحة؛ مؤشرات الخمس دقائق تكتمل بعد 5 دقائق من الفتح">قبل الفتح</span>' : '');
    const short = r.mint.slice(0, 4) + '…' + r.mint.slice(-4);
    return `<div class="coin">${img}<div><div class="nm">${esc(r.name || short)}${tags}</div><div class="sy">${r.symbol ? '$' + esc(r.symbol) : esc(short)}</div></div>${axBtn(r)}</div>`;
  }

  function renderHead() {
    $('#head').innerHTML = COLS.map((c) => {
      const on = S.sort === 'col' && S.col === c.id;
      return `<th data-col="${c.id}" class="${on ? 'on' : ''}">${c.ar}${on ? (S.dir < 0 ? ' ▾' : ' ▴') : ''}${c.en ? `<small>${c.en}</small>` : ''}</th>`;
    }).join('');
  }

  function view() {
    const q = S.q.trim().toLowerCase();
    let rows = S.rows.filter((r) => r.m.phase === S.phase);
    if (q) rows = rows.filter((r) => (r.name + ' ' + r.symbol + ' ' + r.mint).toLowerCase().includes(q));
    if (S.paused && S.order) {
      const pos = new Map(S.order.map((m, i) => [m, i]));
      return rows.sort((a, b) => (pos.get(a.mint) ?? -1) - (pos.get(b.mint) ?? -1));
    }
    if (S.sort === 'new') rows.sort((a, b) => b.createdAt - a.createdAt);
    else if (S.sort === 'old') rows.sort((a, b) => a.createdAt - b.createdAt);
    else {
      const col = COLS.find((c) => c.id === S.col);
      const k = (r) => { const v = col.key(r); return typeof v === 'number' && !Number.isNaN(v) ? v : null; };
      rows.sort((a, b) => {
        const x = k(a), y = k(b);
        if (x == null && y == null) return b.createdAt - a.createdAt;
        if (x == null) return 1; if (y == null) return -1;
        return (x - y) * S.dir;
      });
    }
    return rows;
  }

  function render() {
    const rows = view();
    S.order = rows.map((r) => r.mint);
    $('#n-curve').textContent = S.rows.filter((r) => r.m.phase === 'curve').length;
    $('#n-amm').textContent = S.rows.filter((r) => r.m.phase === 'amm').length;
    const shown = rows.slice(0, 400);
    $('#rows').innerHTML = shown.map((r) => {
      const fresh = !S.first && !S.seen.has(r.mint);
      return `<tr data-mint="${esc(r.mint)}" class="${fresh ? 'fresh' : ''}">${COLS.map((c) => `<td class="${c.id === 'coin' || c.id === 'age' ? '' : 'n'}">${c.cell(r)}</td>`).join('')}</tr>`;
    }).join('');
    for (const r of S.rows) S.seen.add(r.mint);
    S.first = false;
    $('#empty').style.display = rows.length ? 'none' : '';
    $('#empty').textContent = S.phase === 'amm' ? 'لا توجد عملة متخرجة منذ بدء التتبع بعد.' : 'بانتظار أول عملة تنطلق…';
    renderStatus();
  }

  function renderStatus() {
    const s = S.status; if (!s) return;
    const now = Date.now();
    const d = (st, at) => st === 'live' && at && now - at < 60_000 ? 'live' : String(st || '').startsWith('error') ? 'err' : 'wait';
    const L = s.live || {};
    const ch = (c) => !c ? 'wait' : c.status === 'live' ? 'live' : String(c.status || '').startsWith('error') || c.status === 'no-ack' || c.status === 'closed' ? 'err' : 'wait';
    const tr = L.trades || {};
    const trDot = !tr.shards ? 'wait' : tr.live === tr.shards ? 'live' : tr.live ? 'wait' : 'err';
    $('#status').innerHTML = [
      `<span class="pill" title="بث سولانا المباشر (اتصالان): كل إطلاق على pump.fun لحظة حدوثه"><i class="dot ${[ch(L.creates), ch(L.creates2)].includes('live') ? 'live' : ch(L.creates)}"></i>الإطلاقات</span>`,
      `<span class="pill" title="بث سولانا المباشر: احتياطي كل منحنى ربط بعد كل تغيير (السيولة والقيمة السوقية)"><i class="dot ${ch(L.curves)}"></i>المنحنيات</span>`,
      s.liveTrades ? `<span class="pill" title="بث سولانا المباشر: كل صفقة لكل عملة (الفوليوم والصفقات والمشترون)"><i class="dot ${trDot}"></i>الصفقات <span class="num">${tr.subs ?? 0}</span></span>` : '',
      s.backfill === 'running' ? `<span class="pill"><i class="dot wait"></i>جلب ما قبل الفتح…</span>` : '',
      `<span class="pill" title="إطلاقات رصدها البلوكتشين منذ فتح الصفحة / منها ما استُرد لأنه لم يصل من البث"><i class="dot ${s.chain === 'live' ? 'live' : s.chain === 'disabled' ? '' : String(s.chain).startsWith('error') ? 'err' : 'wait'}"></i>اكتمال: <span class="num">${s.chainCreates} / ${s.chainRecovered}</span></span>`,
      `<span class="pill"><i class="dot ${d(s.dex, s.dexAt)}"></i>DexScreener</span>`,
      `<span class="pill"><i class="dot ${d(s.gt, s.gtAt)}"></i>GeckoTerminal</span>`,
      `<span class="pill">SOL ${isNum(s.solUsd) ? `<span class="num">$${s.solUsd.toFixed(2)}</span>` : '—'}</span>`,
      `<span class="pill">مفتوحة منذ ${age(now - s.startedAt)}</span>`,
    ].join('');
  }

  function liqSrcText(m) {
    if (m.liqSrc === 'chain') return `من احتياطي منحنى الربط على البلوكتشين (يتحدث لحظة كل صفقة) · آخر تغيّر قبل ${age(Date.now() - m.chainAt)}`;
    if (m.liqSrc === 'pool') return 'رصيد SOL في مجمع PumpSwap (DexScreener)';
    if (m.liqSrc === 'derived') return 'مشتق من السعر بثوابت منحنى هذه العملة (بانتظار قراءة البلوكتشين)';
    return 'غير متاح بعد';
  }

  // ===== لوحة تفاصيل العملة: المستند كاملاً على هذه العملة =====
  async function openDetail(mint) {
    S.open = mint;
    $('#drawer').classList.add('open'); $('#drawer').setAttribute('aria-hidden', 'false');
    await loadDetail();
  }
  function closeDetail() { S.open = null; $('#drawer').classList.remove('open'); $('#drawer').setAttribute('aria-hidden', 'true'); }

  async function loadDetail() {
    if (!S.open) return;
    const r = engine.detail(S.open);
    if (!r) { $('#detail').innerHTML = '<p class="note">خرجت العملة من مدة التتبع.</p>'; return; }
    const m = r.m, el = $('#drawer'), top = el.scrollTop;
    const pair = r.pair ? esc(r.pair) : '';
    const row = (k, v, f = '') => `<tr><td>${k}${f ? `<div class="f">${f}</div>` : ''}</td><td>${v}</td></tr>`;
    const real = isNum(m.realSol) ? m.realSol : null;
    $('#detail').innerHTML = `
      <div class="dh">${coinCell(r).replace('class="coin"', 'class="coin" style="min-width:0"')}</div>
      <div class="addr">${esc(r.mint)}</div>
      <div class="links">
        ${axiomUrl(r) ? `<a href="${esc(axiomUrl(r))}" target="_blank" rel="noopener noreferrer">Axiom</a>` : ''}
        <a href="https://pump.fun/coin/${esc(r.mint)}" target="_blank" rel="noopener">pump.fun</a>
        <a href="https://dexscreener.com/solana/${esc(r.mint)}" target="_blank" rel="noopener">DexScreener</a>
        <a href="https://solscan.io/token/${esc(r.mint)}" target="_blank" rel="noopener">Solscan</a>
        ${r.dev ? `<a href="https://solscan.io/account/${esc(r.dev)}" target="_blank" rel="noopener">محفظة المطور</a>` : ''}
      </div>
      <p class="note">العمر ${age(Date.now() - r.createdAt)} · ${m.phase === 'amm' ? 'تخرّجت إلى PumpSwap' : 'على منحنى pump.fun'}${r.mayhem ? ' · وضع Mayhem (وكيل آلي يتداول أول 24 ساعة)' : ''}</p>

      <h3>1. المؤشرات الأساسية</h3>
      <table class="kv">
        ${row('القيمة السوقية', usd(m.mc), 'Market Cap = السعر × المعروض')}
        ${row('السيولة الحقيقية', real != null ? `${usd(m.liq)} <span class="mute">(${sol(real)})</span>` : NA, 'Liquidity — لا تساوي مبلغ الخروج الممكن · ' + liqSrcText(m))}
        ${row('الفوليوم', usd(m.vol24), m.volSrc === 'live' && m.tradeCov != null && m.tradeCov <= r.createdAt ? 'Volume — إجمالي التداول منذ الإطلاق (كل صفقاتها على البلوكتشين)' : 'Volume — إجمالي التداول (24 ساعة)')}
        ${row('فوليوم 5 دقائق', usd(m.vol5), 'm5 Volume')}
        ${row('صافي الشراء 5د', m.netBuy == null ? NA : usd(m.netBuy), 'Net Buy = الشراء − البيع')}
        ${row('عدد الصفقات 5د', int(m.txs5), `TXs — شراء ${int(m.buys5)} · بيع ${int(m.sells5)}`)}
        ${row('الهولدرز', NA, 'Holders — لا يوجد مصدر مجاني لحظي لكل عملة')}
        ${row('المشترون الفريدون 5د', int(m.uniqueBuyers5), 'Unique Buyers')}
      </table>

      <h3>2. العلاقات الرياضية الأساسية</h3>
      <table class="kv">
        ${row('أ. الفوليوم 5د / السيولة', pct(m.volLiq), 'Volume 5m / Liquidity — سرعة دوران التداول مقابل السيولة')}
        ${row('ب. السيولة / القيمة السوقية', pct(m.liqMc), 'Liquidity / Market Cap — عمق السيولة النسبي')}
        ${row('ج. الفوليوم 5د / القيمة السوقية', pct(m.volMc), 'Volume 5m / Market Cap — كثافة النشاط')}
        ${row('د. نسبة صافي الشراء', pct(m.netBuyRatio, true), '(BuyVol − SellVol) / (BuyVol + SellVol)')}
        ${row('هـ. تسارع الفوليوم', acc(m.acc), 'V(last 5m) / V(previous 5m)')}
      </table>
      ${m.acc === 'new' ? '<p class="note">الفوليوم السابق صفر، فلا تُحسب النسبة بالقسمة عليه، ويُعلَّم النشاط كبداية جديدة (المستند ص3).</p>' : ''}

      <h3>3. الاحتياطيات: الحقيقية مقابل الافتراضية</h3>
      <table class="kv">
        ${m.phase === 'curve' && isNum(m.vSol) ? row('احتياطي SOL الافتراضي (للتسعير)', sol(m.vSol), isNum(m.V0) ? `يشمل ${m.V0.toFixed(2)} SOL افتراضية ليست أموالاً حقيقية` : '') : ''}
        ${row('احتياطي SOL الحقيقي', real != null ? sol(real) : NA, liqSrcText(m))}
        ${m.phase === 'curve' && isNum(m.progress) ? row('تقدم منحنى الربط', `${pct(m.progress)}<div class="bar"><i style="width:${(m.progress * 100).toFixed(1)}%"></i></div>`, 'نسبة المباع من التوكنات الحقيقية في المنحنى') : ''}
        ${row('شراء المطور عند الإطلاق', r.init && r.init.sol ? sol(r.init.sol) : NA)}
      </table>

      <h3>4. الحاسبة (المستند ص6) بقيم هذه العملة الآن</h3>
      <table class="kv">
        ${row('Market Cap', usd(m.mc))}
        ${row('Liquidity', usd(m.liq))}
        ${row('Buy Volume 5m', usd(m.buy5))}
        ${row('Sell Volume 5m', usd(m.sell5))}
        ${row('Previous 5m Volume', isNum(m.prev5) ? usd(m.prev5) : NA)}
        ${row('Volume 5m', usd(m.vol5), 'Buy + Sell')}
        ${row('Volume / Liquidity', times(m.volLiq))}
        ${row('Liquidity / Market Cap', pct(m.liqMc))}
        ${row('Volume 5m / Market Cap', pct(m.volMc))}
        ${row('Net Buy', m.netBuy == null ? NA : usd(m.netBuy), 'Buy − Sell')}
        ${row('Net Buy Ratio', pct(m.netBuyRatio, true), 'Net Buy / Volume 5m')}
        ${row('Volume Acceleration', acc(m.acc), 'Volume 5m / Previous 5m Volume')}
        ${row('Suspected Volume Share / Adjusted Volume', '<span class="mute">غير مطبّق</span>', 'يتطلب تحليل المحافظ (القسم 3–4) — متوقف بطلبك')}
      </table>
      ${m.volSrc === 'live'
        ? `<p class="note">الفوليوم والصفقات والمشترون وصافي الشراء محسوبة من صفقات البلوكتشين نفسها (حدث TradeEvent لكل صفقة) لحظة حدوثها: الشراء = مجموع مبالغ الشراء، البيع = مجموع مبالغ البيع، خلال آخر 5 دقائق. سجل صفقات هذه العملة كامل ${m.tradeCov != null && m.tradeCov <= r.createdAt ? 'منذ إطلاقها' : 'منذ ' + age(Date.now() - m.tradeCov) + ' (قبل ذلك من DexScreener)'} · صفقات معروفة: ${int(r.tradesKnown)}.</p>`
        : `<p class="note">صافي الشراء = تغيّر احتياطي SOL الحقيقي خلال آخر 5 دقائق (من البلوكتشين)، ثم: الشراء = (الفوليوم + الصافي) ÷ 2، البيع = (الفوليوم − الصافي) ÷ 2.${m.flowNote ? ' (تم ضبط الصافي ليبقى ضمن الفوليوم بسبب فرق توقيت المصادر.)' : ''}</p>
      <p class="note">الفوليوم والصفقات من DexScreener (هذه العملة غير مغطاة ببث الصفقات بعد${m.phase === 'amm' ? '، لأنها تخرّجت' : ''}): ${m.dexAt ? 'آخر تحديث قبل ' + age(Date.now() - m.dexAt) : 'لم تُفهرس بعد'} · المشترون الفريدون: ${m.gtAt ? 'GeckoTerminal قبل ' + age(Date.now() - m.gtAt) : 'بانتظار GeckoTerminal'}</p>`}
      ${pair ? `<p class="addr">pool: ${pair}</p>` : ''}`;
    el.scrollTop = top;
  }

  // ===== الأحداث =====
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === b));
    S.phase = b.dataset.phase; S.order = null; render();
  }));
  $('#sort').addEventListener('change', (e) => { S.sort = e.target.value; renderHead(); render(); });
  $('#head').addEventListener('click', (e) => {
    const th = e.target.closest('th'); if (!th) return;
    const id = th.dataset.col;
    if (id === 'age') { S.sort = S.sort === 'new' ? 'old' : 'new'; $('#sort').value = S.sort; }
    else { if (S.sort === 'col' && S.col === id) S.dir *= -1; else { S.col = id; S.dir = -1; } S.sort = 'col'; $('#sort').value = 'col'; }
    renderHead(); render();
  });
  $('#q').addEventListener('input', (e) => { S.q = e.target.value; render(); });
  $('#pause').addEventListener('click', (e) => {
    S.paused = !S.paused; e.target.classList.toggle('on', S.paused);
    e.target.textContent = S.paused ? 'استئناف الترتيب' : 'تجميد الترتيب'; render();
  });
  $('#rows').addEventListener('click', (e) => { if (e.target.closest('a')) return; const tr = e.target.closest('tr'); if (tr) openDetail(tr.dataset.mint); });
  $('#close').addEventListener('click', closeDetail);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });

  renderHead();
  const engine = createEngine();
  engine.start();
  window.MI = { snapshot: () => engine.snapshot(), detail: (m) => engine.detail(m), trades: (m) => engine.trades(m) }; // للتحقق الآلي فقط
  const tick = () => {
    const d = engine.snapshot();
    S.rows = d.rows; S.status = d.status;
    render();
    if (S.open) loadDetail();
  };
  tick();
  setInterval(tick, 1000);
}
