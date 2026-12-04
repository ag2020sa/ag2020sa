// فحص الاكتمال من البلوكتشين نفسه (مجاني عبر RPC عام).
// عنوان "سلطة السك" في pump.fun يظهر في معاملات الإنشاء فقط، فقائمة توقيعاته = قائمة كل الإطلاقات.
// أي إطلاق لم يصل من بث PumpPortal (انقطاع اتصال مثلاً) يُجلب ويُفك من سجلاته ويُضاف.

import { PUMP_MINT_AUTHORITY } from '../solana/programs.js';
import { decodeLogs } from '../solana/decode.js';
import { guardedFetch } from '../util/limiter.js';

export class ChainCreates {
  constructor({ rpcUrls, onCreate, isKnownSig, log = () => {}, fetchImpl = (...a) => globalThis.fetch(...a), intervalMs = 6_000, graceMs = 3_000, startAt = Date.now() }) {
    Object.assign(this, { rpcUrls, onCreate, isKnownSig, log, fetch: fetchImpl, intervalMs, graceMs, startAt });
    this.seen = new Set(); this.status = 'idle'; this.lastOkAt = null; this.recovered = 0; this.total = 0; this.timer = null;
    this.retry = new Map(); // توقيعات فشل استردادها مؤقتاً (حد طلبات مثلاً) — تُعاد حتى 4 مرات
  }

  async rpc(method, params) {
    let last;
    for (const url of this.rpcUrls) {
      try {
        const r = await guardedFetch(this.fetch, url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc error');
        return j.result;
      } catch (e) { last = e; }
    }
    throw last;
  }

  start() { if (!this.rpcUrls?.length) { this.status = 'disabled'; return; } this.tick(); }
  stop() { clearTimeout(this.timer); }

  async tick() {
    try {
      const sigs = await this.rpc('getSignaturesForAddress', [PUMP_MINT_AUTHORITY, { limit: 100, commitment: 'confirmed' }]);
      const fresh = [];
      for (const s of sigs) {
        if (this.seen.has(s.signature)) continue;
        this.seen.add(s.signature);
        if (s.err || !s.blockTime || s.blockTime * 1000 < this.startAt - 1000) continue;
        this.total++;
        fresh.push(s);
      }
      // ننتظر قليلاً قبل الاسترداد لنعطي البث فرصة الوصول أولاً
      await new Promise((r) => setTimeout(r, this.graceMs));
      for (const s of [...this.retry.values(), ...fresh]) {
        if (this.isKnownSig(s.signature)) { this.retry.delete(s.signature); continue; }
        await this.recover(s);
      }
      if (this.seen.size > 20000) this.seen = new Set([...this.seen].slice(-5000));
      this.status = 'live'; this.lastOkAt = Date.now();
    } catch (e) {
      this.status = 'error: ' + e.message;
    }
    this.timer = setTimeout(() => this.tick(), this.intervalMs);
  }

  async recover(s) {
    try {
      const tx = await this.rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
      if (!tx) throw new Error('tx not available yet');
      const evs = decodeLogs(tx?.meta?.logMessages);
      const c = evs.find((e) => e.type === 'CreateEvent');
      this.retry.delete(s.signature);
      if (!c) return; // معاملة غير إنشاء (مثل إنشاء مجمع) تذكر نفس العنوان
      const t = evs.find((e) => e.type === 'TradeEvent' && e.mint === c.mint && e.isBuy);
      this.onCreate({
        mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, dev: c.user, curve: c.curve, sig: s.signature,
        t: (c.ts || s.blockTime) * 1000, mayhem: c.mayhem, slot: tx.slot ?? null, supply: c.supply,
        initSol: t ? t.sol : 0, initTok: t ? t.tok : 0, vSol: t ? t.vSol : c.vSol, vTok: t ? t.vTok : c.vTok,
        realSol: t ? t.realSol : 0, realTok: t ? t.realTok : c.realTok, devTrade: t || null,
      });
      this.recovered++;
      await new Promise((r) => setTimeout(r, 150));
    } catch (e) {
      const n = (s._tries || 0) + 1;
      if (n < 4) this.retry.set(s.signature, { ...s, _tries: n }); else this.retry.delete(s.signature);
      this.log('تعذر استرداد إطلاق ' + s.signature.slice(0, 8) + ': ' + e.message);
    }
  }
}
