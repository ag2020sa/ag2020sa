// صيغ مستند MEME INTELLIGENCE كما وردت حرفياً، بدون أي تحليل إضافي.

export const WIN_MS = 5 * 60 * 1000; // نافذة خمس دقائق موحدة لكل المؤشرات (المستند ص5)

// وثائق pump.fun [1]: الاحتياطيات الأولية لكل عملة على منحنى الربط.
export const CURVE = {
  V_SOL0: 30,
  V_TOK0: 1_073_000_000,
  REAL_TOK0: 793_100_000,
  SUPPLY: 1_000_000_000,
};
CURVE.K = CURVE.V_SOL0 * CURVE.V_TOK0;

export const safeDiv = (a, b) => (Number.isFinite(a) && b > 0 ? a / b : null);

/**
 * حالة المنحنى من السعر (SOL لكل توكن). المنحنى حاصل ضرب ثابت على الاحتياطيات الافتراضية:
 * السعر = vSol / vTok = vSol² / K ⇒ vSol = √(السعر × K)، والسيولة الحقيقية = vSol − 30.
 */
export function curveFromPrice(priceSol) {
  if (!(priceSol > 0)) return null;
  const vSol = Math.sqrt(priceSol * CURVE.K);
  const vTok = CURVE.K / vSol;
  return {
    vSol,
    vTok,
    realSol: Math.max(0, vSol - CURVE.V_SOL0),
    progress: Math.min(1, Math.max(0, (CURVE.V_TOK0 - vTok) / CURVE.REAL_TOK0)),
  };
}

/**
 * العلاقات الخمس وحاسبة المستند (ص2–3 وص6). المدخلات بالدولار.
 * prev5 = فوليوم الخمس دقائق السابقة؛ إذا كان صفراً لا نقسم عليه بل نعلّم النشاط كبداية جديدة.
 */
export function docRelations({ mc, liq, vol5, buy5, sell5, prev5 }) {
  const net = buy5 != null && sell5 != null ? buy5 - sell5 : null;
  return {
    volLiq: liq >= 1 ? safeDiv(vol5, liq) : null,                 // أ. Volume 5m / Liquidity (سيولة أقل من $1 = لا نسبة ذات معنى)
    liqMc: safeDiv(liq, mc),                                      // ب. Liquidity / Market Cap
    volMc: safeDiv(vol5, mc),                                     // ج. Volume 5m / Market Cap
    netBuy: net,                                                  // Net Buy
    netBuyRatio: net != null && buy5 + sell5 > 0 ? net / (buy5 + sell5) : null, // د. Net Buy Ratio
    acc: prev5 == null ? null : prev5 > 0 ? safeDiv(vol5, prev5) : vol5 > 0 ? 'new' : null, // هـ. التسارع
  };
}

/** الحاسبة الثابتة في المستند (ص6) — تُستخدم أيضاً للتحقق من صحة المعادلات. */
export function docCalculator({ mc, liq, buy5, sell5, prev5, susShare }) {
  const vol5 = buy5 + sell5;
  const adj = vol5 * (1 - susShare);
  return {
    vol5,
    adjVol: adj,
    volLiq: liq >= 1 ? safeDiv(vol5, liq) : null,
    adjVolLiq: safeDiv(adj, liq),
    liqMc: safeDiv(liq, mc),
    volMc: safeDiv(vol5, mc),
    netBuy: buy5 - sell5,
    netBuyRatio: vol5 > 0 ? (buy5 - sell5) / vol5 : null,
    acc: prev5 > 0 ? vol5 / prev5 : vol5 > 0 ? 'new' : null,
  };
}
