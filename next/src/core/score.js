// السكور (0–100): تقدير لفرصة هجرة العملة من منحنى pump.fun، مبني على عوامل الدراسات المنشورة.
// ليس احتمالاً معايراً: معدل الهجرة نفسه يتغير بقوة بين الفترات (0.26% في يونيو 2026، و2.5%–6.7% بعد BOOST).
//
// المكونات (من 100):
//  1. SOL المحبوس في المنحنى — 30: احتمال الهجرة يرتفع باطراد مع SOL المحبوس (Marino et al. 2026)؛ النقاط خطية من 0 إلى 85 SOL،
//     ويُحسب من نسبة التوكنات المباعة بمعادلة المنحنى (vSol × vTok ثابت).
//  2. سرعة السيولة — 20: الوصول لمستوى SOL بصفقات أقل أقوى مؤشر على الهجرة (Marino et al. 2026). المقياس = SOL في المنحنى
//     لكل صفقة (بدون مساهمة المطور)؛ كامل النقاط عند 0.19 SOL لكل صفقة = وسيط المتخرجات (85 SOL في ~457 صفقة)، وصفر عند 0.01.
//     تُحتسب كاملة بعد 20 SOL.
//  3. الفوليوم الحقيقي — 20: العملات التي تسيطر عليها البوتات احتمال هجرتها أقل (Marino et al. 2026)، والهجرة المصطنعة
//     بالمطلعين والحزم أخطر (MemeTrans 2026). المقياس = نسبة الفوليوم الحقيقي في آخر 5 دقائق.
//  4. شراء المطور عند الإطلاق — 10: أقوى مؤشر منفرد للوصول إلى 20 SOL (Gafarov 2026)؛ النقاط بنسبة معدلات الوصول المنشورة
//     لكل فئة: بلا شراء 5.3%، أقل من 0.5: 2.1%، 0.5–1: 13.4%، 1–2: 10.6%، 2–4: 17.8%، أكثر من 4: 40.5%.
//  5. أصالة الاسم — 10: الأصلية هاجرت 9.20% مقابل 0.86% للنسخ (Meme Coin Factories, CCS 2026).
//  6. سلوك المطور — 10: التصريف يقطع المسار (Marino et al. 2026)، وعودة المطور للشراء خلال 10 ثوانٍ إشارة سلبية (Gafarov 2026).
// المكون غير المتاح يُستبعد ويُعاد التوزيع على الباقي.

import { CURVE } from './doc.js';

export const SCORE = {
  MAX: { progress: 30, velocity: 20, organic: 20, devBuy: 10, name: 10, devBehavior: 10 },
  VEL_LOW: 0.01,   // SOL لكل صفقة: صفر نقاط
  VEL_HIGH: 0.19,  // SOL لكل صفقة: كامل النقاط (وسيط العملات المهاجرة عند Marino et al.)
  VEL_FULL_SOL: 20, // السرعة تُحتسب كاملة بعد هذا القدر من SOL (معلم 20 SOL عند Gafarov)
  DEV_BUY: [[0.5, 2.1], [1, 13.4], [2, 10.6], [4, 17.8], [Infinity, 40.5]], // [حد أعلى للفئة، معدل الوصول إلى 20 SOL %]
  DEV_NONE: 5.3,
  DEV_TOP: 40.5,
  ORIGINAL: 9.20, COPY: 0.86,
  REBUY_PENALTY: 3,
};

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** نسبة SOL المحبوس من حد الهجرة (85 SOL) بدلالة نسبة التوكنات المباعة من المنحنى (0–1). */
export function lockedFrac(p) {
  const vTok = CURVE.V_TOK0 - CURVE.REAL_TOK0 * clamp(p, 0, 1);
  const end = CURVE.K / (CURVE.V_TOK0 - CURVE.REAL_TOK0) - CURVE.V_SOL0;
  return clamp((CURVE.K / vTok - CURVE.V_SOL0) / end, 0, 1);
}

/** نقاط شراء المطور الأولي بنسبة معدل الوصول إلى 20 SOL في فئته. */
export function devBuyPoints(solIn, opt = SCORE) {
  if (solIn == null) return null;
  const rate = solIn <= 0 ? opt.DEV_NONE : opt.DEV_BUY.find(([hi]) => solIn < hi)[1];
  return opt.MAX.devBuy * rate / opt.DEV_TOP;
}

/**
 * f: { progress (0–1), realSol, trades, devTrades, devNetSol, orgPct (0–1), devInitSol, nameCopy (bool), devSoldFrac, devRebuy10 }
 * القيمة null تعني غير متاح.
 * يرجع { score, parts: { id: { pts, max, val } } }
 */
export function migrationScore(f, opt = SCORE) {
  const M = opt.MAX, parts = {};
  if (f.progress != null) { const lf = lockedFrac(f.progress); parts.progress = { pts: M.progress * lf, max: M.progress, val: lf }; }
  if (f.realSol != null && f.trades != null) {
    // SOL الموجود الآن في المنحنى بدون ما وضعه المطور؛ وإن صرّف المطور لا يُضاف ما سحبه (الانهيار يخفض السرعة)
    const sol = Math.max(0, f.realSol - Math.max(0, f.devNetSol || 0));
    const n = Math.max(1, f.trades - (f.devTrades || 0));
    const spt = sol / n;
    const norm = spt > 0 ? clamp((Math.log10(spt) - Math.log10(opt.VEL_LOW)) / (Math.log10(opt.VEL_HIGH) - Math.log10(opt.VEL_LOW)), 0, 1) : 0;
    const gate = clamp(sol / opt.VEL_FULL_SOL, 0, 1);
    parts.velocity = { pts: M.velocity * norm * gate, max: M.velocity, val: spt };
  }
  if (f.orgPct != null) parts.organic = { pts: M.organic * clamp(f.orgPct, 0, 1), max: M.organic, val: f.orgPct };
  const db = devBuyPoints(f.devInitSol, opt);
  if (db != null) parts.devBuy = { pts: db, max: M.devBuy, val: f.devInitSol };
  if (f.nameCopy != null) parts.name = { pts: f.nameCopy ? M.name * opt.COPY / opt.ORIGINAL : M.name, max: M.name, val: f.nameCopy, uses: f.nameUses ?? null };
  if (f.devSoldFrac != null) {
    const p = M.devBehavior * (1 - clamp(f.devSoldFrac, 0, 1)) - (f.devRebuy10 ? opt.REBUY_PENALTY : 0);
    parts.devBehavior = { pts: Math.max(0, p), max: M.devBehavior, val: f.devSoldFrac, rebuy: !!f.devRebuy10 };
  }
  let got = 0, max = 0;
  for (const p of Object.values(parts)) { got += p.pts; max += p.max; }
  return { score: max > 0 ? Math.round(100 * got / max) : null, parts, coverage: max / 100 };
}

/** مفتاح الاسم للمقارنة: الرمز (Ticker) بعد التوحيد. */
export function nameKey(symbol) {
  const s = String(symbol || '').normalize('NFKC').trim().toLowerCase().replace(/^\$+/, '').replace(/\s+/g, ' ');
  return s || null;
}

/** سجل الأسماء: أول عملة ظهر بها كل رمز (يُحفظ في المتصفح ليكشف النسخ بين الجلسات). */
export class NameRegistry {
  constructor({ store = null, key = 'mi.names.v1', cap = 40000 } = {}) {
    Object.assign(this, { store, key, cap });
    this.m = new Map(); // key -> { f: أول mint، t: وقت إنشائه، n: عدد العملات بهذا الرمز }
    try { const j = JSON.parse(store?.getItem(key) || 'null'); if (Array.isArray(j)) for (const [k, v] of j) this.m.set(k, v); } catch {}
    this.dirty = false;
  }

  /** تسجيل عملة؛ يرجع المفتاح أو null. */
  add(mint, symbol, createdAt) {
    const k = nameKey(symbol);
    if (!k) return null;
    const e = this.m.get(k);
    if (!e) this.m.set(k, { f: mint, t: createdAt, n: 1 });
    else if (e.f !== mint) { e.n++; if (createdAt < e.t) { e.f = mint; e.t = createdAt; } }
    this.dirty = true;
    if (this.m.size > this.cap) {
      const old = [...this.m.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, this.m.size - Math.floor(this.cap * 0.8));
      for (const [kk] of old) this.m.delete(kk);
    }
    return k;
  }

  /** هل العملة نسخة من رمز سبقها؟ (null إن لم يُعرف رمزها) */
  isCopy(mint, k) { const e = k && this.m.get(k); return e ? e.f !== mint : null; }
  count(k) { return (k && this.m.get(k)?.n) || 0; }

  save() {
    if (!this.dirty || !this.store) return;
    try { this.store.setItem(this.key, JSON.stringify([...this.m.entries()])); this.dirty = false; } catch {}
  }
}
