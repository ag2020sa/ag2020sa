// مصدر تمويل المحافظ (لكشف العناقيد والمحافظ المرتبطة) — نفس منهج Bitquery 2026 (المرحلة الثانية):
// أول معاملة للمحفظة على البلوكتشين هي التي أرسلت لها أول SOL، ودافع رسومها هو الممول.
// - المحفظة القديمة كثيرة المعاملات (1000+) تُترك: ليست محفظة مستحدثة لعملية واحدة.
// - الممول العام (منصات التداول ومحافظ الخدمات: 1000 معاملة أو أكثر خلال أقل من يوم) لا يُعد رابطاً بين المحافظ.
// النتائج تُحفظ في المتصفح (مصدر تمويل المحفظة لا يتغير)، والطلبات من العقدة العامة المجانية بمعدل محدود.

import { guardedFetch, limiterFor } from '../util/limiter.js';

const LS_KEY = 'mi.funding.v1';
const MAX_SAVED = 20000;
const MAX_QUEUE = 400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class FundingResolver {
  constructor({ rpcUrls, fetchImpl = (...a) => globalThis.fetch(...a), gapMs = 350, store = globalThis.localStorage, log = () => {} }) {
    Object.assign(this, { rpcUrls, fetch: fetchImpl, gapMs, store, log });
    this.w = new Map();       // wallet -> { f: funder|null, t: ثانية التمويل|null, old: bool }
    this.pub = new Map();     // funder -> true (عام) / false (خاص)
    this.queue = new Map();   // wallet -> priority
    this.status = 'idle'; this.done = 0; this.errors = 0; this.calls = 0; this.pauseUntil = 0;
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(this.store?.getItem(LS_KEY) || 'null');
      if (j?.w) for (const [k, v] of j.w) this.w.set(k, v);
      if (j?.p) for (const [k, v] of j.p) this.pub.set(k, v);
    } catch {}
  }

  save() {
    try {
      const w = [...this.w.entries()].slice(-MAX_SAVED), p = [...this.pub.entries()].slice(-5000);
      this.store?.setItem(LS_KEY, JSON.stringify({ w, p }));
    } catch {}
  }

  /** الممول المعروف لمحفظة (أو null إن لم يُعرف بعد، أو كانت محفظة قديمة، أو كان ممولها عاماً). */
  funderOf(wallet) {
    const r = this.w.get(wallet);
    if (!r || !r.f || r.old) return null;
    return this.pub.get(r.f) === false ? r.f : null;
  }

  known(wallet) { return this.w.has(wallet); }

  want(wallet, priority) {
    if (!wallet || this.w.has(wallet)) return;
    const p = this.queue.get(wallet);
    if (p == null || priority > p) this.queue.set(wallet, priority);
    if (this.queue.size > MAX_QUEUE) {
      // الطابور محدود: تُترك المحافظ الأقل تأثيراً (أقل فوليوم)
      const keep = [...this.queue.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_QUEUE >> 1);
      this.queue = new Map(keep);
    }
    if (!this.running) { this.running = true; this.loop().finally(() => { this.running = false; }); }
  }

  async rpc(method, params) {
    this.calls++;
    let last;
    for (const url of this.rpcUrls) {
      // مزود في تهدئة بعد رفض (429) ويوجد بديل: نتخطاه بدل الانتظار
      const lim = limiterFor(url);
      if (lim && lim.cooling() && url !== this.rpcUrls[this.rpcUrls.length - 1]) continue;
      try {
        const r = await guardedFetch(this.fetch, url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, { low: true });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc');
        return j.result;
      } catch (e) { last = e; }
    }
    throw last;
  }

  async loop() {
    let since = 0;
    while (this.queue.size) {
      const now = Date.now();
      if (now < this.pauseUntil) { await sleep(this.pauseUntil - now); continue; }
      let best = null, bp = -Infinity;
      for (const [w, p] of this.queue) if (p > bp) { best = w; bp = p; }
      this.queue.delete(best);
      try { await this.resolve(best); this.done++; this.status = 'live'; }
      catch (e) { this.errors++; this.status = 'error: ' + e.message; this.pauseUntil = Date.now() + 8000; this.queue.set(best, bp - 1); }
      if (++since % 20 === 0) this.save();
    }
    this.save();
  }

  async resolve(wallet) {
    const sigs = await this.rpc('getSignaturesForAddress', [wallet, { limit: 1000 }]);
    await sleep(this.gapMs);
    if (!Array.isArray(sigs) || !sigs.length) { this.w.set(wallet, { f: null, t: null, old: false }); return; }
    if (sigs.length >= 1000) { this.w.set(wallet, { f: null, t: null, old: true }); return; }
    const first = sigs[sigs.length - 1];
    const tx = await this.rpc('getTransaction', [first.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
    await sleep(this.gapMs);
    const keys = [...(tx?.transaction?.message?.accountKeys || []), ...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
    const i = keys.indexOf(wallet), payer = keys[0];
    const funded = i > 0 && tx?.meta && tx.meta.postBalances[i] > tx.meta.preBalances[i];
    const f = funded && payer && payer !== wallet ? payer : null;
    // أقدم معاملة متاحة دفعت المحفظة رسومها من رصيدها: تمويلها أقدم من سجل العقدة العامة (~يوم) → محفظة قائمة وليست مستحدثة
    this.w.set(wallet, { f, t: first.blockTime ?? null, old: !f && i === 0 });
    if (f && !this.pub.has(f)) {
      // ممول عام؟ (منصة تداول أو خدمة: نشاط كثيف جداً)
      const fs = await this.rpc('getSignaturesForAddress', [f, { limit: 1000 }]);
      await sleep(this.gapMs);
      const busy = Array.isArray(fs) && fs.length >= 1000 && (fs[0].blockTime - fs[fs.length - 1].blockTime) < 86400;
      this.pub.set(f, busy);
    }
  }

  info() { return { status: this.status, known: this.w.size, queued: this.queue.size, done: this.done, errors: this.errors, calls: this.calls, funders: this.pub.size }; }
}
