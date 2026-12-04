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
// بث الصفقات: اشتراك واحد على برنامج pump.fun كله (مثل ما تعمل المشاريع: بث للبرنامج لا لكل عملة)، مجاني من العقدة العامة.
// كل معاملة لكل العملات تصل بحدثها الكامل، فلا سقف لعدد العملات ولا عملة تعلق على اشتراك معطوب.
// وأي صفقة تفوته تُكتشف من تغيّر احتياطي منحناها (بث المنحنيات) وتُجلب من البلوكتشين تلقائياً.

export function createEngine({ retainMin = 120, rpcUrls = RPCS, wsUrls = WSS, live = true, tradeKey = '' } = {}) {
  const tracker = new Tracker({ retainMs: retainMin * 60_000 });
  tracker.tradesOn = true; // بث الصفقات مجاني للجميع (لا يحتاج مفتاحاً)
  const knownSigs = new Set();
  // جلب ما فات: العقدة العامة أولاً (مجانية)، ومفتاح Helius (إن وُجد) احتياط فقط إذا رفضت
  const fill = new TradeFill({ tracker, rpcUrls: tradeKey ? [rpcUrls[0], `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(tradeKey)}`] : rpcUrls });
  // مصدر تمويل المحافظ المؤثرة (لكشف العناقيد): من العقدة العامة المجانية فقط، بمعدل محدود، ومحفوظ في المتصفح
  const funding = new FundingResolver({ rpcUrls: [rpcUrls[0]] });
  tracker.funderOf = (w) => funding.funderOf(w); tracker.fundKnown = (w) => funding.known(w);
  // سجل الرموز محفوظ في المتصفح: يكشف النسخ المقلدة حتى لو ظهرت الأصلية في جلسة سابقة
  try { tracker.names = new NameRegistry({ store: globalThis.localStorage }); } catch {}
  let namesSavedAt = Date.now();
  let feed = null;
  // تغطية الصفقات من بث البرنامج: متى يكتمل سجل كل عملة، والفائت يُجلب، ونسبة الاكتمال
  const sync = new StreamCoverage({ tracker, fill, onMiss: () => feed?.noteMiss(), streamSlot: () => feed?.maxSlot ?? null, readCurves: (coins) => curves.readMany(coins) });
  const cover = (coin) => sync.cover(coin);

  if (live && globalThis.WebSocket) {
    feed = new LiveFeed({
      urls: wsUrls, trades: true, tradeConns: 2,
      onCreate: (c) => { knownSigs.add(c.sig); cover(tracker.addCreate(c, 'live')); },
      onCurve: (curve, a, slot) => {
        const coin = tracker.coinByCurve(curve);
        if (!coin) return;
        tracker.applyChain(coin.mint, a, slot, 'acct');
        sync.curve(coin, a, slot);
      },
      onTx: (evs, sig, slot) => sync.tx(evs, sig, slot),
      onTradeUp: (t) => sync.up(t),
      onTradeGap: (from, lastMsgAt) => sync.gap(lastMsgAt),
      onUp: (name, t) => { if (name === 'curves') tracker.curvesLiveSince = t; },
      onGap: (name) => { if (name === 'curves') tracker.curvesLiveSince = null; },
    });
  }

  const pp = new PumpPortalFeed({
    onCreate: (c) => { if (c.sig) knownSigs.add(c.sig); cover(tracker.addCreate({ ...c, t: Date.now() }, 'pp')); },
    onMigrate: (m) => tracker.migrate(m.mint, Date.now(), m.pool),
  });
  const chain = new ChainCreates({
    rpcUrls, intervalMs: 4000, graceMs: 1500, // احتياط إذا انقطع البث: يلتقط أي إطلاق فات خلال ثوانٍ
    isKnownSig: (s) => knownSigs.has(s),
    onCreate: (c) => { knownSigs.add(c.sig); cover(tracker.addCreate(c, 'chain')); },
  });
  const markets = new Markets({ tracker });
  const backfill = new Backfill({ tracker, onAdd: (coin) => cover(coin) });
  const curves = new CurveWatcher({ tracker, rpcUrls });

  /** المحافظ الأهم لفحص التمويل: المطور، ثم المحافظ التي تصنع أكبر حصة من فوليوم كل عملة نشطة. */
  function wantFunding(now) {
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

  /** صيانة دورية: محافظ فحص التمويل، وحفظ سجل الرموز، وتنظيف الصفقات المنتظرة لعملات لم تصل. */
  function maintain() {
    const now = Date.now();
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
    live: feed ? feed.status() : null, liveTrades: !!feed, liveCreates: feed?.creates ?? 0, curvesLiveSince: tracker.curvesLiveSince,
    tradeStream: sync.info(fill.added),
    fill: fill.info(), checks: { ...sync.checks }, trades: tracker.stats.trades, funding: funding.info(),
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
      return c ? { ...tracker.row(c), uri: c.uri, curve: c.curve, sig: c.sig, solUsd: tracker.solUsd, tradesKnown: c.tot.n, watched: sync.since != null && c.tradeCov != null } : null;
    },
  };
}
