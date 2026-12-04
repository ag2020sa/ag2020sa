// السيولة الحقيقية من حساب منحنى الربط على البلوكتشين مباشرة (المستند: "التحقق من الاحتياطيات الفعلية").
// أثبت التحقق الحي أمرين:
//  1) pump.fun لم يعد يبدأ كل العملات بنفس الاحتياطي الافتراضي (30 SOL)؛ لكل عملة ثوابتها.
//  2) سعر DexScreener لا يطابق احتياطي المنحنى دائماً (خصوصاً المنحنيات غير القياسية).
// لذلك نقرأ حساب المنحنى نفسه دورياً لكل عملة على المنحنى. المزود العام يقبل حتى 10 حسابات في الطلب.

import { fromBase64 } from '../util/bytes.js';

const DISC = [23, 183, 248, 55, 96, 216, 172, 96]; // sha256("account:BondingCurve")[:8]

import { guardedFetch, limiterFor } from '../util/limiter.js';

export function parseCurveAccount(b64) {
  const b = fromBase64(b64);
  if (b.length < 49) return null;
  for (let i = 0; i < 8; i++) if (b[i] !== DISC[i]) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u = (o) => Number(v.getBigUint64(o, true));
  return { vTok: u(8) / 1e6, vSol: u(16) / 1e9, realTok: u(24) / 1e6, realSol: u(32) / 1e9, supply: u(40) / 1e6, complete: b[48] === 1 };
}

export class CurveWatcher {
  constructor({ tracker, rpcUrls, fetchImpl = (...a) => globalThis.fetch(...a), batch = 10, gapMs = 900 }) {
    Object.assign(this, { tracker, rpcUrls, fetch: fetchImpl, batch, gapMs });
    this.status = 'idle'; this.reads = 0; this.errors = 0; this.timer = null; this.pauseUntil = 0;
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

  /** فترة التحديث حسب نشاط العملة: الساخنة كل ~5ث، النشطة كل ~15ث، الهادئة كل دقيقة، الخامدة كل 3 دقائق. */
  interval(c, now) {
    // بث المنحنيات اللحظي حي منذ قبل آخر قراءة: أي تغيير كان سيصل فوراً، فلا حاجة للقراءة الدورية إلا كتحقق نادر
    if (this.tracker.curvesLiveSince != null && c.chain && c.chain.at >= this.tracker.curvesLiveSince) return 5 * 60_000;
    const age = now - c.createdAt;
    if (c.dex && (c.dex.buys5 || 0) + (c.dex.sells5 || 0) >= 15) return 5_000;
    if (age < 10 * 60_000 || (c.dex && c.dex.vol5 > 0)) return 15_000;
    if (age < 60 * 60_000) return 60_000;
    return 180_000;
  }

  start() { this.tick(); }
  stop() { clearTimeout(this.timer); }

  async tick() {
    const now = Date.now();
    if (now >= this.pauseUntil) {
      const due = [...this.tracker.coins.values()]
        .filter((c) => c.phase === 'curve' && c.curve && now - Math.max(c.chain?.at || 0, c._chainTry || 0) >= this.interval(c, now))
        .sort((a, b) => (a.chain?.at || 0) - (b.chain?.at || 0))
        .slice(0, this.batch);
      if (due.length) {
        for (const c of due) c._chainTry = now;
        try {
          const res = await this.rpc('getMultipleAccounts', [due.map((c) => c.curve), { encoding: 'base64', commitment: 'confirmed' }]);
          const slot = res.context?.slot ?? null;
          res.value.forEach((acc, i) => {
            const a = acc && parseCurveAccount(acc.data[0]);
            if (a) { this.tracker.applyChain(due[i].mint, a, slot, 'acct'); this.reads++; }
          });
          this.status = 'live';
        } catch (e) {
          this.errors++;
          this.status = 'error: ' + e.message;
          this.pauseUntil = Date.now() + 10_000; // تهدئة عند الرفض أو حد الطلبات
        }
      }
    }
    this.timer = setTimeout(() => this.tick(), this.gapMs);
  }

  /** قراءة فورية لاحتياطي منحنيات عملات محددة (100 في الطلب) → Map(mint → حالة المنحنى). تُطبَّق على المتتبع أيضاً. */
  async readMany(coins) {
    const out = new Map();
    const list = coins.filter((c) => c.curve);
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100);
      const res = await this.rpc('getMultipleAccounts', [part.map((c) => c.curve), { encoding: 'base64', commitment: 'confirmed' }]);
      const slot = res.context?.slot ?? null;
      res.value.forEach((acc, k) => {
        const a = acc && parseCurveAccount(acc.data[0]);
        if (a) { out.set(part[k].mint, a); this.tracker.applyChain(part[k].mint, a, slot, 'acct'); this.reads++; }
      });
    }
    return out;
  }
}
