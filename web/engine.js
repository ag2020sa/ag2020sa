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
import { StreamCoverage } from '../src/core/coverage.js';

// العقدة العامة فقط: api.mainnet-beta.solana.com ترفض طلبات المتصفح (403) فكانت تضيف أخطاء بلا فائدة
const RPCS = ['https://solana-rpc.publicnode.com'];
const WSS = ['wss://solana-rpc.publicnode.com'];
const IDLE_UNWATCH_MS = 10 * 60_000; // عملة بلا أي نشاط 10 دقائق: نوقف بث صفقاتها، ويعود تلقائياً عند أول تغيّر في منحناها
// بث صفقات كل عملة يحتاج مزوداً موثوقاً. قياسات 4 ديسمبر على بيانات حقيقية:
//  - بث برنامج pump.fun كله من العقدة العامة: يُقبل ولا يصل منه شيء (صفر في 8 دقائق)، وحجمه ~ألف معاملة/ث أغلبها فاشلة.
//  - الاشتراك لكل عملة على العقدة العامة: 39% فقط (20 من 31 عملة نشطة لم يصلها شيء رغم تأكيد الاشتراك).
// لذلك يعمل البث لكل عملة بمفتاح Helius المجاني (يُحفظ في متصفح المستخدم فقط)، مع إصلاح ذاتي وفحص اكتمال.
const heliusWs = (key) => `wss://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`;

export function createEngine({ retainMin = 120, rpcUrls = RPCS, wsUrls = WSS, live = true, tradeKey = '' } = {}) {
  const TRADES = !!tradeKey;
  const tracker = new Tracker({ retainMs: retainMin * 60_000 });
  tracker.tradesOn = TRADES;
  const knownSigs = new Set();
  // جلب ما فات: العقدة العامة أولاً (مجانية)، وHelius احتياط فقط إذا رفضت (يستهلك من رصيد المفتاح)
  const fill = new TradeFill({ tracker, rpcUrls: tradeKey ? [rpcUrls[0], `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(tradeKey)}`] : rpcUrls });
  // مصدر تمويل المحافظ المؤثرة (لكشف العناقيد): من العقدة العامة المجانية فقط، بمعدل محدود، ومحفوظ في المتصفح
  const funding = TRADES ? new FundingResolver({ rpcUrls: [rpcUrls[0]] }) : null;
  if (funding) { tracker.funderOf = (w) => funding.funderOf(w); tracker.fundKnown = (w) => funding.known(w); }
  // سجل الرموز محفوظ في المتصفح: يكشف النسخ المقلدة حتى لو ظهرت الأصلية في جلسة سابقة
  try { tracker.names = new NameRegistry({ store: globalThis.localStorage }); } catch {}
  let namesSavedAt = Date.now();
  let feed = null;
  let curves = null;
  // تغطية صفقات كل عملة: متى يكتمل سجلها، والفائت يُجلب في الخلفية، والانقطاع يُحسم بالاحتياطي، ونسبة الاكتمال
  const sync = new StreamCoverage({ tracker, fill,
    live: (coin) => !!feed?.tradeLive(coin.curve), slotFor: (coin) => feed?.slotFor(coin.curve) ?? null,
    onMiss: (coin) => feed?.noteMiss(coin.curve), readCurves: (coins) => curves.readMany(coins) });

  function watch(coin) {
    if (!coin) return coin;
    sync.added(coin);
    if (feed && TRADES && coin.curve && coin.phase === 'curve') feed.watchTrades(coin.curve, coin.mint);
    return coin;
  }

  if (live && globalThis.WebSocket) {
    feed = new LiveFeed({
      urls: wsUrls, trades: TRADES, tradeUrls: TRADES ? [heliusWs(tradeKey)] : null,
      perShard: 150, maxShards: 3, // الخطة المجانية: 5 اتصالات متزامنة (3 للصفقات)
      onCreate: (c) => { knownSigs.add(c.sig); watch(tracker.addCreate(c, 'live')); },
      onCurve: (curve, a, slot) => {
        const coin = tracker.coinByCurve(curve);
        if (!coin) return;
        tracker.applyChain(coin.mint, a, slot, 'acct');
        if (coin.phase === 'curve' && TRADES && !feed.isWatched(curve)) watch(coin); // عادت للنشاط: يعود بثها ويُحسم ما فاتها عند تأكيده
        sync.curve(coin, a, slot);
      },
      onTrade: (mint, evs, sig, slot) => {
        const coin = tracker.coins.get(mint);
        if (coin) tracker.markSig(coin, sig); // معاملة على منحناها بلا صفقة لها: لا نعيد جلبها
        sync.tx(evs, sig, slot);
      },
      onTradeAck: (curve, mint, at) => { const coin = tracker.coins.get(mint); if (coin) sync.up(coin, at); },
      onTradeGap: (metas, from, to) => { for (const m of metas) { const c = tracker.coins.get(m.mint); if (c) sync.gap(c, to, true); } },
      onUp: (name, t) => {
        if (name !== 'curves') return;
        tracker.curvesLiveSince = t;
        // عاد بث المنحنيات: العملات المتوقف بثها (خمول) نقرأ منحنياتها؛ ما تغيّر أثناء الانقطاع يعود بثه ويُحسم
        const idle = [...tracker.coins.values()].filter((c) => c.phase === 'curve' && c.gapCheck && !feed.isWatched(c.curve));
        if (idle.length && curves) curves.readMany(idle).then((m) => {
          for (const c of idle) {
            const a2 = m.get(c.mint);
            if (a2 && c.gapCheck?.sol != null && Math.round(a2.realSol * 1e9) === c.gapCheck.sol) c.covHold = false;
            else watch(c);
          }
        }, () => {});
      },
      onGap: (name) => {
        if (name !== 'curves') return;
        tracker.curvesLiveSince = null;
        // بدون بث المنحنيات لا نعرف إن عادت عملة متوقف بثها للنشاط → «تقريبية» حتى يعود ونقرأ منحناها
        for (const c of tracker.coins.values()) if (c.tradeCov != null && !feed.isWatched(c.curve)) { sync.gap(c, Date.now(), false); c.covHold = true; }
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
  const backfill = new Backfill({ tracker, onAdd: (coin) => watch(coin) });
  curves = new CurveWatcher({ tracker, rpcUrls });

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

  /** صيانة دورية: بث صفقات كل عملة نشطة (والخاملة 10 دقائق يتوقف بثها)، ومحافظ فحص التمويل، وحفظ سجل الرموز. */
  function maintain() {
    const now = Date.now();
    if (feed && TRADES) {
      for (const c of tracker.coins.values()) {
        if (c.phase !== 'curve' || !c.curve) continue;
        const idle = now - tracker.lastActivity(c) > IDLE_UNWATCH_MS;
        const watched = feed.isWatched(c.curve);
        // إيقاف بث الخاملة فقط وبث المنحنيات حي (يرجعها فور أي نشاط)؛ نحفظ احتياطيها لنحسم عند عودتها
        if (watched && idle && tracker.curvesLiveSince != null) { feed.unwatchTrades(c.curve); sync.gap(c, now, false); }
        else if (!watched && !idle) watch(c); // لم يُشترك بعد (سعة ممتلئة أو رفض مؤقت): نعيد المحاولة
      }
    }
    wantFunding(now);
    sync.prune(now);
    if (now - namesSavedAt > 30_000) { namesSavedAt = now; tracker.names.save(); }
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
    tradeStream: sync.info(fill.added),
    fill: fill.info(), checks: { ...sync.checks }, trades: tracker.stats.trades, funding: funding ? funding.info() : null,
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
      return c ? { ...tracker.row(c), uri: c.uri, curve: c.curve, sig: c.sig, solUsd: tracker.solUsd, tradesKnown: c.tot.n, watched: !!feed?.tradeLive(c.curve) } : null;
    },
  };
}
