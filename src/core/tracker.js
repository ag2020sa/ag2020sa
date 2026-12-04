// سجل العملات الجديدة وتطبيق مؤشرات المستند على كل عملة.
// المصدر الأساسي لحظي من البلوكتشين نفسه (بث سولانا): الإطلاق، احتياطي المنحنى بعد كل تغيير، وكل صفقة بحدثها.
// DexScreener وGeckoTerminal احتياط فقط للعملات التي لا تغطيها صفقات البث (مثل ما انطلق قبل فتح الصفحة، أو بعد التخرج).

import { WIN_MS, CURVE, docRelations } from './doc.js';
import { organicWindow } from './organic.js';
import { findRings } from './rings.js';
import { migrationScore, NameRegistry } from './score.js';
import { bondingCurveOf } from '../solana/pda.js';

const SNAP_KEEP_MS = 15 * 60 * 1000;
const SNAP_TOL_MS = 45 * 1000;
const CHAIN_FRESH_MS = 90 * 1000;
const CHAIN_SNAP_EVERY_MS = 2000;     // لقطة احتياطي واحدة كل ثانيتين لكل عملة تكفي لنافذة الخمس دقائق
const TRADE_KEEP_MS = 2 * WIN_MS + 30_000; // النافذة الحالية + السابقة (للتسارع)

export class Tracker {
  constructor({ retainMs = 2 * 60 * 60 * 1000, now = () => Date.now() } = {}) {
    this.coins = new Map();
    this.byCurve = new Map(); // عنوان المنحنى → العملة
    this.retainMs = retainMs;
    this.now = now;
    this.solUsd = null;
    this.curvesLiveSince = null; // منذ متى يصل احتياطي كل المنحنيات لحظياً بدون انقطاع
    this.lat = [];               // فرق وقت الوصول عن وقت البلوك لآخر الصفقات (لمحاذاة الصفقات المجلوبة لاحقاً)
    this.stats = { pp: 0, chain: 0, live: 0, backfill: 0, migrations: 0, trades: 0, startedAt: now() };
    this.names = new NameRegistry(); // سجل الرموز لكشف النسخ (الصفحة تمرر سجلاً محفوظاً في المتصفح)
  }

  /** إضافة عملة جديدة من حدث إنشاء (عدة مصادر محتملة؛ الأول يفوز والبقية تؤكد وتكمل الناقص). */
  addCreate(c, source) {
    // عنوان منحنى الربط يُشتق من عنوان العملة نفسه (PDA) ولا نعتمد على ما يرسله المصدر:
    // رُصدت مصادر خارجية ترسل أحياناً عنواناً آخر (محفظة)، فتفسد قراءة المنحنى ورابط Axiom وطلبات GeckoTerminal.
    const pda = bondingCurveOf(c.mint);
    if (pda) {
      if (c.curve && c.curve !== pda) this.stats.curveFixed = (this.stats.curveFixed || 0) + 1;
      c = { ...c, curve: pda };
    }
    let coin = this.coins.get(c.mint);
    if (coin) {
      coin.confirmedBy.add(source);
      if (!coin.curve && c.curve) { coin.curve = c.curve; this.byCurve.set(c.curve, coin.mint); }
      if (!coin.name && c.name) coin.name = c.name;
      if (!coin.symbol && c.symbol) coin.symbol = c.symbol;
      if (coin.createSlot == null && c.slot != null) coin.createSlot = c.slot;
      if (!coin.dev && c.dev) coin.dev = c.dev;
    } else {
      coin = {
        mint: c.mint, name: c.name || '', symbol: c.symbol || '', uri: c.uri || '', dev: c.dev || null,
        curve: c.curve || null, sig: c.sig || null, createdAt: c.t || this.now(), mayhem: !!c.mayhem,
        init: { sol: c.initSol || 0, tok: c.initTok || 0, vSol: c.vSol || null, vTok: c.vTok || null },
        source, confirmedBy: new Set([source]),
        phase: 'curve', graduatedAt: null, pair: c.curve || null, dexId: null,
        dex: null, gt: null, image: null, snaps: [],
        trades: [], tradeKeys: new Set(), seenSigs: new Set(), tot: { sol: 0, n: 0 }, tradeCov: null, covHold: false, lastSig: null, lastSlot: -1, devSeen: false,
        createSlot: c.slot ?? null, launchWallets: new Set(), // محافظ اشترت في نفس بلوك الإطلاق (حزمة مع معاملة الإنشاء)
        fresh: source !== 'backfill', // رُصدت لحظة إطلاقها (وليست من قبل فتح الصفحة)
      };
      this.coins.set(c.mint, coin);
      if (coin.curve) this.byCurve.set(coin.curve, coin.mint);
      this.stats[source] = (this.stats[source] || 0) + 1;
    }
    if (!coin.nameKey && coin.symbol) coin.nameKey = this.names.add(coin.mint, coin.symbol, coin.createdAt);
    // صفقة المطور داخل معاملة الإنشاء نفسها: أول صفقة، ومنها احتياطي المنحنى بعد الإطلاق مباشرة
    if (c.devTrade && !coin.devSeen) {
      coin.devSeen = true;
      this.addTrade(coin.mint, c.devTrade, c.sig, c.slot ?? null, coin.createdAt, { supply: c.supply });
    } else if (!c.devTrade && c.realTok > 0 && c.vTok > 0 && !coin.chain) {
      // إطلاق بدون شراء من المطور: الاحتياطي الابتدائي من حدث الإنشاء نفسه
      this.applyChain(coin.mint, { vTok: c.vTok, vSol: c.vSol, realTok: c.realTok, realSol: c.realSol || 0, supply: c.supply ?? null, complete: false }, c.slot ?? null, 'trade');
    }
    return coin;
  }

  coinByCurve(curve) { const m = this.byCurve.get(curve); return m ? this.coins.get(m) : null; }

  /** حالة منحنى الربط (من حسابه على البلوكتشين، أو من الاحتياطي المرفق بحدث صفقة). */
  applyChain(mint, a, slot = null, kind = 'acct') {
    const coin = this.coins.get(mint);
    if (!coin) return;
    const ch = coin.chain;
    // لا نسمح لقراءة أقدم (رقم بلوك أصغر) أن تكتب فوق حالة أحدث. وفي نفس البلوك، حالة الحساب هي نهاية البلوك
    // بينما احتياطي الصفقة قد يكون وسطه (إذا تعددت الصفقات)، فلا تكتب الصفقة فوق قراءة الحساب لنفس البلوك.
    if (slot != null && ch?.slot != null && (slot < ch.slot || (slot === ch.slot && kind === 'trade' && ch.kind === 'acct'))) return;
    const t = this.now();
    coin.chain = { ...a, supply: a.supply ?? ch?.supply ?? null, slot: slot ?? ch?.slot ?? null, kind, at: t };
    if (a.complete) { this.migrate(mint, t, null); return; } // اكتمل المنحنى: العملة تتخرّج إلى PumpSwap
    if (a.vSol - a.realSol > 0) {
      const V0 = a.vSol - a.realSol, K = a.vSol * a.vTok;
      coin.curveConst = { V0, K, Vt0: K / V0, offTok: a.vTok - a.realTok, from: 'account' };
    }
    const last = coin.snaps[coin.snaps.length - 1];
    if (last && last.src === 'chain' && t - last.t0 < CHAIN_SNAP_EVERY_MS) { last.t = t; last.realSol = a.realSol; }
    else this.pushSnap(coin, { t, t0: t, realSol: a.realSol, src: 'chain' });
  }

  pushSnap(coin, snap) {
    coin.snaps.push(snap);
    const cut = snap.t - SNAP_KEEP_MS;
    while (coin.snaps.length && coin.snaps[0].t < cut) coin.snaps.shift();
  }

  /** صفقة من حدث TradeEvent (من البث لحظياً أو من جلب ما فات). المفتاح = التوقيع + ترتيب الحدث داخل المعاملة. */
  addTrade(mint, ev, sig, slot, t, { supply } = {}) {
    const coin = this.coins.get(mint);
    if (!coin) return false;
    const key = sig + ':' + (ev.order ?? 0);
    if (coin.tradeKeys.has(key)) return false;
    coin.tradeKeys.add(key);
    const tr = { t, sol: ev.sol, tok: ev.tok, isBuy: ev.isBuy, user: ev.user, key, sig, slot };
    // حزمة الإطلاق: صفقة في نفس بلوك معاملة الإنشاء (أو داخلها) من محفظة غير المطور
    if (ev.user !== coin.dev && (sig === coin.sig || (slot != null && coin.createSlot != null && slot <= coin.createSlot))) coin.launchWallets.add(ev.user);
    const arr = coin.trades;
    if (!arr.length || arr[arr.length - 1].t <= t) arr.push(tr);
    else { let i = arr.length - 1; while (i > 0 && arr[i - 1].t > t) i--; arr.splice(i, 0, tr); }
    coin.tot.sol += ev.sol; coin.tot.n++;
    if (coin.dev && ev.user === coin.dev) {
      // سلوك المطور منذ الإطلاق (للسكور): ما اشتراه وما باعه، وهل عاد للشراء خلال 10 ثوانٍ من الإنشاء
      const d = coin.dv || (coin.dv = { n: 0, bSol: 0, sSol: 0, bTok: 0, sTok: 0, rebuy10: false });
      d.n++;
      if (ev.isBuy) { d.bSol += ev.sol; d.bTok += ev.tok; if (sig !== coin.sig && t - coin.createdAt <= 10_000) d.rebuy10 = true; }
      else { d.sSol += ev.sol; d.sTok += ev.tok; }
    }
    this.stats.trades++;
    this.markSig(coin, sig);
    if (sig === coin.sig) coin.devSeen = true;
    if (slot != null && slot >= coin.lastSlot) { coin.lastSlot = slot; coin.lastSig = sig; }
    else if (slot == null && !coin.lastSig) coin.lastSig = sig;
    // الاحتياطي بعد الصفقة مرفق بالحدث نفسه → السيولة والقيمة السوقية تتحدث مع كل صفقة
    if (coin.phase === 'curve' && ev.vTok > 0) {
      this.applyChain(mint, { vTok: ev.vTok, vSol: ev.vSol, realTok: ev.realTok, realSol: ev.realSol, supply: supply ?? null, complete: false }, slot, 'trade');
    }
    const cut = this.now() - TRADE_KEEP_MS;
    while (arr.length && arr[0].t < cut) coin.tradeKeys.delete(arr.shift().key);
    return true;
  }

  /** المحافظ المشتركة بين هذه العملة وعملات أخرى (حلقة)، تُحسب لكل العملات معاً كل 3 ثوانٍ. */
  ringsFor(coin, now = this.now()) {
    if (!this._rings || now - this._ringsAt > 3000) { this._rings = findRings(this.coins.values(), now - TRADE_KEEP_MS); this._ringsAt = now; }
    return this._rings.get(coin.mint) || null;
  }

  markSig(coin, sig) {
    coin.seenSigs.add(sig);
    if (coin.seenSigs.size > 6000) coin.seenSigs = new Set([...coin.seenSigs].slice(-3000));
  }

  /** تسجيل فرق وصول صفقة حية عن وقت بلوكها (لتحويل أوقات الصفقات المجلوبة لاحقاً لنفس ساعة الصفحة). */
  noteLatency(arrivalMs, blockTsSec) {
    if (!(blockTsSec > 0)) return;
    this.lat.push(arrivalMs - blockTsSec * 1000);
    if (this.lat.length > 101) this.lat.shift();
  }

  /** وقت صفقة مجلوبة (وقت البلوك بالثواني) على ساعة الصفحة. */
  localTime(blockTsSec) {
    const s = [...this.lat].sort((a, b) => a - b);
    const off = s.length ? s[s.length >> 1] : 0;
    return blockTsSec * 1000 + off;
  }

  /** بداية التغطية الكاملة لصفقات العملة: كل صفقة بعد هذا الوقت مسجلة. */
  setTradeCoverage(mint, since) {
    const coin = this.coins.get(mint);
    if (coin) coin.tradeCov = since;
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
    if (coin.phase !== 'amm') { this.stats.migrations++; this.onMigrate?.(coin); }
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

  /** هل حالة المنحنى المقروءة ما زالت هي الحالية؟ (قراءة حديثة، أو البث اللحظي مستمر منذ قبلها فأي تغيير كان سيصل) */
  chainCurrent(coin, now = this.now()) {
    const ch = coin.chain;
    if (!ch || !(ch.vTok > 0)) return false;
    return now - ch.at <= CHAIN_FRESH_MS || (this.curvesLiveSince != null && ch.at >= this.curvesLiveSince);
  }

  /** السعر والسيولة الحقيقية الحالية. المصدر: حالة المنحنى من البلوكتشين، وإلا الاشتقاق من السعر بثوابت العملة. */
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
    if (this.chainCurrent(coin, now)) {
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

  /** احتياطي SOL الحقيقي عند وقت معيّن من سجل حالات المنحنى، إذا كان البث مستمراً منذ تلك الحالة. */
  realSolAt(coin, t) {
    if (this.curvesLiveSince == null) return null;
    let s = null;
    for (const x of coin.snaps) { if (x.src !== 'chain') continue; if (x.t <= t) s = x; else break; }
    return s && s.t0 >= this.curvesLiveSince ? s.realSol : null;
  }

  /** مجاميع صفقات نافذة زمنية من سجل الصفقات. */
  tradeWindow(coin, from, to) {
    const w = { sol: 0, buySol: 0, sellSol: 0, buys: 0, sells: 0, buyers: new Set(), sellers: new Set() };
    for (const tr of coin.trades) {
      if (tr.t <= from || tr.t > to) continue; // نافذة نصف مفتوحة (from, to] حتى لا تُحسب صفقة في نافذتين
      w.sol += tr.sol;
      if (tr.isBuy) { w.buySol += tr.sol; w.buys++; w.buyers.add(tr.user); } else { w.sellSol += tr.sol; w.sells++; w.sellers.add(tr.user); }
    }
    return w;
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
      // القيمة السوقية = السعر × المعروض؛ على المنحنى نأخذ السعر والمعروض من حالة المنحنى على البلوكتشين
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
      volSrc: d ? 'dex' : null, tradeCov: coin.tradeCov, trades5: null,
      orgVol5: null, orgPct: null, org: null, orgNetBuy: null, orgWhy: null, orgPrev5: null, orgChg: null, orgApprox: false, score: null, scoreWhy: null,
      dexAt: d?.at ?? null, gtAt: coin.gt?.at ?? null,
    };

    // ===== المصدر الأول: صفقات البلوكتشين نفسها (لحظية ودقيقة) إذا كانت مغطاة كاملة للنافذة =====
    // أثناء جلب صفقات فاتت (انقطاع البث أو بداية التغطية) نعرض ما نعرفه «تقريبياً» بدل إخفائه، ولا سكور حتى يكتمل
    const approx = !!coin.covHold;
    const cov = coin.tradeCov ?? (approx && coin.fresh ? coin.createdAt - 1 : null);
    const sinceBirth = cov != null && cov <= coin.createdAt;
    m.orgApprox = approx;
    const cur = coin.phase === 'curve' && cov != null && (sinceBirth || cov <= now - WIN_MS);
    if (cur) {
      const w = this.tradeWindow(coin, now - WIN_MS, now);
      m.volSrc = 'live';
      m.trades5 = w.buys + w.sells;
      m.buys5 = w.buys; m.sells5 = w.sells; m.txs5 = w.buys + w.sells;
      m.uniqueBuyers5 = w.buyers.size; m.uniqueSellers5 = w.sellers.size;
      m.netBuy5Sol = w.buySol - w.sellSol;
      // الفوليوم الحقيقي: نفس النافذة ونفس الصفقات بعد استبعاد المشبوه (organic.js)
      const ring = this.ringsFor(coin, now);
      const o = organicWindow(coin.trades, now - WIN_MS, now, undefined, { dev: coin.dev, launchWallets: coin.launchWallets, funderOf: this.funderOf, ringWallets: ring?.wallets, createSig: coin.sig });
      if (ring) o.ringSisters = [...ring.sisters].map((m) => this.coins.get(m)?.symbol || m.slice(0, 4));
      if (this.fundKnown) { let k = 0; for (const tr of coin.trades) if (tr.t > now - WIN_MS && this.fundKnown(tr.user)) k += tr.sol; o.fundCheckedSol = k; }
      m.orgPct = o.sol > 0 ? o.orgSol / o.sol : null;
      if (sinceBirth && !approx) {
        const d = coin.dv;
        m.score = migrationScore({
          progress: m.progress, realSol: m.realSol, trades: coin.tot.n, devTrades: d?.n || 0, devNetSol: d ? d.bSol - d.sSol : 0,
          orgPct: o.sol > 0 ? m.orgPct : 0, // لا صفقات في آخر 5 دقائق = لا نشاط حقيقي
          devInitSol: coin.fresh ? coin.init.sol : null,
          nameCopy: this.names.isCopy(coin.mint, coin.nameKey), nameUses: this.names.count(coin.nameKey),
          devSoldFrac: !d ? 0 : d.bTok > 0 ? d.sTok / d.bTok : d.sTok > 0 ? 1 : 0, devRebuy10: !!d?.rebuy10,
        });
      }
      if (sol) {
        m.orgVol5 = o.orgSol * sol;
        m.orgNetBuy = (o.orgBuySol - o.orgSellSol) * sol;
        m.org = { ...o, usd: sol };
        // تغيّر الفوليوم الحقيقي عن الـ5 دقائق السابقة (إذا كانت مغطاة كاملة)؛ يُحسب كل 15 ثانية لأنها تتغير ببطء
        if (age > WIN_MS && (sinceBirth || cov <= now - 2 * WIN_MS)) {
          let pc = coin.orgPrevCache;
          if (!pc || now - pc.at > 15_000) {
            const p = organicWindow(coin.trades, now - 2 * WIN_MS, now - WIN_MS, undefined, { dev: coin.dev, launchWallets: coin.launchWallets, funderOf: this.funderOf, ringWallets: ring?.wallets, createSig: coin.sig });
            pc = coin.orgPrevCache = { at: now, sol: p.orgSol };
          }
          m.orgPrev5 = pc.sol * sol;
          m.orgChg = pc.sol > 0 ? o.orgSol / pc.sol - 1 : o.orgSol > 0 ? 'new' : null;
        }
      }
      if (sol) {
        m.vol5 = w.sol * sol; m.buy5 = w.buySol * sol; m.sell5 = w.sellSol * sol;
        if (sinceBirth) m.vol24 = coin.tot.sol * sol; // كل صفقات العملة منذ إطلاقها (عمرها أقل من يوم)
        if (sinceBirth || cov <= now - 2 * WIN_MS) m.prev5 = age <= WIN_MS ? 0 : this.tradeWindow(coin, now - 2 * WIN_MS, now - WIN_MS).sol * sol;
      } else { m.vol5 = null; m.buy5 = null; m.sell5 = null; }
    } else {
      // لماذا لا يوجد فوليوم حقيقي لهذه العملة الآن؟
      m.orgWhy = coin.phase === 'amm' ? 'amm' : !this.tradesOn ? 'off' : cov == null ? 'pending' : 'window';
      // ===== الاحتياط: DexScreener للفوليوم، والصافي من تغيّر الاحتياطي الحقيقي =====
      const pastVol = this.snapAt(coin, now - WIN_MS, (s) => s.vol5 != null);
      if (pastVol) m.prev5 = pastVol.vol5;
      else if (age <= WIN_MS) m.prev5 = 0;

      // صافي الشراء: على المنحنى (وفي المجمع) يساوي بالضبط تغيّر احتياطي SOL الحقيقي خلال النافذة.
      if (m.realSol != null && sol) {
        let base = null;
        if (age <= WIN_MS) base = coin.phase === 'curve' ? 0 : null; // عمرها أقل من النافذة: بدأت باحتياطي حقيقي صفر
        else if (coin.phase === 'curve') {
          if (st.src === 'chain') base = this.realSolAt(coin, now - WIN_MS);
          if (base == null) {
            const want = st.src === 'chain' ? 'chain' : 'dex';
            const p = this.snapAt(coin, now - WIN_MS, (s) => s.src === want && s.realSol != null && s.phase !== 'amm');
            if (p) base = p.realSol;
          }
        } else {
          const p = this.snapAt(coin, now - WIN_MS, (s) => s.realSol != null && s.phase === 'amm');
          if (p) base = p.realSol;
        }
        if (base != null) m.netBuy5Sol = m.realSol - base;
      }
      if (m.netBuy5Sol != null && sol) {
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
    // لماذا لا يوجد سكور؟
    if (!m.score) m.scoreWhy = coin.phase === 'amm' ? 'amm' : !this.tradesOn ? 'off' : approx || cov == null ? 'pending' : 'history';
    return m;
  }

  row(coin) {
    return {
      mint: coin.mint, sig: coin.sig, curve: coin.curve, name: coin.name, symbol: coin.symbol, image: coin.image, dev: coin.dev,
      createdAt: coin.createdAt, graduatedAt: coin.graduatedAt, mayhem: coin.mayhem, pair: coin.pair, ammPool: coin.ammPool || null,
      source: coin.source, confirmed: coin.confirmedBy.size > 1, init: coin.init, m: this.metrics(coin),
    };
  }

  /** آخر نشاط معروف للعملة (صفقة أو تغيّر احتياطي). */
  lastActivity(coin) {
    const tr = coin.trades.length ? coin.trades[coin.trades.length - 1].t : 0;
    return Math.max(tr, coin.chain?.at || 0, coin.createdAt);
  }

  /** حذف العملات الأقدم من مدة التتبع إذا خمدت (لا صفقات في آخر 5 دقائق). */
  prune() {
    const now = this.now();
    let n = 0;
    for (const [k, c] of this.coins) {
      const old = now - c.createdAt > this.retainMs;
      const quiet = now - this.lastActivity(c) > WIN_MS && (!c.dex || !(c.dex.vol5 > 0));
      if ((old && quiet) || now - c.createdAt > this.retainMs * 6) {
        this.coins.delete(k); if (c.curve) this.byCurve.delete(c.curve); this.onRemove?.(c); n++;
      }
    }
    return n;
  }

  /** العملات النشطة مرتبة حسب أقدم تحديث (دور ثابت يمر على الجميع، بدون اختيار عشوائي). */
  queue(field, filter = () => true) {
    const last = (c) => Math.max(c[field]?.at || 0, c['_' + field + 'Try'] || 0);
    return [...this.coins.values()].filter(filter).sort((a, b) => last(a) - last(b));
  }
}
