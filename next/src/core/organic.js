// الفوليوم الحقيقي (العضوي): فوليوم النافذة بعد استبعاد الصفقات المشبوهة بالتداول المصطنع، وفق المستند:
// "الفوليوم بعد استبعاد المشبوه"، ويُطرح المشبوه من جانب الشراء والبيع كلٌّ على حدة (Adjusted Net Buy).
//
// قواعد الكشف (كلها على مستوى الصفقة والمحفظة، من الأبحاث المنشورة):
//  R1 تداول ذري (Meme Coin Factories, CCS 2026 — WT1): نفس المحفظة تشتري وتبيع نفس العملة داخل نفس المعاملة.
//  R1b ذري متعدد المحافظ: داخل نفس المعاملة شراء من محفظة وبيع من أخرى بكمية متطابقة. المعاملة الواحدة يوقّعها
//      الطرفان، فالمحفظتان تحت سيطرة جهة واحدة (امتداد لـ WT1 ولدورات Victor & Weintraud 2021).
//  R2 ذهاب وعودة سريع (CCS 2026 — WT2، نافذة 5 ثوانٍ): نفس المحفظة، اتجاهان متعاكسان، نفس كمية التوكن ونفس السعر تقريباً.
//  R3 أزواج متكررة (Chainalysis 2025): نفس المحفظة لها 3 أزواج شراء/بيع متطابقة أو أكثر خلال النافذة (فرق القيمة أقل من 1%).
//  R4 محفظة صفرية المخاطرة (Midsummer Meme's Dream 2025 بسماحية 2% + Bitquery 2026 نسبة ذهاب وعودة 0.95–1.00):
//      محفظة لها شراءان وبيعان على الأقل ومجموع شرائها ومجموع بيعها متساويان تقريباً (فرق ≤ 2%).
//
// ما لا تغطيه هذه القواعد: محافظ مختلفة يمولها مصدر واحد وتتداول في معاملات منفصلة (Sybil)، لأن كشفها يحتاج تتبع
// تمويل كل محفظة. لذلك "غير مصنف كمشبوه" لا يعني أنه عضوي بالكامل (كما ينص المستند).

export const ORGANIC = {
  WINDOW_MS: 5 * 60 * 1000,
  FAST_MS: 5000,       // R2
  TOK_TOL: 0.02,       // تطابق كمية التوكن (2%)
  SOL_TOL_FAST: 0.02,  // R2: نفس السعر تقريباً (يشمل أثر الرسوم وحركة سعر بسيطة)
  SOL_TOL_PAIR: 0.01,  // R3: Chainalysis أقل من 1%
  PAIRS_MIN: 3,        // R3
  ZERO_TOL: 0.02,      // R4
};

const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-12);

/**
 * يصنّف صفقات عملة ويحسب الفوليوم الحقيقي لنافذة (from, to].
 * trades: [{ t, sol, tok, isBuy, user, sig }] مرتبة زمنياً، وتشمل ما قبل النافذة بقليل لمطابقة الأزواج على حدودها.
 * يرجع مجاميع بالـ SOL (التحويل للدولار عند العرض).
 */
export function organicWindow(trades, from, to, opt = ORGANIC) {
  const ctx = trades.filter((x) => x.t > from - opt.FAST_MS && x.t <= to);
  const inWin = (x) => x.t > from && x.t <= to;
  const flag = new Map(); // trade -> سبب
  const mark = (x, why) => { if (!flag.has(x)) flag.set(x, why); };

  // R1 / R1b: داخل نفس المعاملة
  const bySig = new Map();
  for (const x of ctx) { if (!x.sig) continue; const a = bySig.get(x.sig); a ? a.push(x) : bySig.set(x.sig, [x]); }
  for (const list of bySig.values()) {
    if (list.length < 2) continue;
    const users = new Map();
    for (const x of list) { const u = users.get(x.user) || { b: false, s: false }; x.isBuy ? (u.b = true) : (u.s = true); users.set(x.user, u); }
    for (const x of list) if (users.get(x.user).b && users.get(x.user).s) mark(x, 'atomic');
    const buys = list.filter((x) => x.isBuy && !flag.has(x)), sells = list.filter((x) => !x.isBuy && !flag.has(x));
    for (const b of buys) {
      const s = sells.find((y) => !flag.has(y) && near(b.tok, y.tok, opt.TOK_TOL));
      if (s) { mark(b, 'atomicMulti'); mark(s, 'atomicMulti'); }
    }
  }

  // تجميع حسب المحفظة
  const byUser = new Map();
  for (const x of ctx) { const a = byUser.get(x.user); a ? a.push(x) : byUser.set(x.user, [x]); }
  for (const list of byUser.values()) {
    if (list.length < 2) continue;
    // R2: زوج متعاكس متطابق خلال 5 ثوانٍ
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (flag.has(a)) continue;
      for (let j = i + 1; j < list.length && list[j].t - a.t <= opt.FAST_MS; j++) {
        const b = list[j];
        if (flag.has(b) || b.isBuy === a.isBuy) continue;
        if (near(a.tok, b.tok, opt.TOK_TOL) && near(a.sol, b.sol, opt.SOL_TOL_FAST)) { mark(a, 'fastRoundTrip'); mark(b, 'fastRoundTrip'); break; }
      }
    }
    // R3: أزواج متطابقة متكررة داخل النافذة
    const rest = list.filter((x) => !flag.has(x) && x.t > from - opt.FAST_MS);
    const pairs = [];
    const used = new Set();
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (used.has(a)) continue;
      for (let j = i + 1; j < rest.length; j++) {
        const b = rest[j];
        if (used.has(b) || b.isBuy === a.isBuy) continue;
        if (near(a.tok, b.tok, opt.TOK_TOL) && near(a.sol, b.sol, opt.SOL_TOL_PAIR)) { pairs.push([a, b]); used.add(a); used.add(b); break; }
      }
    }
    if (pairs.length >= opt.PAIRS_MIN) for (const [a, b] of pairs) { mark(a, 'repeatPairs'); mark(b, 'repeatPairs'); }
    // R4: محفظة صفرية المخاطرة خلال النافذة
    const w = list.filter(inWin);
    const nb = w.filter((x) => x.isBuy).length, ns = w.length - nb;
    if (nb >= 2 && ns >= 2) {
      const B = w.filter((x) => x.isBuy).reduce((s, x) => s + x.sol, 0), S = w.filter((x) => !x.isBuy).reduce((s, x) => s + x.sol, 0);
      if (near(B, S, opt.ZERO_TOL)) for (const x of w) mark(x, 'zeroRisk');
    }
  }

  // المجاميع داخل النافذة فقط
  const out = { sol: 0, buySol: 0, sellSol: 0, orgSol: 0, orgBuySol: 0, orgSellSol: 0, trades: 0, flagged: 0,
    byRule: { atomic: 0, atomicMulti: 0, fastRoundTrip: 0, repeatPairs: 0, zeroRisk: 0 }, flaggedWallets: 0, wallets: 0, top5Share: null };
  const flaggedUsers = new Set(), vol = new Map();
  for (const x of ctx) {
    if (!inWin(x)) continue;
    out.trades++; out.sol += x.sol; x.isBuy ? (out.buySol += x.sol) : (out.sellSol += x.sol);
    vol.set(x.user, (vol.get(x.user) || 0) + x.sol);
    const why = flag.get(x);
    if (why) { out.flagged++; out.byRule[why] += x.sol; flaggedUsers.add(x.user); }
    else { out.orgSol += x.sol; x.isBuy ? (out.orgBuySol += x.sol) : (out.orgSellSol += x.sol); }
  }
  out.wallets = vol.size; out.flaggedWallets = flaggedUsers.size;
  if (out.sol > 0) {
    const top = [...vol.values()].sort((a, b) => b - a).slice(0, 5).reduce((s, v) => s + v, 0);
    out.top5Share = top / out.sol; // تركّز الفوليوم في أكبر 5 محافظ (مؤشر من المستند)
  }
  return out;
}
