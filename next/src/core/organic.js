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
//  R5 المطور: صفقات محفظة منشئ العملة نفسها (شراء الإطلاق والتصريف) — طلب داخلي وليس طلباً عضوياً.
//  R6 حزمة الإطلاق: محافظ اشترت في نفس بلوك الإطلاق (Jito bundle مع معاملة الإنشاء) — محافظ مرتبطة بالمطور
//      (CCS 2026: إخفاء هوية المنشئ؛ Ding et al. 2025: Rat bots والقنص المخفي).
//  R7 ذهاب وعودة صفري: نفس المحفظة تشتري وتبيع نفس الكمية بنفس السعر تقريباً (±2%) في أي وقت داخل النافذة
//      (Zero-risk position — Midsummer 2025 بدون حد أدنى لعدد الصفقات، وهو نمط بوتات الفوليوم بمحافظ متجددة).
//  R8 بوت تداول متكرر: محفظة لها 8 صفقات أو أكثر خلال 5 دقائق في الجهتين ومجموعاها متقاربان (≥70%)
//      (Bitquery 2026: عدد الصفقات لكل محفظة ونسبة الذهاب والعودة ضمن مؤشر Wash المركب).
//  R9 غبار: صفقات أقل من 0.001 SOL لتضخيم عدد الصفقات (CCS 2026: المتلاعبون يضخمون العدد أكثر من الحجم).
//  R10 عنقود تمويل: محافظ يمولها نفس المصدر (أول تحويل SOL لها) أو مموَّلة من المطور، تتداول نفس العملة
//      (Bitquery 2026 المرحلة الثانية، وDisperse عند Chainalysis 2025). يحتاج جلب مصدر التمويل لكل محفظة.
//  R11 هجوم ساندويتش (MEV): نفس المحفظة تشتري ثم تبيع نفس كمية التوكن (أو العكس) خلال بلوك أو بلوكين، وبينهما
//      صفقة لمحفظة أخرى في نفس اتجاه الصفقة الأولى (الضحية) — تعريف Qin, Zhou & Gervais (IEEE S&P 2022).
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
  SANDWICH_SLOTS: 1,   // R11: فرق البلوكات بين صفقتي المهاجم
  SANDWICH_MS: 1500,   // R11: عند عدم معرفة البلوك
};

export const RULES = ['atomic', 'atomicMulti', 'dev', 'launchBundle', 'devFunded', 'fundCluster', 'sandwich', 'fastRoundTrip', 'repeatPairs', 'zeroRisk', 'roundTrip', 'botChurn', 'dust'];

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
  const { dev = null, launchWallets = null, funderOf = null } = coin;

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

  // R5 المطور، R6 حزمة الإطلاق
  for (const x of ctx) {
    if (dev && x.user === dev) mark(x, 'dev');
    else if (launchWallets && launchWallets.has(x.user)) mark(x, 'launchBundle');
  }
  // R10 عناقيد التمويل (لمن عُرف مصدر تمويله)
  if (funderOf) {
    const devFunder = dev ? funderOf(dev) : null;
    const groups = new Map();
    for (const u of new Set(ctx.map((x) => x.user))) {
      const f = funderOf(u);
      if (!f) continue;
      if (dev && (f === dev || (devFunder && f === devFunder))) { for (const x of ctx) if (x.user === u) mark(x, 'devFunded'); continue; }
      const g = groups.get(f); g ? g.push(u) : groups.set(f, [u]);
    }
    for (const us of groups.values()) if (us.length >= opt.CLUSTER_MIN) for (const x of ctx) if (us.includes(x.user)) mark(x, 'fundCluster');
  }

  // R11 ساندويتش: صفقتا المهاجم متعاكستان بنفس كمية التوكن خلال بلوك أو بلوكين، وبينهما ضحية في اتجاه الأولى
  const gapOk = (a, b) => (a.slot != null && b.slot != null ? Math.abs(b.slot - a.slot) <= opt.SANDWICH_SLOTS : Math.abs(b.t - a.t) <= opt.SANDWICH_MS);
  for (let i = 0; i < ctx.length; i++) {
    const a = ctx[i];
    if (flag.has(a)) continue;
    for (let j = i + 1; j < ctx.length && ctx[j].t - a.t <= opt.FAST_MS; j++) {
      const b = ctx[j];
      if (b.user !== a.user || flag.has(b)) continue;
      if (b.isBuy === a.isBuy) continue;
      // أول صفقة معاكسة لنفس المحفظة هي التي تُفحص
      if (gapOk(a, b) && near(a.tok, b.tok, opt.TOK_TOL)) {
        let victim = false;
        for (let k = i + 1; k < j && !victim; k++) victim = ctx[k].user !== a.user && ctx[k].isBuy === a.isBuy;
        if (victim) { mark(a, 'sandwich'); mark(b, 'sandwich'); }
      }
      break;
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
