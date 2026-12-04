// المحافظ المشتركة بين العملات (حلقات / مزارع): مجموعة واحدة من المحافظ تتداول عدة عملات معاً.
// مثال حي: 6 عملات بنفس الاسم أُطلقت خلال 4 دقائق من 6 محافظ مطور مختلفة، و24–30 من محافظ كل عملة
// (65–79% من فوليومها) هي نفس المحافظ في العملات الأخرى. كل عملة وحدها تبدو بمحافظ "مختلفة".
//
// المنهج: تقاطع محافظ كل زوج عملات خلال آخر ~10 دقائق. إذا اشتركت عملتان في 8 محافظ أو أكثر، وكانت المشتركة
// نصف محافظ العملة الأصغر على الأقل، فالمحافظ المشتركة تُعد حلقة واحدة في العملتين
// (Bitquery 2026: تجميع المحافظ في عنقود واحد بالمجمعات المشتركة والتمويل والتحويلات).

export const RING = {
  MIN_SHARED: 8,   // أقل عدد محافظ مشتركة بين عملتين
  MIN_FRAC: 0.5,   // نسبة المشتركة من محافظ العملة الأصغر
  MAX_FAN: 80,     // محفظة تتداول أكثر من هذا العدد من العملات لا تُستخدم للربط (لا تُستثنى من التصنيف)
};

/**
 * coins: عملات المتتبع ({ mint, dev, trades:[{t,user}] }).
 * يرجع Map: mint -> { wallets: Set (محافظ الحلقة في هذه العملة), sisters: Set (العملات المرتبطة) }
 */
export function findRings(coins, since, opt = RING) {
  const sets = new Map();
  for (const c of coins) {
    const tr = c.trades;
    if (!tr || tr.length < opt.MIN_SHARED) continue;
    const s = new Set();
    for (let i = tr.length - 1; i >= 0 && tr[i].t > since; i--) if (tr[i].user !== c.dev) s.add(tr[i].user);
    if (s.size >= opt.MIN_SHARED) sets.set(c.mint, s);
  }
  const inv = new Map();
  for (const [m, s] of sets) for (const w of s) { const a = inv.get(w); a ? a.push(m) : inv.set(w, [m]); }
  const pair = new Map();
  for (const ms of inv.values()) {
    if (ms.length < 2 || ms.length > opt.MAX_FAN) continue;
    for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
      const k = ms[i] < ms[j] ? ms[i] + '|' + ms[j] : ms[j] + '|' + ms[i];
      pair.set(k, (pair.get(k) || 0) + 1);
    }
  }
  const out = new Map();
  const get = (m) => { let r = out.get(m); if (!r) out.set(m, (r = { wallets: new Set(), sisters: new Set() })); return r; };
  for (const [k, n] of pair) {
    if (n < opt.MIN_SHARED) continue;
    const [a, b] = k.split('|');
    const A = sets.get(a), B = sets.get(b);
    if (n < opt.MIN_FRAC * Math.min(A.size, B.size)) continue;
    const [S, L] = A.size <= B.size ? [A, B] : [B, A];
    const ra = get(a), rb = get(b);
    ra.sisters.add(b); rb.sisters.add(a);
    for (const w of S) if (L.has(w)) { ra.wallets.add(w); rb.wallets.add(w); }
  }
  return out;
}
