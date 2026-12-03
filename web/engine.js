// تشغيل المشروع داخل المتصفح: كل المصادر المجانية تُستدعى مباشرة من الصفحة، بدون سيرفر.

import { Tracker } from '../src/core/tracker.js';
import { PumpPortalFeed } from '../src/sources/pumpportal.js';
import { ChainCreates } from '../src/sources/chain.js';
import { Markets } from '../src/sources/markets.js';
import { Backfill } from '../src/sources/backfill.js';
import { CurveWatcher } from '../src/sources/curves.js';

const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];

export function createEngine({ retainMin = 120, rpcUrls = RPCS } = {}) {
  const tracker = new Tracker({ retainMs: retainMin * 60_000 });
  const knownSigs = new Set();

  const pp = new PumpPortalFeed({
    onCreate: (c) => { if (c.sig) knownSigs.add(c.sig); tracker.addCreate({ ...c, t: Date.now() }, 'pp'); },
    onMigrate: (m) => tracker.migrate(m.mint, Date.now(), m.pool),
  });
  const chain = new ChainCreates({
    rpcUrls,
    isKnownSig: (s) => knownSigs.has(s),
    onCreate: (c) => { knownSigs.add(c.sig); tracker.addCreate(c, 'chain'); },
  });
  const markets = new Markets({ tracker });
  const backfill = new Backfill({ tracker });
  const curves = new CurveWatcher({ tracker, rpcUrls });

  function start() {
    pp.start();
    chain.start();
    curves.start();
    markets.start({ gt: false });
    // GeckoTerminal له حد 30 طلباً/دقيقة: نكمل جلب ما قبل الفتح أولاً ثم نبدأ دورة المشترين الفريدين.
    backfill.run().finally(() => markets.startGt());
    setInterval(() => tracker.prune(), 60_000);
  }

  const status = () => ({
    pumpportal: pp.status, ppLastMsgAt: pp.lastMsgAt, ppPools: pp.pools, ppOtherSample: pp.otherSample,
    chain: chain.status, chainCreates: chain.total, chainRecovered: chain.recovered, curves: curves.status, curveReads: curves.reads, curveErrors: curves.errors,
    backfill: backfill.status, backfilled: backfill.added,
    dex: markets.status.dex, dexAt: markets.lastOk.dex, gt: markets.status.gt, gtAt: markets.lastOk.gt,
    solUsd: tracker.solUsd, coins: tracker.coins.size, startedAt: tracker.stats.startedAt, retainMin,
  });

  return {
    start,
    snapshot: () => ({ t: Date.now(), status: status(), rows: [...tracker.coins.values()].map((c) => tracker.row(c)) }),
    detail: (mint) => {
      const c = tracker.coins.get(mint);
      return c ? { ...tracker.row(c), uri: c.uri, curve: c.curve, sig: c.sig, solUsd: tracker.solUsd } : null;
    },
  };
}
