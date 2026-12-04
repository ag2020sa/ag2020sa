// الفوليوم الحقيقي (العضوي): فوليوم النافذة بعد استبعاد الصفقات المشبوهة بالتداول المصطنع، وفق المستند:
// "الفوليوم بعد استبعاد المشبوه"، ويُطرح المشبوه من جانب الشراء والبيع كلٌّ على حدة (Adjusted Net Buy).
//
// قواعد الكشف (كلها على مستوى الصفقة والمحفظة، من الأبحاث المنشورة):
//  R1 تداول ذري (Meme Coin Factories, CCS 2026 — WT1): نفس المحفظة تشتري وتبيع نفس العملة داخل نفس المعاملة.
//  R1b محافظ متعددة في معاملة واحدة: صفقات لمحفظتين أو أكثر داخل نفس المعاملة (غير معاملة الإنشاء). المعاملة الواحدة
//      يوقّعها كل أصحابها، فالمحافظ تحت سيطرة جهة واحدة (امتداد لـ WT1 ولدورات Victor & Weintraud 2021).
//  R2 ذهاب وعودة سريع (CCS 2026 — WT2، نافذة 5 ثوانٍ): نفس المحفظة، اتجاهان متعاكسان، نفس كمية التوكن ونفس السعر تقريباً.
//  R3 أزواج متكررة (Chainalysis 2025): نفس المحفظة لها 3 أزواج شراء/بيع متطابقة أو أكثر خلال النافذة (فرق القيمة أقل من 1%).
//  R4 محفظة صفرية المخاطرة (Midsummer Meme's Dream 2025 بسماحية 2% + Bitquery 2026 نسبة ذهاب وعودة 0.95–1.00):
//      محفظة لها شراءان وبيعان على الأقل ومجموع شرائها ومجموع بيعها متساويان تقريباً (فرق ≤ 2%).
//
//  R5 المطور: صفقات محفظة منشئ العملة نفسها (شراء الإطلاق والتصريف) — طلب داخلي وليس طلباً عضوياً.
//  R6 حزمة الإطلاق: محافظ اشترت في نفس بلوك الإطلاق (Jito bundle مع معاملة الإنشاء) — محافظ مرتبطة بالمطور
//      (CCS 2026: إخفاء هوية المنشئ؛ Ding et al. 2025: Rat bots والقنص المخفي).
//  R7 ذهاب وعودة صفري: نفس المحفظة تشتري وتبيع نفس الكمية بنفس السعر تقريباً (±2%) في أي وقت داخل النافذة
//      (Zero-risk position — Midsummer 2025 بدون حد أدنى لعدد الصفقات، وهو نمط بوتات الفوليوم بمحافظ متجددة).
//  R8 بوت تداول متكرر: محفظة لها 8 صفقات أو أكثر خلال 5 دقائق في الجهتين ومجموعاها متقاربان (≥70%)
//      (Bitquery 2026: عدد الصفقات لكل محفظة ونسبة الذهاب والعودة ضمن مؤشر Wash المركب).
//  R9 غبار: صفقات أقل من 0.001 SOL لتضخيم عدد الصفقات (CCS 2026: المتلاعبون يضخمون العدد أكثر من الحجم).
//  R10 عنقود تمويل (Bitquery 2026 المرحلة الثانية، وDisperse عند Chainalysis 2025) — من أول تحويل SOL لكل محفظة:
//      - مرتبطة بالإطلاق: ممولها هو المطور أو ممول المطور أو إحدى محافظ حزمة الإطلاق أو ممولها (أو هي نفسها ممول لهم).
//      - عنقود: 3 محافظ أو أكثر بممول خاص واحد، أو محفظتان بممول واحد تشتري إحداهما وتبيع الأخرى بمجموعين متقاربين.
//  R12 محافظ مشتركة بين العملات (حلقة): نفس مجموعة المحافظ تتداول هذه العملة وعملات أخرى معاً (rings.js).
//  R11 هجوم ساندويتش (MEV): نفس المحفظة تدخل ثم تبدأ الخروج في نفس البلوك، وبينهما صفقة لمحفظة أخرى في نفس اتجاه
//      الدخول (الضحية)، ومجموع الخروج 90%–110% من كمية الدخول — استدلالات Qin, Zhou & Gervais (IEEE S&P 2022)،
//      مع السماح بخروج مجزأ يُغلق المركز خلال ~4 ثوانٍ.
//
// "غير مصنف كمشبوه" لا يعني أنه عضوي بالكامل (كما ينص المستند): قد توجد عمليات لم تُكتشف.

export const ORGANIC = {
  WINDOW_MS: 5 * 60 * 1000,
  FAST_MS: 5000,       // R2
  TOK_TOL: 0.02,       // تطابق كمية التوكن (2%)
  SOL_TOL_FAST: 0.02,  // R2: نفس السعر تقريباً (يشمل أثر الرسوم وحركة سعر بسيطة)
  SOL_TOL_PAIR: 0.01,  // R3: Chainalysis أقل من 1%
  PAIRS_MIN: 3,        // R3
  ZERO_TOL: 0.02,      // R4 / R7
  CHURN_MIN: 8,        // R8
  CHURN_RT: 0.7,       // R8
  DUST_SOL: 0.001,     // R9
  CLUSTER_MIN: 3,      // R10: أقل عدد محافظ من نفس الممول في نفس العملة
  PAIR_WASH_RT: 0.8,   // R10: محفظتان بممول واحد — نسبة الأصغر إلى الأكبر من مجموعي الشراء والبيع
  SANDWICH_SLOTS: 0,   // R11: نفس البلوك
  SANDWICH_TOK_TOL: 0.1, // R11: كمية الخروج ضمن 90%–110% من كمية الدخول
  SANDWICH_MS: 1500,   // R11: عند عدم معرفة البلوك
  SANDWICH_CLOSE_SLOTS: 10, // R11: إغلاق المركز (الخروج المجزأ) خلال 10 بلوكات (~4 ثوانٍ)
  SANDWICH_CLOSE_MS: 4000,
};

export const RULES = ['atomic', 'atomicMulti', 'dev', 'launchBundle', 'devFunded', 'fundCluster', 'sharedRing', 'sandwich', 'fastRoundTrip', 'repeatPairs', 'zeroRisk', 'roundTrip', 'botChurn', 'dust'];

const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-12);

/**
 * يصنّف صفقات عملة ويحسب الفوليوم الحقيقي لنافذة (from, to].
 * trades: [{ t, sol, tok, isBuy, user, sig }] مرتبة زمنياً، وتشمل ما قبل النافذة بقليل لمطابقة الأزواج على حدودها.
 * يرجع مجاميع بالـ SOL (التحويل للدولار عند العرض).
 */
export function organicWindow(trades, from, to, opt = ORGANIC, coin = {}) {
  const ctx = trades.filter((x) => x.t > from - opt.FAST_MS && x.t <= to);
  const inWin = (x) => x.t > from && x.t <= to;
  const flag = new Map(); // trade -> سبب
  const mark = (x, why) => { if (!flag.has(x)) flag.set(x, why); };
  const { dev = null, launchWallets = null, funderOf = null, ringWallets = null, createSig = null } = coin;

  // R1 / R1b: داخل نفس المعاملة
  const bySig = new Map();
  for (const x of ctx) { if (!x.sig) continue; const a = bySig.get(x.sig); a ? a.push(x) : bySig.set(x.sig, [x]); }
  for (const [sig, list] of bySig) {
    if (list.length < 2) continue;
    const users = new Map();
    for (const x of list) { const u = users.get(x.user) || { b: false, s: false }; x.isBuy ? (u.b = true) : (u.s = true); users.set(x.user, u); }
    for (const x of list) if (users.get(x.user).b && users.get(x.user).s) mark(x, 'atomic');
    if (users.size >= 2 && sig !== createSig) for (const x of list) mark(x, 'atomicMulti');
  }

  // R5 المطور، R6 حزمة الإطلاق
  for (const x of ctx) {
    if (dev && x.user === dev) mark(x, 'dev');
    else if (launchWallets && launchWallets.has(x.user)) mark(x, 'launchBundle');
  }
  // R10 عناقيد التمويل (لمن عُرف مصدر تمويله)
  if (funderOf) {
    // جهات الإطلاق: المطور ومموله ومحافظ الحزمة وممولوها
    const insiders = new Set();
    if (dev) { insiders.add(dev); const f = funderOf(dev); if (f) insiders.add(f); }
    if (launchWallets) for (const w of launchWallets) { insiders.add(w); const f = funderOf(w); if (f) insiders.add(f); }
    const groups = new Map();
    for (const u of new Set(ctx.map((x) => x.user))) {
      if (u === dev || (launchWallets && launchWallets.has(u))) continue;
      const f = funderOf(u);
      if (insiders.has(u) || (f && insiders.has(f))) { for (const x of ctx) if (x.user === u) mark(x, 'devFunded'); continue; }
      if (!f) continue;
      const g = groups.get(f); g ? g.push(u) : groups.set(f, [u]);
    }
    for (const us of groups.values()) {
      let hit = us.length >= opt.CLUSTER_MIN;
      if (!hit && us.length === 2) {
        // محفظتان بممول واحد: إحداهما تشتري والأخرى تبيع بمجموعين متقاربين (تداول متقاطع)
        let B = 0, S = 0;
        for (const x of ctx) if (us.includes(x.user) && inWin(x)) x.isBuy ? (B += x.sol) : (S += x.sol);
        hit = B > 0 && S > 0 && Math.min(B, S) / Math.max(B, S) >= opt.PAIR_WASH_RT;
      }
      if (hit) for (const x of ctx) if (us.includes(x.user)) mark(x, 'fundCluster');
    }
  }
  // R12 محافظ مشتركة مع عملات أخرى (حلقة)
  if (ringWallets && ringWallets.size) for (const x of ctx) if (ringWallets.has(x.user)) mark(x, 'sharedRing');

  // R11 ساندويتش: المهاجم يدخل قبل الضحية ويبدأ الخروج بعدها في نفس البلوك، ويغلق مركزه (90%–110% من الكمية) خلال ثوانٍ
  //     — دفعة واحدة كما في استدلالات Qin et al.، أو مجزأً على عدة صفقات بيع (نمط شائع على المنحنى).
  const sameBlock = (a, b) => (a.slot != null && b.slot != null ? Math.abs(b.slot - a.slot) <= opt.SANDWICH_SLOTS : Math.abs(b.t - a.t) <= opt.SANDWICH_MS);
  const closeBy = (a, b) => (a.slot != null && b.slot != null ? b.slot - a.slot <= opt.SANDWICH_CLOSE_SLOTS : b.t - a.t <= opt.SANDWICH_CLOSE_MS);
  for (let i = 0; i < ctx.length; i++) {
    const a = ctx[i];
    if (flag.has(a)) continue;
    let victim = false, first = -1;
    for (let j = i + 1; j < ctx.length && ctx[j].t - a.t <= opt.FAST_MS; j++) {
      const x = ctx[j];
      if (!sameBlock(a, x)) continue;
      if (x.user !== a.user) { if (x.isBuy === a.isBuy) victim = true; continue; }
      if (x.isBuy === a.isBuy) break; // دخول آخر لنفس المحفظة قبل أي خروج
      if (victim && !flag.has(x)) first = j;
      break;
    }
    if (first < 0) continue;
    const exits = []; let sum = 0;
    for (let k = first; k < ctx.length && closeBy(a, ctx[k]) && ctx[k].t - a.t <= opt.FAST_MS; k++) {
      const y = ctx[k];
      if (y.user !== a.user || flag.has(y)) continue;
      if (y.isBuy === a.isBuy) break;
      exits.push(y); sum += y.tok;
      if (sum >= a.tok * (1 - opt.SANDWICH_TOK_TOL)) break;
    }
    if (sum >= a.tok * (1 - opt.SANDWICH_TOK_TOL) && sum <= a.tok * (1 + opt.SANDWICH_TOK_TOL)) { mark(a, 'sandwich'); for (const y of exits) mark(y, 'sandwich'); }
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
    const B = w.filter((x) => x.isBuy).reduce((s, x) => s + x.sol, 0), S = w.filter((x) => !x.isBuy).reduce((s, x) => s + x.sol, 0);
    if (nb >= 2 && ns >= 2 && near(B, S, opt.ZERO_TOL)) for (const x of w) mark(x, 'zeroRisk');
    // R7: ذهاب وعودة واحد صفري (نفس كمية التوكن ونفس قيمة SOL تقريباً) في أي وقت داخل النافذة
    const free = w.filter((x) => !flag.has(x));
    for (let i = 0; i < free.length; i++) {
      const a = free[i];
      if (flag.has(a)) continue;
      for (let j = i + 1; j < free.length; j++) {
        const b = free[j];
        if (flag.has(b) || b.isBuy === a.isBuy) continue;
        if (near(a.tok, b.tok, opt.TOK_TOL) && near(a.sol, b.sol, opt.ZERO_TOL)) { mark(a, 'roundTrip'); mark(b, 'roundTrip'); break; }
      }
    }
    // R8: بوت متكرر في الجهتين
    if (w.length >= opt.CHURN_MIN && nb && ns && Math.min(B, S) / Math.max(B, S) >= opt.CHURN_RT) for (const x of w) mark(x, 'botChurn');
  }
  // R9: غبار
  for (const x of ctx) if (x.sol < opt.DUST_SOL) mark(x, 'dust');

  // المجاميع داخل النافذة فقط
  const out = { sol: 0, buySol: 0, sellSol: 0, orgSol: 0, orgBuySol: 0, orgSellSol: 0, trades: 0, flagged: 0,
    byRule: Object.fromEntries(RULES.map((k) => [k, 0])), byRuleN: Object.fromEntries(RULES.map((k) => [k, 0])), flaggedWallets: 0, wallets: 0, top5Share: null, orgTrades: 0, orgWallets: 0 };
  const flaggedUsers = new Set(), orgUsers = new Set(), vol = new Map();
  for (const x of ctx) {
    if (!inWin(x)) continue;
    out.trades++; out.sol += x.sol; x.isBuy ? (out.buySol += x.sol) : (out.sellSol += x.sol);
    vol.set(x.user, (vol.get(x.user) || 0) + x.sol);
    const why = flag.get(x);
    if (why) { out.flagged++; out.byRule[why] += x.sol; out.byRuleN[why]++; flaggedUsers.add(x.user); }
    else { out.orgSol += x.sol; out.orgTrades++; orgUsers.add(x.user); x.isBuy ? (out.orgBuySol += x.sol) : (out.orgSellSol += x.sol); }
  }
  out.wallets = vol.size; out.flaggedWallets = flaggedUsers.size; out.orgWallets = orgUsers.size;
  if (out.sol > 0) {
    const top = [...vol.values()].sort((a, b) => b - a).slice(0, 5).reduce((s, v) => s + v, 0);
    out.top5Share = top / out.sol; // تركّز الفوليوم في أكبر 5 محافظ (مؤشر من المستند)
  }
  return out;
}
