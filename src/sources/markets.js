// مصادر المقاييس المجانية:
// - DexScreener: القيمة السوقية، السعر، فوليوم 5د/1س/24س، عدد صفقات الشراء والبيع، تغير السعر، وسيولة PumpSwap.
// - GeckoTerminal: عدد المشترين والبائعين الفريدين خلال 5 دقائق.
// - Coinbase: سعر SOL بالدولار.
// كل العملات تمر بالدور حسب أقدم تحديث (بدون عينات ولا اختيار عشوائي).

import { guardedFetch, LIMITS } from '../util/limiter.js';

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };

export function parseDexPairs(arr, mints) {
  const want = new Set(mints);
  const best = new Map();
  for (const p of Array.isArray(arr) ? arr : []) {
    const mint = p?.baseToken?.address;
    if (!want.has(mint) || p.chainId !== 'solana') continue;
    if (p.dexId !== 'pumpfun' && p.dexId !== 'pumpswap') continue;
    const cur = best.get(mint);
    // بعد التخرج نعتمد زوج PumpSwap؛ قبله زوج منحنى pump.fun
    if (!cur || (p.dexId === 'pumpswap' && cur.dexId !== 'pumpswap') ||
        (p.dexId === cur.dexId && (num(p.liquidity?.usd) || 0) > (num(cur.liquidity?.usd) || 0))) best.set(mint, p);
  }
  const out = new Map();
  for (const [mint, p] of best) {
    const quoteIsSol = p.quoteToken?.address === 'So11111111111111111111111111111111111111112';
    out.set(mint, {
      dexId: p.dexId, pair: p.pairAddress,
      name: typeof p.baseToken?.name === 'string' ? p.baseToken.name : null,
      symbol: typeof p.baseToken?.symbol === 'string' ? p.baseToken.symbol : null,
      priceSol: quoteIsSol ? num(p.priceNative) : null, priceUsd: num(p.priceUsd),
      mcUsd: num(p.marketCap) ?? num(p.fdv),
      vol5: num(p.volume?.m5) ?? 0, vol1h: num(p.volume?.h1) ?? 0, vol24: num(p.volume?.h24) ?? 0,
      buys5: num(p.txns?.m5?.buys) ?? 0, sells5: num(p.txns?.m5?.sells) ?? 0,
      pc5: num(p.priceChange?.m5), liqUsd: num(p.liquidity?.usd), liqQuote: quoteIsSol ? num(p.liquidity?.quote) : null,
      image: typeof p.info?.imageUrl === 'string' && p.info.imageUrl.startsWith('https://') ? p.info.imageUrl : null,
      pairCreatedAt: num(p.pairCreatedAt),
    });
  }
  return out;
}

export class Markets {
  constructor({ tracker, log = () => {}, fetchImpl = (...a) => globalThis.fetch(...a), dexEveryMs = 2000, gtEveryMs = 10_000 }) {
    Object.assign(this, { tracker, log, fetch: fetchImpl, dexEveryMs, gtEveryMs });
    this.status = { dex: 'idle', gt: 'idle', sol: 'idle' };
    this.lastOk = { dex: null, gt: null, sol: null };
    this.timers = [];
  }

  loop(fn, ms) { const run = async () => { try { await fn(); } catch {} this.timers.push(setTimeout(run, ms)); }; run(); }

  start({ gt = true } = {}) {
    this.loop(() => this.solTick(), 30_000);
    this.loop(() => this.dexTick(), this.dexEveryMs); // 30 عملة لكل طلب ≈ 900 تحديث/دقيقة (حد DexScreener 300 طلب/دقيقة)
    if (gt) this.startGt();
  }

  startGt() { this.loop(() => this.gtTick(), this.gtEveryMs); } // 6 طلبات/دقيقة كحد أقصى (حد GeckoTerminal بدون مفتاح ≈ 10/دقيقة)

  stop() { this.timers.forEach(clearTimeout); }

  async getJson(url) {
    const r = await guardedFetch(this.fetch, url, { headers: { accept: 'application/json' } });
    if (r.status === 429) throw new Error('429');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async solTick() {
    try {
      const j = await this.getJson('https://api.coinbase.com/v2/prices/SOL-USD/spot');
      const v = num(j?.data?.amount);
      if (v > 0) { this.tracker.solUsd = v; this.status.sol = 'live'; this.lastOk.sol = Date.now(); }
    } catch (e) { this.status.sol = 'error: ' + e.message; }
  }

  async dexTick() {
    const now = Date.now();
    // العملات الأحدث من 10 دقائق تُحدَّث كل ~10ث؛ الأقدم كل ~30ث — الكل يمر بالدور.
    const due = this.tracker.queue('dex', (c) => {
      const last = Math.max(c.dex?.at || 0, c._dexTry || 0), age = now - c.createdAt;
      return now - last >= (age < 10 * 60_000 ? 9_000 : 30_000);
    }).slice(0, 30);
    if (!due.length) return;
    try {
      const mints = due.map((c) => c.mint);
      const arr = await this.getJson('https://api.dexscreener.com/tokens/v1/solana/' + mints.join(','));
      const map = parseDexPairs(arr, mints);
      for (const c of due) {
        c._dexTry = now; // كل عملة تأخذ دورها ثم تعود لآخر الصف (المفهرسة وغير المفهرسة بعد)
        const d = map.get(c.mint);
        if (d) this.tracker.applyDex(c.mint, d);
      }
      this.status.dex = 'live'; this.lastOk.dex = now;
    } catch (e) { this.status.dex = 'error: ' + e.message; }
  }

  async gtTick() {
    const now = Date.now();
    if (now < (this.gtPauseUntil || 0) || !LIMITS.gecko.ready()) return; // تهدئة بعد رفض/حد طلبات: لا نرسل ولا ننتظر
    // GeckoTerminal يُستخدم فقط لما لا يغطيه بث الصفقات (المشترون الفريدون بعد التخرج، أو بدون مفتاح):
    // العملات المغطاة ببث كل صفقة يُحسب مشتروها من الصفقات نفسها.
    const tradesOn = !!this.tracker.tradesOn;
    const need = (c) => !tradesOn || c.phase === 'amm' || c.tradeCov == null;
    const seen = new Set(), dup = new Set();
    for (const c of this.tracker.coins.values()) if (c.pair) { if (seen.has(c.pair)) dup.add(c.pair); seen.add(c.pair); }
    const due = this.tracker.queue('gt', (c) => c.pair && !dup.has(c.pair) && c.dex && need(c) && (c.dex.vol5 > 0 || !c.gt) && now - Math.max(c.gt?.at || 0, c._gtTry || 0) >= 20_000).slice(0, 30);
    if (!due.length) return;
    try {
      const j = await this.getJson('https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/' + [...new Set(due.map((c) => c.pair))].join(','));
      const byPool = new Map();
      for (const p of j?.data || []) byPool.set(p?.attributes?.address, p.attributes);
      for (const c of due) {
        c._gtTry = now;
        const a = byPool.get(c.pair);
        if (!a) continue;
        const m5 = a.transactions?.m5 || {};
        this.tracker.applyGt(c.mint, { buyers5: num(m5.buyers), sellers5: num(m5.sellers), traders5: num(m5.unique_traders) });
      }
      this.status.gt = 'live'; this.lastOk.gt = now;
    } catch (e) { this.status.gt = 'error: ' + e.message; this.gtPauseUntil = Date.now() + 30_000; }
  }
}
