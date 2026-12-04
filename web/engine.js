// تشغيل المشروع داخل المتصفح: كل المصادر المجانية تُستدعى مباشرة من الصفحة، بدون سيرفر.
//
// المصدر الأساسي: بث سولانا اللحظي (WebSocket مجاني) — كل إطلاق، واحتياطي كل منحنى بعد كل تغيير، وكل صفقة.
// الاحتياط: بث PumpPortal + فحص البلوكتشين الدوري (للإطلاقات)، وقراءة المنحنيات الدورية، وDexScreener/GeckoTerminal.

import { Tracker } from '../src/core/tracker.js';
import { PumpPortalFeed } from '../src/sources/pumpportal.js';
import { ChainCreates } from '../src/sources/chain.js';
import { Markets } from '../src/sources/markets.js';
import { Backfill } from '../src/sources/backfill.js';
import { CurveWatcher } from '../src/sources/curves.js';
import { LiveFeed } from '../src/sources/live.js';
import { TradeFill } from '../src/sources/tradefill.js';
import { FundingResolver } from '../src/sources/funding.js';
import { NameRegistry } from '../src/core/score.js';
import { LIMITS } from '../src/util/limiter.js';

// العقدة العامة فقط: api.mainnet-beta.solana.com ترفض طلبات المتصفح (403) فكانت تضيف أخطاء بلا فائدة
const RPCS = ['https://solana-rpc.publicnode.com'];
const WSS = ['wss://solana-rpc.publicnode.com'];
const IDLE_UNWATCH_MS = 10 * 60_000; // عملة بلا أي نشاط 10 دقائق: نوقف بث صفقاتها، ويعود تلقائياً عند أول تغيّر في منحناها
// بث صفقات كل عملة يحتاج مزوداً موثوقاً: العقدة العامة المجانية لا توصلها كاملة (قياس 4 ديسمبر من جهاز المستخدم:
// 10.6% فقط — اتصال يوصل ~97% وآخر يؤكد الاشتراك ولا يوصل شيئاً). لذلك يعمل البث بمفتاح Helius المجاني
// الذي يلصقه المستخدم في الصفحة (يُحفظ في متصفحه فقط). بدونه: الفوليوم من DexScreener ولا يوجد فوليوم حقيقي.
const heliusWs = (key) => `wss://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`;

export function createEngine({ retainMin = 120, rpcUrls = RPCS, wsUrls = WSS, live = true, tradeKey = '' } = {}) {
  const TRADES = !!tradeKey;
  const tracker = new Tracker({ retainMs: retainMin * 60_000 });
  tracker.tradesOn = TRADES;
  const knownSigs = new Set();
  // جلب ما فات: العقدة العامة أولاً (مجانية)، وHelius احتياط فقط إذا رفضت (يستهلك من رصيد المفتاح)
  const fill = new TradeFill({ tracker, rpcUrls: tradeKey ? [rpcUrls[0], `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(tradeKey)}`] : rpcUrls });
  const checks = { missed: 0, repairs: 0 };
  // مصدر تمويل المحافظ المؤثرة (لكشف العناقيد): من العقدة العامة المجانية فقط، بمعدل محدود، ومحفوظ في المتصفح
  const funding = TRADES ? new FundingResolver({ rpcUrls: [rpcUrls[0]] }) : null;
  if (funding) { tracker.funderOf = (w) => funding.funderOf(w); tracker.fundKnown = (w) => funding.known(w); }
  // سجل الرموز محفوظ في المتصفح: يكشف النسخ المقلدة حتى لو ظهرت الأصلية في جلسة سابقة
  try { tracker.names = new NameRegistry({ store: globalThis.localStorage }); } catch {}
  let namesSavedAt = Date.now();
  let feed = null;

  function watch(coin) {
    if (!feed || !coin?.curve || coin.phase !== 'curve') return;
    feed.watchTrades(coin.curve, coin.mint);
  }

  /**
   * بعد تأكيد بث صفقات عملة (أول مرة أو بعد انقطاع): نجلب من البلوكتشين كل صفقة بعد آخر صفقة معروفة،
   * ولا نعتمد على سجل صفقاتها حتى يكتمل الجلب. العملة المرصودة لحظة إطلاقها يصبح سجلها كاملاً منذ الإطلاق.
   */
  function repair(coin, at) {
    if (!tracker.coins.has(coin.mint)) return;
    const birth = coin.fresh && !!coin.sig;
    const until = coin.lastSig || (birth ? coin.sig : null);
    if (!until) { if (coin.tradeCov == null || coin.covHold) coin.tradeCov = at; coin.covHold = false; return; }
    const hadCov = coin.tradeCov != null;
    coin.covHold = true;
    checks.repairs++;
    fill.request(coin.mint, {
      until, includeSig: birth && !coin.devSeen ? coin.sig : null,
      onDone: (ok) => {
        if (ok) { if (!hadCov) coin.tradeCov = birth ? coin.createdAt - 1 : at; }
        else coin.tradeCov = at; // تعذر الجلب: السجل كامل من لحظة تأكيد البث فقط
        coin.covHold = false;
      },
    });
  }

  if (live && globalThis.WebSocket) {
    feed = new LiveFeed({
      urls: wsUrls, trades: TRADES, tradeUrls: TRADES ? [heliusWs(tradeKey)] : null,
      perShard: 150, maxShards: 3, // الخطة المجانية: 5 اتصالات متزامنة (3 للصفقات)
      onCreate: (c) => { knownSigs.add(c.sig); watch(tracker.addCreate(c, 'live')); },
      onCurve: (curve, a, slot) => {
        const coin = tracker.coinByCurve(curve);
        if (!coin) return;
        const prev = coin.chain?.realSol;
        tracker.applyChain(coin.mint, a, slot, 'acct');
        if (coin.phase !== 'curve') return;
        if (!feed.isWatched(curve)) { if (coin.tradeCov != null) coin.covHold = true; watch(coin); return; } // عادت للنشاط
        // فحص سلامة: أي تغيّر في احتياطي عملة مغطاة يجب أن تصلنا صفقته؛ إن لم تصل خلال ثوانٍ نجلبها
        if (coin.tradeCov != null && !coin.covHold && slot != null && prev != null && Math.abs(a.realSol - prev) > 1e-9) {
          setTimeout(() => {
            if (coin.lastSlot >= slot || coin.covHold || coin.phase !== 'curve' || !tracker.coins.has(coin.mint)) return;
            checks.missed++;
            feed.noteMiss(coin.curve);
            repair(coin, Date.now());
          }, 8000);
        }
      },
      onTrade: (mint, evs, sig, slot) => {
        const coin = tracker.coins.get(mint);
        if (!coin) return;
        const now = Date.now();
        tracker.markSig(coin, sig);
        for (const ev of evs) {
          if (ev.type === 'TradeEvent' && ev.mint === mint) { tracker.noteLatency(now, ev.ts); tracker.addTrade(mint, ev, sig, slot, now); }
          else if (ev.type === 'CompleteEvent' && ev.mint === mint) tracker.migrate(mint, now, null);
        }
      },
      onTradeAck: (curve, mint, at) => { const coin = tracker.coins.get(mint); if (coin) repair(coin, at); },
      onTradeGap: (metas) => { for (const m of metas) { const c = tracker.coins.get(m.mint); if (c) c.covHold = true; } },
      onUp: (name, t) => { if (name === 'curves') tracker.curvesLiveSince = t; },
      onGap: (name) => {
        if (name !== 'curves') return;
        tracker.curvesLiveSince = null;
        // بدون بث المنحنيات لا نعرف إن عادت عملة متوقف بث صفقاتها للنشاط → سجلها لم يعد مضموناً
        for (const c of tracker.coins.values()) if (c.tradeCov != null && !feed.isWatched(c.curve)) c.tradeCov = null;
      },
    });
    tracker.onMigrate = (coin) => feed.unwatchTrades(coin.curve);
    tracker.onRemove = (coin) => feed.unwatchTrades(coin.curve);
  }

  const pp = new PumpPortalFeed({
    onCreate: (c) => { if (c.sig) knownSigs.add(c.sig); watch(tracker.addCreate({ ...c, t: Date.now() }, 'pp')); },
    onMigrate: (m) => tracker.migrate(m.mint, Date.now(), m.pool),
  });
  const chain = new ChainCreates({
    rpcUrls, intervalMs: 4000, graceMs: 1500, // احتياط إذا انقطع البث: يلتقط أي إطلاق فات خلال ثوانٍ
    isKnownSig: (s) => knownSigs.has(s),
    onCreate: (c) => { knownSigs.add(c.sig); watch(tracker.addCreate(c, 'chain')); },
  });
  const markets = new Markets({ tracker });
  const backfill = new Backfill({ tracker });
  const curves = new CurveWatcher({ tracker, rpcUrls });

  /** المحافظ الأهم لفحص التمويل: المطور، ثم المحافظ التي تصنع أكبر حصة من فوليوم كل عملة نشطة. */
  function wantFunding(now) {
    if (!funding) return;
    for (const c of tracker.coins.values()) {
      if (c.phase !== 'curve' || !c.trades.length) continue;
      const vol = new Map(); let tot = 0;
      for (const tr of c.trades) if (tr.t > now - 300_000) { vol.set(tr.user, (vol.get(tr.user) || 0) + tr.sol); tot += tr.sol; }
      if (tot < 1) continue; // عملة بفوليوم ضئيل: لا تؤثر
      // الأولوية = حجم ما تصنعه المحفظة من الفوليوم (بالـ SOL)، والمطور أولاً لأنه مفتاح ربط المحافظ به
      if (c.dev) funding.want(c.dev, tot + 1000);
      for (const [u, v] of vol) if (v / tot >= 0.02) funding.want(u, v);
    }
  }

  /** صيانة دورية: بث صفقات كل عملة نشطة على المنحنى، وإيقافه للعملات الخامدة. */
  function maintain() {
    if (!feed) return;
    const now = Date.now();
    wantFunding(now);
    if (now - namesSavedAt > 30_000) { namesSavedAt = now; tracker.names.save(); }
    for (const c of tracker.coins.values()) {
      if (c.phase !== 'curve' || !c.curve) continue;
      const idle = now - tracker.lastActivity(c) > IDLE_UNWATCH_MS;
      if (feed.isWatched(c.curve)) { if (idle && tracker.curvesLiveSince != null) feed.unwatchTrades(c.curve); }
      else if (!idle) watch(c);
    }
  }

  function start() {
    feed?.start();
    pp.start();
    chain.start();
    curves.start();
    markets.start({ gt: false });
    // GeckoTerminal له حد 30 طلباً/دقيقة: نكمل جلب ما قبل الفتح أولاً ثم نبدأ دورة المشترين الفريدين.
    backfill.run().finally(() => markets.startGt());
    setInterval(() => tracker.prune(), 60_000);
    setInterval(maintain, 5000);
  }

  const status = () => ({
    live: feed ? feed.status() : null, liveTrades: !!feed && TRADES, liveCreates: feed?.creates ?? 0, curvesLiveSince: tracker.curvesLiveSince,
    fill: fill.info(), checks: { ...checks }, trades: tracker.stats.trades, funding: funding ? funding.info() : null,
    limits: { publicnode: LIMITS.publicnode.info(), gecko: LIMITS.gecko.info() }, curveFixed: tracker.stats.curveFixed || 0,
    pumpportal: pp.status, ppLastMsgAt: pp.lastMsgAt, ppPools: pp.pools, ppOtherSample: pp.otherSample,
    chain: chain.status, chainCreates: chain.total, chainRecovered: chain.recovered, curves: curves.status, curveReads: curves.reads, curveErrors: curves.errors,
    backfill: backfill.status, backfilled: backfill.added,
    dex: markets.status.dex, dexAt: markets.lastOk.dex, gt: markets.status.gt, gtAt: markets.lastOk.gt,
    solUsd: tracker.solUsd, coins: tracker.coins.size, startedAt: tracker.stats.startedAt, retainMin,
  });

  return {
    start,
    snapshot: () => ({ t: Date.now(), status: status(), rows: [...tracker.coins.values()].map((c) => tracker.row(c)) }),
    /** للتحقق الآلي: سجل صفقات عملة كما تعرفه الصفحة (التوقيع، الوقت، المبلغ، الاتجاه، المحفظة، التوكن، البلوك). */
    trades: (mint) => {
      const c = tracker.coins.get(mint);
      return c ? { cov: c.tradeCov, hold: c.covHold, createdAt: c.createdAt, createSlot: c.createSlot, launch: [...c.launchWallets], ring: tracker.ringsFor(c)?.wallets.size ?? 0,
        list: c.trades.map((t) => [t.key.split(':')[0], t.t, t.sol, t.isBuy, t.user, t.tok, t.slot]) } : null;
    },
    detail: (mint) => {
      const c = tracker.coins.get(mint);
      return c ? { ...tracker.row(c), uri: c.uri, curve: c.curve, sig: c.sig, solUsd: tracker.solUsd, tradesKnown: c.tot.n, watched: !!feed?.isWatched(c.curve) } : null;
    },
  };
}
