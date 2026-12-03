// ثوابت منحنى الربط لكل عملة من حسابها على البلوكتشين مباشرة.
// اكتشف التحقق الحي أن pump.fun لم يعد يبدأ كل العملات بنفس الاحتياطي الافتراضي (30 SOL):
// كل عملة لها احتياطي افتراضي ابتدائي خاص. لذلك نقرأ حساب المنحنى مرة لكل عملة:
//   V0 = vSol − realSol  (الجزء الافتراضي، ثابت طوال عمر المنحنى)
//   K  = vSol × vTok     (حاصل الضرب الثابت)
// ثم السيولة الحقيقية في أي لحظة = √(السعر × K) − V0.

import { fromBase64 } from '../util/bytes.js';

const DISC = [23, 183, 248, 55, 96, 216, 172, 96]; // sha256("account:BondingCurve")[:8]

export function parseCurveAccount(b64) {
  const b = fromBase64(b64);
  if (b.length < 49) return null;
  for (let i = 0; i < 8; i++) if (b[i] !== DISC[i]) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u = (o) => Number(v.getBigUint64(o, true));
  return { vTok: u(8) / 1e6, vSol: u(16) / 1e9, realTok: u(24) / 1e6, realSol: u(32) / 1e9, supply: u(40) / 1e6, complete: b[48] === 1 };
}

export class CurveConstants {
  constructor({ tracker, rpcUrls, fetchImpl = (...a) => globalThis.fetch(...a), everyMs = 4000 }) {
    Object.assign(this, { tracker, rpcUrls, fetch: fetchImpl, everyMs });
    this.status = 'idle'; this.done = 0; this.timer = null;
    // بعض مزودي RPC العامة يرفضون الطلبات الكبيرة من المتصفح؛ نبدأ بدفعة 100 وننزل تلقائياً
    this.modes = [100, 20, 1]; this.mode = 0; this.pauseUntil = 0;
  }

  async rpc(method, params) {
    let last;
    for (const url of this.rpcUrls) {
      try {
        const r = await this.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc error');
        return j.result;
      } catch (e) { last = e; }
    }
    throw last;
  }

  start() { this.tick(); }
  stop() { clearTimeout(this.timer); }

  apply(c, acc) {
    c._ccTry = (c._ccTry || 0) + 1;
    const a = acc && parseCurveAccount(acc.data[0]);
    if (!a || a.complete || !(a.vSol - a.realSol > 0)) return;
    this.tracker.setCurveConst(c.mint, { V0: a.vSol - a.realSol, K: a.vSol * a.vTok, Vt0: (a.vSol * a.vTok) / (a.vSol - a.realSol), offTok: a.vTok - a.realTok, supply: a.supply, from: 'account' });
    this.done++;
  }

  async tick() {
    if (Date.now() >= this.pauseUntil) {
      const size = this.modes[this.mode];
      const due = [...this.tracker.coins.values()].filter((c) => c.phase === 'curve' && c.curve && !(c.curveConst && c.curveConst.from === 'account') && (c._ccTry || 0) < 3)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, size === 1 ? 8 : size);
      if (due.length) {
        try {
          if (size === 1) {
            for (const c of due) this.apply(c, await this.rpc('getAccountInfo', [c.curve, { encoding: 'base64', commitment: 'confirmed' }]).then((r) => r.value));
          } else {
            const res = await this.rpc('getMultipleAccounts', [due.map((c) => c.curve), { encoding: 'base64', commitment: 'confirmed' }]);
            res.value.forEach((acc, i) => this.apply(due[i], acc));
          }
          this.status = 'live';
        } catch (e) {
          this.status = `error (${size}): ${e.message}`;
          if (this.mode < this.modes.length - 1) this.mode++;      // جرّب دفعة أصغر
          else { this.mode = 0; this.pauseUntil = Date.now() + 60_000; } // كل الطرق رُفضت: هدنة دقيقة ثم من جديد
        }
      }
    }
    this.timer = setTimeout(() => this.tick(), this.everyMs);
  }
}
