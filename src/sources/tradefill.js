// جلب ما فات من صفقات عملة عبر RPC عام (HTTP)، حتى يبقى سجل صفقاتها كاملاً:
//  - مرة عند بدء بث صفقات العملة: صفقات الثواني الأولى (القنّاصة) تقع قبل تأكيد الاشتراك، فتُجلب من البلوكتشين.
//  - بعد أي انقطاع في البث: كل ما بعد آخر صفقة معروفة.
// كل معاملة تُفك من سجلاتها (أحداث TradeEvent) وتضاف بنفس مفتاحها، فلا تتكرر صفقة وصلت من البث.

import { decodeLogs } from '../solana/decode.js';
import { guardedFetch, limiterFor } from '../util/limiter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TradeFill {
  constructor({ tracker, rpcUrls, fetchImpl = (...a) => globalThis.fetch(...a), gapMs = 200, delayMs = 2000, log = () => {} }) {
    Object.assign(this, { tracker, rpcUrls, fetch: fetchImpl, gapMs, delayMs, log });
    this.jobs = new Map(); // mint -> job
    this.workers = 0; this.status = 'idle';
    this.done = 0; this.failed = 0; this.txs = 0; this.added = 0; this.pauseUntil = 0;
  }

  async rpc(method, params) {
    let last;
    for (const url of this.rpcUrls) {
      // مزود في تهدئة بعد رفض (429) ويوجد بديل: نتخطاه بدل الانتظار
      const lim = limiterFor(url);
      if (lim && lim.cooling() && url !== this.rpcUrls[this.rpcUrls.length - 1]) continue;
      try {
        const r = await guardedFetch(this.fetch, url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc error');
        return j.result;
      } catch (e) { last = e; }
    }
    throw last;
  }

  /**
   * طلب جلب صفقات عملة بعد توقيع معيّن (until). onDone(ok) يُستدعى عند الانتهاء.
   * includeSig: معاملة الإنشاء نفسها (فيها صفقة المطور) إن لم تصل بعد.
   */
  request(mint, { until, includeSig = null, onDone }) {
    const ex = this.jobs.get(mint);
    if (ex) { ex.onDone.push(onDone); return; }
    this.jobs.set(mint, { mint, until, includeSig, onDone: [onDone], readyAt: Date.now() + this.delayMs, tries: 0 });
    this.kick();
  }

  kick() {
    // حتى 3 عمليات جلب متوازية حتى لا يتأخر الجلب في أوقات الإطلاقات الكثيفة
    while ((this.workers || 0) < 2 && this.jobs.size > (this.workers || 0)) {
      this.workers = (this.workers || 0) + 1;
      this.loop().finally(() => { this.workers--; });
    }
  }

  async loop() {
    while (this.jobs.size) {
      const now = Date.now();
      if (now < this.pauseUntil) { await sleep(this.pauseUntil - now); continue; }
      let job = null;
      for (const j of this.jobs.values()) if (j.readyAt <= now && (!job || j.readyAt < job.readyAt)) job = j;
      if (!job) { await sleep(200); continue; }
      this.jobs.delete(job.mint);
      let ok = false;
      try { ok = await this.run(job); this.status = 'live'; }
      catch (e) {
        this.status = 'error: ' + e.message;
        this.pauseUntil = Date.now() + 3000;
        if (++job.tries < 3) { job.readyAt = Date.now() + 2000 * job.tries; this.jobs.set(job.mint, job); continue; }
      }
      ok ? this.done++ : this.failed++;
      for (const f of job.onDone) try { f?.(ok); } catch {}
    }
  }

  async run(job) {
    const coin = this.tracker.coins.get(job.mint);
    if (!coin?.curve) return false;
    const opts = { limit: 1000, commitment: 'confirmed' };
    if (job.until) opts.until = job.until;
    const sigs = await this.rpc('getSignaturesForAddress', [coin.curve, opts]);
    if (!Array.isArray(sigs)) throw new Error('bad response');
    if (sigs.length >= 1000) return false; // أكثر من الحد: لا نضمن الاكتمال، والتغطية تبدأ من البث فقط
    const list = sigs.filter((s) => !s.err).reverse(); // الأقدم أولاً
    if (job.includeSig && !coin.devSeen && !list.some((s) => s.signature === job.includeSig)) list.unshift({ signature: job.includeSig });
    for (const s of list) {
      if (coin.seenSigs?.has(s.signature)) continue;
      const tx = await this.rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
      if (!tx) throw new Error('tx not available yet');
      this.txs++;
      for (const ev of decodeLogs(tx.meta?.logMessages)) {
        if (ev.type === 'TradeEvent' && ev.mint === job.mint) {
          if (this.tracker.addTrade(job.mint, ev, s.signature, tx.slot ?? null, this.tracker.localTime(ev.ts || tx.blockTime))) this.added++;
        } else if (ev.type === 'CompleteEvent' && ev.mint === job.mint) this.tracker.migrate(job.mint, Date.now(), null);
      }
      coin.seenSigs?.add(s.signature);
      await sleep(this.gapMs);
    }
    return true;
  }

  info() { return { status: this.status, queued: this.jobs.size, done: this.done, failed: this.failed, txs: this.txs, added: this.added }; }
}
