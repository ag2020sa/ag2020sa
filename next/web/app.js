import { createEngine } from './engine.js';

{
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const NA = '<span class="mute">—</span>';
  const PENDING = '<span class="mute" title="DexScreener يفهرس العملة عادة خلال دقيقة من إطلاقها">يُفهرس…</span>';
  const waitingVol = (r) => r.m.volSrc !== 'live' && !r.m.dexAt && Date.now() - r.createdAt < 3 * 60_000;
  const volCell = (fmt) => (r) => (waitingVol(r) ? PENDING : fmt(r));
  // مفتاح Helius: من هذا المتصفح (إن لُصق فيه)، وإلا من ملف منشور مع الصفحة فيعمل في كل المتصفحات تلقائياً.
  // الملف مرمّز ترميزاً خفيفاً فقط حتى لا تلتقطه برامج جمع المفاتيح الآلية؛ الحماية الحقيقية قفل المفتاح على نطاق الصفحة في Helius.
  const KEY_LS = 'mi.heliusKey';
  const KEY_FILE = '/ag2020sa/key.txt';
  const REPO = 'ag2020sa/ag2020sa', PAGES_BRANCH = 'gh-pages';
  const localKey = () => { try { return localStorage.getItem(KEY_LS) || ''; } catch { return ''; } };
  const encodeKey = (k) => btoa(k.split('').reverse().join(''));
  const decodeKey = (t) => { try { return atob(String(t).trim()).split('').reverse().join(''); } catch { return ''; } };
  const validKey = (k) => /^[A-Za-z0-9_-]{16,100}$/.test(k);
  async function siteKey() {
    const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 2500);
    try {
      const r = await fetch(KEY_FILE + '?t=' + Date.now(), { cache: 'no-store', signal: ac.signal });
      if (!r.ok) return '';
      const k = decodeKey(await r.text());
      return validKey(k) ? k : '';
    } catch { return ''; } finally { clearTimeout(tm); }
  }
  const SITE_KEY = await siteKey();
  const KEY = localKey() || SITE_KEY;
  const KEY_SRC = localKey() ? 'local' : SITE_KEY ? 'site' : 'none';
  const getKey = () => KEY;
  const ORG_WHY = {
    off: ['—', 'يحتاج مفتاح Helius المجاني: اضغط «الفوليوم الحقيقي: أضف مفتاح» في الشريط العلوي'],
    pending: ['يُجمع…', 'تُجمع صفقات العملة من البلوكتشين (ثوانٍ)'],
    window: ['قريباً', 'سجل صفقاتها مكتمل منذ أقل من 5 دقائق؛ يظهر عند اكتمال نافذة كاملة'],
    amm: ['—', 'بعد التخرج: صفقات PumpSwap غير مغطاة'],
  };
  // الفوليوم الحقيقي 5د: بعد استبعاد الصفقات المشبوهة، وتغيّره عن الـ5 دقائق السابقة (▲/▼)، ونسبته من الفوليوم الكلي
  function orgChg(m) {
    const c = m.orgChg;
    if (c === 'new') return ` <span class="num orgc up" title="لم يكن فيه فوليوم حقيقي في الـ5 دقائق السابقة">▲ جديد</span>`;
    if (!isNum(c)) return '';
    const v = Math.round(c * 100);
    const cls = v > 0 ? 'up' : v < 0 ? 'down' : 'mute';
    const txt = Math.abs(v) >= 1000 ? (v / 100).toFixed(0) + '×' : Math.abs(v) + '%';
    return ` <span class="num orgc ${cls}" title="التغيّر عن الـ5 دقائق السابقة (${isNum(m.orgPrev5) ? '$' + Math.round(m.orgPrev5).toLocaleString('en-US') : '—'})">${v > 0 ? '▲' : v < 0 ? '▼' : '='}${txt}</span>`;
  }
  function orgCell(r) {
    const m = r.m;
    if (isNum(m.orgVol5)) {
      const p = isNum(m.orgPct) ? Math.round(m.orgPct * 100) : null;
      const cls = p == null ? '' : p >= 80 ? 'up' : p < 50 ? 'down' : 'warn';
      const ap = m.orgApprox ? '<span class="mute" title="تُجلب صفقات فاتت البث؛ الرقم تقريبي حتى يكتمل">≈</span>' : '';
      return `${ap}${usd(m.orgVol5)}${orgChg(m)}${p == null ? '' : ` <span class="num orgp ${cls}" title="نسبة الفوليوم غير المصنف كمشبوه من الفوليوم الكلي">${p}%</span>`}`;
    }
    const w = ORG_WHY[m.orgWhy] || ['—', ''];
    return `<span class="mute" title="${esc(w[1])}">${w[0]}</span>`;
  }

  // السكور: فرصة الهجرة من 100 حسب عوامل الدراسات (src/core/score.js)
  const SCORE_WHY = {
    off: ['—', 'يحتاج مفتاح Helius المجاني (بث صفقات كل عملة)'],
    pending: ['يُجمع…', 'تُجمع صفقات العملة من البلوكتشين (ثوانٍ)'],
    history: ['—', 'رُصدت بعد إطلاقها: السكور يحتاج سجل صفقاتها كاملاً منذ الإطلاق'],
    amm: ['هاجرت', 'هاجرت إلى PumpSwap'],
  };
  const SCORE_PARTS = [['progress', 'SOL المحبوس'], ['velocity', 'السرعة'], ['organic', 'الحقيقي'], ['devBuy', 'شراء المطور'], ['name', 'الاسم'], ['devBehavior', 'سلوك المطور']];
  const scoreCls = (v) => v >= 70 ? 'up' : v >= 40 ? 'warn' : 'down';
  function scoreCell(r) {
    const s = r.m.score;
    if (s && isNum(s.score)) {
      const tip = SCORE_PARTS.filter(([k]) => s.parts[k]).map(([k, n]) => `${n} ${Math.round(s.parts[k].pts)}/${s.parts[k].max}`).join(' · ');
      return `<span class="num score ${scoreCls(s.score)}" title="${esc(tip)}">${s.score}</span>`;
    }
    const w = SCORE_WHY[r.m.scoreWhy] || ['—', ''];
    return `<span class="mute" title="${esc(w[1])}">${w[0]}</span>`;
  }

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
    { id: 'score', ar: 'السكور', en: 'من 100', key: (r) => r.m.score?.score ?? null, cell: scoreCell },
    { id: 'mc', ar: 'القيمة السوقية', en: 'Market Cap', key: (r) => r.m.mc, cell: (r) => usd(r.m.mc) },
    { id: 'liq', ar: 'السيولة الحقيقية', en: 'Liquidity', key: (r) => r.m.liq, cell: (r) => usd(r.m.liq) },
    { id: 'liqMc', ar: 'السيولة / القيمة', en: 'Liq / MC', key: (r) => r.m.liqMc, cell: (r) => pct(r.m.liqMc) },
    { id: 'vol5', ar: 'فوليوم 5د', en: 'm5 Volume', key: (r) => r.m.vol5, cell: volCell((r) => usd(r.m.vol5)) },
    { id: 'org', ar: 'الفوليوم الحقيقي 5د', en: getKey() ? 'Real Volume · ▲▼ عن السابقة' : 'يحتاج مفتاح Helius', key: (r) => r.m.orgVol5, cell: orgCell },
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
    const ts = s.tradeStream || {}, cp = ts.complete;
    const pct = cp == null || (ts.curveOk || 0) + (ts.tail || 0) < 20 ? '' : `<span class="num">${cp >= 0.9995 ? '100' : (cp * 100).toFixed(1)}%</span>`;
    $('#status').innerHTML = [
      `<span class="pill" title="بث سولانا المباشر (اتصالان): كل إطلاق على pump.fun لحظة حدوثه"><i class="dot ${[ch(L.creates), ch(L.creates2)].includes('live') ? 'live' : ch(L.creates)}"></i>الإطلاقات</span>`,
      `<span class="pill" title="بث سولانا المباشر: احتياطي كل منحنى ربط بعد كل تغيير (السيولة والقيمة السوقية)"><i class="dot ${ch(L.curves)}"></i>المنحنيات</span>`,
      s.liveTrades
        ? `<button type="button" class="pill keybtn" title="بث صفقات كل عملة عبر Helius (${tr.subs ?? 0} من ${tr.wanted ?? 0} عملة مؤكد، ${tr.live ?? 0} من ${tr.shards ?? 0} اتصال حي). النسبة = تغيّرات المنحنيات التي وصلت صفقتها من البث مباشرة (${ts.curveOk ?? 0} من ${(ts.curveOk || 0) + (ts.tail || 0)})؛ الفائت يُجلب من البلوكتشين تلقائياً، والعملة التي يفوتها بثها يُعاد اشتراكها. إعادات الاتصال ${tr.reconnects ?? 0} · مرفوض أُعيد ${tr.rejectMoves ?? 0} · أعيد لفوات ${tr.missMoves ?? 0} · نُقل من اتصال معطل ${tr.rescued ?? 0} · جلب في الانتظار ${s.fill?.queued ?? 0}. اضغط لتغيير المفتاح"><i class="dot ${trDot}"></i>الصفقات <span class="num">${tr.subs ?? 0}</span> ${pct}</button>`
        : `<button type="button" class="pill keybtn warnpill" title="الفوليوم الحقيقي يحتاج بث كل صفقة بمحفظتها: أضف مفتاح Helius المجاني"><i class="dot"></i>الفوليوم الحقيقي: أضف مفتاح</button>`,
      s.backfill === 'running' ? `<span class="pill"><i class="dot wait"></i>جلب ما قبل الفتح…</span>` : '',
      `<span class="pill" title="إطلاقات رصدها البلوكتشين منذ فتح الصفحة / منها ما استُرد لأنه لم يصل من البث"><i class="dot ${s.chain === 'live' ? 'live' : s.chain === 'disabled' ? '' : String(s.chain).startsWith('error') ? 'err' : 'wait'}"></i>اكتمال: <span class="num">${s.chainCreates} / ${s.chainRecovered}</span></span>`,
      `<span class="pill"><i class="dot ${d(s.dex, s.dexAt)}"></i>DexScreener</span>`,
      `<span class="pill"><i class="dot ${d(s.gt, s.gtAt)}"></i>GeckoTerminal</span>`,
      `<span class="pill">SOL ${isNum(s.solUsd) ? `<span class="num">$${s.solUsd.toFixed(2)}</span>` : '—'}</span>`,
      `<span class="pill">مفتوحة منذ ${age(now - s.startedAt)}</span>`,
    ].join('');
  }

  const row = (k, v, f = '') => `<tr><td>${k}${f ? `<div class="f">${f}</div>` : ''}</td><td>${v}</td></tr>`;

  // القسم 5: الفوليوم الحقيقي — تفصيل المستبعد حسب القاعدة
  function orgSection(r, m) {
    const o = m.org;
    if (!o) {
      const w = ORG_WHY[m.orgWhy] || ['—', 'غير متاح'];
      return `<h3>5. الفوليوم الحقيقي (بعد استبعاد المشبوه)</h3><p class="note">${w[1] || 'غير متاح لهذه العملة الآن.'}</p>`;
    }
    const u = (x) => usd(x * o.usd);
    const sis = o.ringSisters || [];
    const n = sis.length, others = n === 1 ? 'عملة أخرى' : n === 2 ? 'عملتين أخريين' : n <= 10 ? `${n} عملات أخرى` : `${n} عملة أخرى`;
    const RING_TXT = `نفس المحافظ تتداول هذه العملة و${others} معاً${n ? ': ' + esc(sis.slice(0, 6).join('، ')) + (n > 6 ? '…' : '') : ''} (8 محافظ مشتركة على الأقل ونصف محافظ العملة الأصغر)`;
    const R = [
      ['dev', 'صفقات المطور نفسه', 'شراء الإطلاق والتصريف من محفظة منشئ العملة — طلب داخلي'],
      ['launchBundle', 'حزمة الإطلاق', 'محافظ اشترت في نفس بلوك الإنشاء (Bundle مع المطور)'],
      ['devFunded', 'محافظ مرتبطة بالمطور بالتمويل', 'أول SOL لها جاء من المطور أو ممول المطور أو من محافظ حزمة الإطلاق أو ممولها'],
      ['fundCluster', 'عنقود محافظ بممول واحد', '3 محافظ أو أكثر أول SOL لها من نفس المصدر، أو محفظتان منه تشتري إحداهما وتبيع الأخرى (Bitquery 2026)'],
      ['sharedRing', 'محافظ مشتركة مع عملات أخرى (حلقة)', RING_TXT],
      ['atomic', 'شراء وبيع في نفس المعاملة', 'نفس المحفظة (WT1 — Meme Coin Factories, CCS 2026)'],
      ['atomicMulti', 'محافظ متعددة في معاملة واحدة', 'المعاملة الواحدة يوقّعها كل أصحابها → نفس الجهة'],
      ['sandwich', 'هجوم ساندويتش (MEV)', 'محفظة اشترت قبل مشترٍ آخر مباشرة وباعت نفس الكمية بعده في نفس البلوك (استدلالات Qin, Zhou & Gervais)'],
      ['fastRoundTrip', 'ذهاب وعودة خلال 5 ثوانٍ', 'نفس المحفظة ونفس الكمية والسعر (WT2 — CCS 2026)'],
      ['repeatPairs', 'أزواج شراء/بيع متكررة', '3 أزواج متطابقة أو أكثر بفرق أقل من 1% (Chainalysis 2025)'],
      ['zeroRisk', 'محفظة صفرية المخاطرة', 'مجموع شرائها ≈ مجموع بيعها (±2%) — Midsummer 2025 وBitquery 2026'],
      ['roundTrip', 'ذهاب وعودة بدون ربح', 'باعت نفس الكمية التي اشترتها بنفس السعر تقريباً (±2%) — نمط بوتات الفوليوم بمحافظ متجددة'],
      ['botChurn', 'بوت تداول متكرر', '8 صفقات أو أكثر خلال 5 دقائق في الجهتين (Bitquery 2026)'],
      ['dust', 'صفقات غبار', 'أقل من 0.001 SOL لتضخيم عدد الصفقات (CCS 2026)'],
    ];
    const rules = R.filter(([k]) => o.byRule[k] > 0).map(([k, name, how]) => row(name, `${u(o.byRule[k])} <span class="mute num">${pct(o.byRule[k] / o.sol)} · ${int(o.byRuleN[k])} صفقة</span>`, how)).join('');
    const fc = isNum(o.fundCheckedSol) && o.sol > 0 ? o.fundCheckedSol / o.sol : null;
    return `<h3>5. الفوليوم الحقيقي (بعد استبعاد المشبوه)</h3>
      <table class="kv">
        ${row('الفوليوم الكلي 5د', u(o.sol), `${int(o.trades)} صفقة من ${int(o.wallets)} محفظة`)}
        ${row('الفوليوم الحقيقي 5د', `${u(o.orgSol)} <span class="mute num">${pct(o.sol ? o.orgSol / o.sol : null)}</span>`, `${int(o.orgTrades)} صفقة من ${int(o.orgWallets)} محفظة غير مصنفة كمشبوهة`)}
        ${rules || row('المستبعد', '<span class="mute">لا شيء</span>', 'لم تُكتشف أي صفقة مشبوهة في آخر 5 دقائق')}
        ${row('محافظ مشبوهة', `${int(o.flaggedWallets)} من ${int(o.wallets)}`)}
        ${row('فحص تمويل المحافظ', fc == null ? NA : pct(fc), 'نسبة الفوليوم الذي عُرف مصدر تمويل محافظه (لكشف العناقيد)؛ يكتمل تدريجياً')}
        ${row('تركّز الفوليوم في أكبر 5 محافظ', pct(o.top5Share), 'كلما ارتفع زادت أهمية معرفة من يصنع الفوليوم')}
        ${row('صافي الشراء العضوي', usd(m.orgNetBuy), 'الشراء غير المشبوه − البيع غير المشبوه')}
      </table>
      <p class="note">كل صفقة مصنفة من بياناتها على البلوكتشين (المحفظة والاتجاه والكمية والمعاملة والبلوك والوقت)، والعناقيد من أول تحويل SOL لكل محفظة. عدم تصنيف صفقة كمشبوهة لا يثبت أنها عضوية؛ قد توجد عمليات لم تُكتشف.</p>`;
  }

  // القسم 6: السكور — نقاط كل عامل ومصدره
  function scoreSection(r, m) {
    const s = m.score;
    if (!s) {
      const w = SCORE_WHY[m.scoreWhy] || ['—', 'غير متاح'];
      return `<h3>6. السكور (من 100)</h3><p class="note">${w[1] || 'غير متاح لهذه العملة الآن.'}</p>`;
    }
    const P = s.parts;
    const pts = (k) => P[k] ? `<span class="num">${(Math.round(P[k].pts * 10) / 10)} / ${P[k].max}</span>` : NA;
    const line = (k, name, val, how) => row(name, `${pts(k)}${P[k] && val ? ` <span class="mute">${val}</span>` : ''}`, how);
    const nm = P.name ? (P.name.val ? `نسخة: الرمز ظهر ${P.name.uses ?? '؟'} مرات` : 'أصلية') : '';
    const db = P.devBehavior ? `باع ${(Math.min(1, P.devBehavior.val) * 100).toFixed(0)}% مما اشتراه${P.devBehavior.rebuy ? ' · عاد للشراء خلال 10ث' : ''}` : '';
    return `<h3>6. السكور (من 100): <span class="num ${scoreCls(s.score)}">${s.score}</span></h3>
      <table class="kv">
        ${line('progress', 'SOL المحبوس في المنحنى', P.progress ? `${(P.progress.val * 85).toFixed(1)} من 85 SOL` : '', 'فرصة الهجرة ترتفع باطراد مع SOL المحبوس في المنحنى (Marino وآخرون 2026)')}
        ${line('velocity', 'سرعة السيولة', P.velocity ? `${P.velocity.val.toFixed(3)} SOL لكل صفقة` : '', 'الوصول لمستوى SOL بصفقات أقل أقوى مؤشر على الهجرة؛ كامل النقاط عند 0.19 SOL لكل صفقة = وسيط العملات المهاجرة (85 SOL في نحو 457 صفقة)، وتُحتسب كاملة بعد 20 SOL، بدون مساهمة المطور (Marino وآخرون 2026)')}
        ${line('organic', 'الفوليوم الحقيقي 5د', P.organic ? `${(P.organic.val * 100).toFixed(0)}%` : '', 'سيطرة البوتات تخفض فرصة الهجرة (Marino وآخرون 2026)، والهجرة بالمطلعين والحزم مصطنعة (MemeTrans 2026)')}
        ${line('devBuy', 'شراء المطور عند الإطلاق', P.devBuy ? `${P.devBuy.val.toFixed(2)} SOL` : '', 'أقوى مؤشر منفرد للوصول إلى 20 SOL؛ النقاط بنسبة معدل كل فئة، وأعلاها أكثر من 4 SOL (Gafarov 2026)')}
        ${line('name', 'أصالة الاسم', nm, 'الأصلية هاجرت 9.20% مقابل 0.86% للنسخ (Meme Coin Factories 2026)؛ المقارنة بالرمز مع كل ما رصدته الصفحة')}
        ${line('devBehavior', 'سلوك المطور', db, 'التصريف يقطع مسار العملة (Marino وآخرون 2026)، وعودة المطور للشراء خلال 10 ثوانٍ إشارة سلبية (Gafarov 2026)')}
      </table>
      <p class="note">تقدير مبني على عوامل الدراسات وليس احتمالاً معايراً؛ معدل الهجرة نفسه يتغير بقوة بين الفترات. المكون غير المتاح يُستبعد ويُعاد التوزيع على الباقي.</p>`;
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
        ${row('Suspected Volume Share', isNum(m.orgPct) ? pct(1 - m.orgPct) : NA, 'من تصنيف كل صفقة (القسم 5)')}
        ${row('Adjusted Volume', isNum(m.orgVol5) ? usd(m.orgVol5) : NA, 'Volume 5m بعد استبعاد المشبوه')}
        ${row('Adjusted Volume / Liquidity', isNum(m.orgVol5) && isNum(m.liq) && m.liq > 0 ? times(m.orgVol5 / m.liq) : NA)}
        ${row('Adjusted Net Buy', isNum(m.orgNetBuy) ? usd(m.orgNetBuy) : NA, 'Adjusted BuyVol − Adjusted SellVol')}
      </table>
      ${orgSection(r, m)}
      ${m.volSrc === 'live'
        ? `<p class="note">الفوليوم والصفقات والمشترون وصافي الشراء محسوبة من صفقات البلوكتشين نفسها (حدث TradeEvent لكل صفقة) لحظة حدوثها: الشراء = مجموع مبالغ الشراء، البيع = مجموع مبالغ البيع، خلال آخر 5 دقائق. سجل صفقات هذه العملة كامل ${m.tradeCov != null && m.tradeCov <= r.createdAt ? 'منذ إطلاقها' : 'منذ ' + age(Date.now() - m.tradeCov) + ' (قبل ذلك من DexScreener)'} · صفقات معروفة: ${int(r.tradesKnown)}.</p>`
        : `<p class="note">صافي الشراء = تغيّر احتياطي SOL الحقيقي خلال آخر 5 دقائق (من البلوكتشين)، ثم: الشراء = (الفوليوم + الصافي) ÷ 2، البيع = (الفوليوم − الصافي) ÷ 2.${m.flowNote ? ' (تم ضبط الصافي ليبقى ضمن الفوليوم بسبب فرق توقيت المصادر.)' : ''}</p>
      <p class="note">الفوليوم والصفقات من DexScreener (هذه العملة غير مغطاة ببث الصفقات بعد${m.phase === 'amm' ? '، لأنها تخرّجت' : ''}): ${m.dexAt ? 'آخر تحديث قبل ' + age(Date.now() - m.dexAt) : 'لم تُفهرس بعد'} · المشترون الفريدون: ${m.gtAt ? 'GeckoTerminal قبل ' + age(Date.now() - m.gtAt) : 'بانتظار GeckoTerminal'}</p>`}
      ${scoreSection(r, m)}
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

  // مفتاح Helius: يلصقه المستخدم بنفسه، ويُحفظ في متصفحه فقط
  const dlg = $('#keydlg');
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.keybtn')) return;
    $('#keyin').value = '';
    $('#keyrm').hidden = !localKey();
    $('#keystate').textContent = KEY_SRC === 'site' ? 'المفتاح الحالي: منشور مع الصفحة، ويعمل في كل المتصفحات.'
      : KEY_SRC === 'local' ? (SITE_KEY ? 'المفتاح الحالي: محفوظ في هذا المتصفح (ويوجد مفتاح منشور للبقية).' : 'المفتاح الحالي: محفوظ في هذا المتصفح فقط. اضغط «حفظه لكل المتصفحات» ليعمل في أي متصفح.')
      : 'لا يوجد مفتاح بعد.';
    dlg.showModal();
  });
  // نشر المفتاح مع الصفحة: يفتح GitHub بملف key.txt جاهز، وأنت تضغط Commit بنفسك (المفتاح لا يمر على أي جهة ثالثة)
  $('#keypub').addEventListener('click', async () => {
    const k = $('#keyin').value.trim() || localKey();
    if (!validKey(k)) { $('#keystate').textContent = 'الصق المفتاح أولاً ثم اضغط «حفظه لكل المتصفحات».'; return; }
    const val = encodeKey(k);
    if (SITE_KEY) {
      try { await navigator.clipboard.writeText(val); } catch {}
      window.open(`https://github.com/${REPO}/edit/${PAGES_BRANCH}/key.txt`, '_blank', 'noopener');
      $('#keystate').textContent = 'نسخت المفتاح المرمّز. في GitHub استبدل محتوى key.txt باللصق، ثم اضغط Commit changes.';
    } else {
      window.open(`https://github.com/${REPO}/new/${PAGES_BRANCH}?filename=key.txt&value=${encodeURIComponent(val)}`, '_blank', 'noopener');
      $('#keystate').textContent = 'فتحت GitHub بملف key.txt جاهز: اضغط Commit changes، وخلال دقيقة يعمل المفتاح في كل المتصفحات.';
    }
    try { if (!localKey()) localStorage.setItem(KEY_LS, k); } catch {}
  });
  dlg.addEventListener('close', () => {
    const v = dlg.returnValue, k = $('#keyin').value.trim();
    try {
      if (v === 'save' && k) { localStorage.setItem(KEY_LS, k); location.reload(); }
      else if (v === 'remove') { localStorage.removeItem(KEY_LS); location.reload(); }
    } catch {}
  });

  renderHead();
  const engine = createEngine({ tradeKey: getKey() });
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
