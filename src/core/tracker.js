// سجل العملات الجديدة وتطبيق مؤشرات المستند على كل عملة.
// كل عملة تُطلق تدخل هنا (من بث PumpPortal أو من فحص البلوكتشين)، وتُحدَّث مقاييسها من DexScreener وGeckoTerminal.

import { WIN_MS, CURVE, docRelations } from './doc.js';

const SNAP_KEEP_MS = 15 * 60 * 1000;
const SNAP_TOL_MS = 45 * 1000;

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

  /** ثوابت المنحنى الخاصة بالعملة (من حسابها على البلوكتشين). */
  setCurveConst(mint, cc) {
    const coin = this.coins.get(mint);
    if (coin && cc.V0 > 0 && cc.K > 0) coin.curveConst = cc;
  }

  /** ثوابت المنحنى: من حساب البلوكتشين إن توفر، وإلا من بيانات الإطلاق (الاحتياطي بعد شراء المطور ومقداره). */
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
    // لقطة لاستخراج قيم "قبل خمس دقائق" (فوليوم النافذة السابقة والسيولة الحقيقية)
    const st = this.state(coin);
    coin.snaps.push({ t: coin.dex.at, vol5: d.vol5 ?? null, realSol: st.realSol, phase: coin.phase });
    const cut = coin.dex.at - SNAP_KEEP_MS;
    while (coin.snaps.length && coin.snaps[0].t < cut) coin.snaps.shift();
  }

  applyGt(mint, g) {
    const coin = this.coins.get(mint);
    if (coin) coin.gt = { ...g, at: this.now() };
  }

  /** السعر والسيولة الحقيقية الحالية. */
  state(coin) {
    const d = coin.dex;
    let priceSol = d && d.priceSol > 0 ? d.priceSol : null;
    if (priceSol == null && coin.init.vSol > 0 && coin.init.vTok > 0) priceSol = coin.init.vSol / coin.init.vTok;
    const out = { priceSol, vSol: null, realSol: null, progress: null };
    if (coin.phase === 'amm') {
      out.realSol = d && d.liqQuote > 0 ? d.liqQuote : null;
      out.progress = 1;
    } else if (!coin.mayhem && priceSol) {
      // وضع Mayhem يكسر معادلة المنحنى (وكيل يبيع توكنات إضافية)، فلا نشتق منه السيولة.
      // لكل عملة ثوابتها الخاصة (V0، K): السيولة الحقيقية = √(السعر × K) − V0
      const cc = this.curveConst(coin);
      if (cc) {
        const vSol = Math.sqrt(priceSol * cc.K), vTok = cc.K / vSol;
        const realTok0 = cc.offTok != null ? cc.Vt0 - cc.offTok : CURVE.REAL_TOK0;
        out.vSol = vSol;
        out.realSol = Math.max(0, vSol - cc.V0);
        out.V0 = cc.V0; out.ccFrom = cc.from || null;
        out.progress = Math.min(1, Math.max(0, (cc.Vt0 - vTok) / realTok0));
      }
    }
    return out;
  }

  /** أقرب لقطة لوقت معيّن ضمن هامش مسموح. */
  snapAt(coin, t) {
    let best = null;
    for (const s of coin.snaps) if (Math.abs(s.t - t) <= SNAP_TOL_MS && (!best || Math.abs(s.t - t) < Math.abs(best.t - t))) best = s;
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
      age, phase: coin.phase, priceSol: st.priceSol, priceUsd: d?.priceUsd ?? (st.priceSol && sol ? st.priceSol * sol : null),
      mc: d?.mcUsd ?? (st.priceSol && sol ? st.priceSol * CURVE.SUPPLY * sol : null),
      realSol: st.realSol, vSol: st.vSol, V0: st.V0 ?? null, ccFrom: st.ccFrom ?? null, progress: st.progress,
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
    const past = this.snapAt(coin, now - WIN_MS);
    if (past && past.vol5 != null) m.prev5 = past.vol5;
    else if (age <= WIN_MS) m.prev5 = 0;

    // صافي الشراء: على المنحنى (وفي المجمع) يساوي بالضبط تغيّر احتياطي SOL الحقيقي خلال النافذة.
    if (m.realSol != null && sol) {
      let base = null;
      if (age <= WIN_MS) base = coin.phase === 'curve' ? 0 : null;
      else if (past && past.realSol != null && past.phase === coin.phase) base = past.realSol;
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
