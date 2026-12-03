// سجل العملات الجديدة وتطبيق مؤشرات المستند على كل عملة.
// كل عملة تُطلق تدخل هنا (من بث PumpPortal أو من فحص البلوكتشين)، وتُحدَّث مقاييسها من DexScreener وGeckoTerminal.

import { WIN_MS, CURVE, docRelations } from './doc.js';

const SNAP_KEEP_MS = 15 * 60 * 1000;
const SNAP_TOL_MS = 45 * 1000;
const CHAIN_FRESH_MS = 90 * 1000;

export class Tracker {
  constructor({ retainMs = 2 * 60 * 60 * 1000, now = () => Date.now() } = {}) {
    this.coins = new Map();
    this.retainMs = retainMs;
    this.now = now;
    this.solUsd = null;
    this.stats = { pp: 0, chain: 0, backfill: 0, migrations: 0, startedAt: now() };
  }

  /** إضافة عملة جديدة من حدث إنشاء (مصدرين محتملين؛ الأول يفوز والثاني يؤكد). */
  addCreate(c, source) {
    const ex = this.coins.get(c.mint);
    if (ex) { ex.confirmedBy.add(source); return ex; }
    const coin = {
      mint: c.mint, name: c.name || '', symbol: c.symbol || '', uri: c.uri || '', dev: c.dev || null,
      curve: c.curve || null, sig: c.sig || null, createdAt: c.t || this.now(), mayhem: !!c.mayhem,
      init: { sol: c.initSol || 0, tok: c.initTok || 0, vSol: c.vSol || null, vTok: c.vTok || null },
      source, confirmedBy: new Set([source]),
      phase: 'curve', graduatedAt: null, pair: c.curve || null, dexId: null,
      dex: null, gt: null, image: null, snaps: [],
    };
    this.coins.set(c.mint, coin);
    this.stats[source] = (this.stats[source] || 0) + 1;
    return coin;
  }

  /** حالة منحنى الربط مقروءة من حسابه على البلوكتشين مباشرة (المصدر الأدق للسيولة الحقيقية). */
  applyChain(mint, a) {
    const coin = this.coins.get(mint);
    if (!coin) return;
    const t = this.now();
    coin.chain = { ...a, at: t };
    if (a.complete) { this.migrate(mint, t, null); return; } // اكتمل المنحنى: العملة تتخرّج إلى PumpSwap
    if (a.vSol - a.realSol > 0) {
      const V0 = a.vSol - a.realSol, K = a.vSol * a.vTok;
      coin.curveConst = { V0, K, Vt0: K / V0, offTok: a.vTok - a.realTok, from: 'account' };
    }
    this.pushSnap(coin, { t, realSol: a.realSol, src: 'chain' });
  }

  pushSnap(coin, snap) {
    coin.snaps.push(snap);
    const cut = snap.t - SNAP_KEEP_MS;
    while (coin.snaps.length && coin.snaps[0].t < cut) coin.snaps.shift();
  }

  /** ثوابت المنحنى: من حساب البلوكتشين إن قُرئ، وإلا من بيانات الإطلاق (الاحتياطي بعد شراء المطور ومقداره). */
  curveConst(coin) {
    if (coin.curveConst) return coin.curveConst;
    const i = coin.init;
    if (i && i.vSol > 0 && i.vTok > 0 && i.sol >= 0) {
      const V0 = i.vSol - (i.sol || 0);
      if (V0 > 0) return { V0, K: i.vSol * i.vTok, Vt0: (i.vSol * i.vTok) / V0, offTok: null, from: 'create' };
    }
    return null;
  }

  migrate(mint, t, pool) {
    const coin = this.coins.get(mint);
    if (!coin) return null;
    if (coin.phase !== 'amm') this.stats.migrations++;
    coin.phase = 'amm';
    coin.graduatedAt = coin.graduatedAt || t || this.now();
    if (pool) coin.ammPool = pool;
    return coin;
  }

  /** بيانات زوج DexScreener (أرقام فقط). */
  applyDex(mint, d) {
    const coin = this.coins.get(mint);
    if (!coin) return;
    coin.dex = { ...d, at: this.now() };
    if (!coin.name && d.name) coin.name = d.name;
    if (!coin.symbol && d.symbol) coin.symbol = d.symbol;
    coin.dexId = d.dexId;
    if (d.dexId === 'pumpswap' && coin.phase !== 'amm') this.migrate(mint, this.now(), d.pair);
    if (d.dexId === 'pumpswap') coin.pair = d.pair; else if (!coin.pair) coin.pair = d.pair;
    if (d.image && !coin.image) coin.image = d.image;
    // لقطة لاستخراج قيم "قبل خمس دقائق": فوليوم النافذة السابقة، والسيولة المشتقة (إن لم تتوفر قراءة البلوكتشين)
    const st = this.state(coin);
    this.pushSnap(coin, { t: coin.dex.at, vol5: d.vol5 ?? null, realSol: st.src === 'derived' || st.src === 'pool' ? st.realSol : undefined, src: 'dex', phase: coin.phase });
  }

  applyGt(mint, g) {
    const coin = this.coins.get(mint);
    if (coin) coin.gt = { ...g, at: this.now() };
  }

  /** السعر والسيولة الحقيقية الحالية. المصدر: قراءة المنحنى على البلوكتشين، وإلا الاشتقاق من السعر بثوابت العملة. */
  state(coin) {
    const now = this.now();
    const d = coin.dex, ch = coin.chain;
    const out = { priceSol: null, vSol: null, realSol: null, V0: null, progress: null, supply: null, src: null, chainAt: ch?.at ?? null };
    if (coin.phase === 'amm') {
      out.priceSol = d?.priceSol ?? null;
      out.realSol = d && d.liqQuote > 0 ? d.liqQuote : null;
      out.progress = 1; out.src = out.realSol != null ? 'pool' : null;
      return out;
    }
    if (ch && now - ch.at <= CHAIN_FRESH_MS && ch.vTok > 0) {
      out.priceSol = ch.vSol / ch.vTok; out.vSol = ch.vSol; out.realSol = ch.realSol; out.supply = ch.supply || null;
      const V0 = ch.vSol - ch.realSol, offTok = ch.vTok - ch.realTok, Vt0 = (ch.vSol * ch.vTok) / V0;
      out.V0 = V0 > 0 ? V0 : null;
      if (V0 > 0 && Vt0 - offTok > 0) out.progress = Math.min(1, Math.max(0, (Vt0 - ch.vTok) / (Vt0 - offTok)));
      out.src = 'chain';
      return out;
    }
    out.priceSol = d && d.priceSol > 0 ? d.priceSol : coin.init.vSol > 0 && coin.init.vTok > 0 ? coin.init.vSol / coin.init.vTok : null;
    // وضع Mayhem يكسر معادلة المنحنى (وكيل يبيع توكنات إضافية)، فلا نشتق منه السيولة من السعر.
    const cc = !coin.mayhem && out.priceSol ? this.curveConst(coin) : null;
    if (cc) {
      const vSol = Math.sqrt(out.priceSol * cc.K), vTok = cc.K / vSol;
      const realTok0 = cc.offTok != null ? cc.Vt0 - cc.offTok : CURVE.REAL_TOK0;
      out.vSol = vSol; out.realSol = Math.max(0, vSol - cc.V0); out.V0 = cc.V0;
      out.progress = Math.min(1, Math.max(0, (cc.Vt0 - vTok) / realTok0));
      out.src = 'derived';
    }
    return out;
  }

  /** أقرب لقطة لوقت معيّن ضمن هامش مسموح (اختيارياً بشرط). */
  snapAt(coin, t, pred = () => true) {
    let best = null;
    for (const s of coin.snaps) if (pred(s) && Math.abs(s.t - t) <= SNAP_TOL_MS && (!best || Math.abs(s.t - t) < Math.abs(best.t - t))) best = s;
    return best;
  }

  /** مؤشرات المستند لعملة واحدة. كل قيمة غير متاحة تبقى null ولا تُخمَّن. */
  metrics(coin) {
    const now = this.now();
    const sol = this.solUsd;
    const d = coin.dex;
    const st = this.state(coin);
    const age = now - coin.createdAt;
    const m = {
      age, phase: coin.phase, priceSol: st.priceSol,
      priceUsd: st.src === 'chain' && sol ? st.priceSol * sol : d?.priceUsd ?? (st.priceSol && sol ? st.priceSol * sol : null),
      // القيمة السوقية = السعر × المعروض؛ على المنحنى نأخذ السعر والمعروض من حساب البلوكتشين مباشرة
      mc: st.src === 'chain' && sol ? st.priceSol * (st.supply || CURVE.SUPPLY) * sol : d?.mcUsd ?? (st.priceSol && sol ? st.priceSol * CURVE.SUPPLY * sol : null),
      mcDex: d?.mcUsd ?? null,
      realSol: st.realSol, vSol: st.vSol, V0: st.V0, liqSrc: st.src, chainAt: st.chainAt, progress: st.progress,
      liq: st.realSol != null && sol ? st.realSol * sol : null,
      vol5: d?.vol5 ?? null, vol1h: d?.vol1h ?? null, vol24: d?.vol24 ?? null,
      buys5: d?.buys5 ?? null, sells5: d?.sells5 ?? null,
      txs5: d ? (d.buys5 ?? 0) + (d.sells5 ?? 0) : null,
      pc5: d?.pc5 ?? null,
      uniqueBuyers5: coin.gt?.buyers5 ?? null, uniqueSellers5: coin.gt?.sellers5 ?? null,
      holders: null, // لا يوجد مصدر مجاني يعطي عدد الهولدرز لكل عملة لحظياً
      prev5: null, netBuy5Sol: null, buy5: null, sell5: null, flowNote: null,
      dexAt: d?.at ?? null, gtAt: coin.gt?.at ?? null,
    };

    // فوليوم الخمس دقائق السابقة: قيمة m5 قبل خمس دقائق. إذا كانت العملة أحدث من ذلك فالسابق صفر (بداية جديدة).
    const pastVol = this.snapAt(coin, now - WIN_MS, (s) => s.vol5 != null);
    if (pastVol) m.prev5 = pastVol.vol5;
    else if (age <= WIN_MS) m.prev5 = 0;

    // صافي الشراء: على المنحنى (وفي المجمع) يساوي بالضبط تغيّر احتياطي SOL الحقيقي خلال النافذة.
    // نقارن السيولة الحالية بلقطة من نفس المصدر قبل خمس دقائق.
    if (m.realSol != null && sol) {
      let base = null;
      if (age <= WIN_MS) base = coin.phase === 'curve' ? 0 : null;
      else if (coin.phase === 'curve') {
        const want = st.src === 'chain' ? 'chain' : 'dex';
        const p = this.snapAt(coin, now - WIN_MS, (s) => s.src === want && s.realSol != null && s.phase !== 'amm');
        if (p) base = p.realSol;
      } else {
        const p = this.snapAt(coin, now - WIN_MS, (s) => s.realSol != null && s.phase === 'amm');
        if (p) base = p.realSol;
      }
      if (base != null) {
        m.netBuy5Sol = m.realSol - base;
        const net = m.netBuy5Sol * sol;
        if (m.vol5 != null && m.vol5 > 0) {
          // شراء = (الفوليوم + الصافي) / 2 ، بيع = (الفوليوم − الصافي) / 2
          const n = Math.max(-m.vol5, Math.min(m.vol5, net));
          if (n !== net) m.flowNote = 'clamped';
          m.buy5 = (m.vol5 + n) / 2;
          m.sell5 = (m.vol5 - n) / 2;
        } else if (m.vol5 === 0) { m.buy5 = 0; m.sell5 = 0; }
      }
    }

    Object.assign(m, docRelations({ mc: m.mc, liq: m.liq, vol5: m.vol5, buy5: m.buy5, sell5: m.sell5, prev5: m.prev5 }));
    return m;
  }

  row(coin) {
    return {
      mint: coin.mint, sig: coin.sig, curve: coin.curve, name: coin.name, symbol: coin.symbol, image: coin.image, dev: coin.dev,
      createdAt: coin.createdAt, graduatedAt: coin.graduatedAt, mayhem: coin.mayhem, pair: coin.pair,
      source: coin.source, confirmed: coin.confirmedBy.size > 1, init: coin.init, m: this.metrics(coin),
    };
  }

  /** حذف العملات الأقدم من مدة التتبع إذا خمدت (لا فوليوم في آخر 5 دقائق). */
  prune() {
    const now = this.now();
    let n = 0;
    for (const [k, c] of this.coins) {
      const old = now - c.createdAt > this.retainMs;
      const quiet = !c.dex || !(c.dex.vol5 > 0);
      if ((old && quiet) || now - c.createdAt > this.retainMs * 6) { this.coins.delete(k); n++; }
    }
    return n;
  }

  /** العملات النشطة مرتبة حسب أقدم تحديث (دور ثابت يمر على الجميع، بدون اختيار عشوائي). */
  queue(field, filter = () => true) {
    const last = (c) => Math.max(c[field]?.at || 0, c['_' + field + 'Try'] || 0);
    return [...this.coins.values()].filter(filter).sort((a, b) => last(a) - last(b));
  }
}
