// حدود الطلبات المشتركة لكل مزود مجاني: كل وحدات الصفحة تمر من نفس العداد لنفس المزود،
// فلا يتجاوز مجموعها حد المزود، وعند الرفض (429) يتوقف الجميع مؤقتاً بتهدئة تتضاعف ثم تعود تدريجياً.
// ملاحظة: GeckoTerminal يرسل رفض 429 بدون ترويسة CORS، فيظهر في المتصفح كخطأ شبكة؛ لذلك يُعامل خطأ الشبكة كرفض.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Limiter {
  /**
   * perSec: معدل الطلبات المسموح، burst: أقصى رصيد متراكم،
   * reserve: رصيد يُترك للطلبات المهمة (الطلبات منخفضة الأولوية لا تأخذه).
   */
  constructor({ name, perSec, burst = 1, reserve = 0, baseBackoffMs = 2000, maxBackoffMs = 60_000, now = () => Date.now() }) {
    Object.assign(this, { name, perSec, burst, reserve, baseBackoffMs, maxBackoffMs, now });
    this.tokens = burst; this.at = now(); this.coolUntil = 0; this.backoff = 0;
    this.stats = { sent: 0, limited: 0, waitedMs: 0 };
  }

  refill(t) { this.tokens = Math.min(this.burst, this.tokens + ((t - this.at) / 1000) * this.perSec); this.at = t; }

  /** هل يمكن الإرسال الآن بدون انتظار؟ (للحلقات التي تفضّل تخطي الدور بدل الانتظار) */
  ready({ low = false } = {}) {
    const t = this.now();
    this.refill(t);
    return t >= this.coolUntil && this.tokens >= 1 + (low ? this.reserve : 0);
  }

  cooling() { return this.now() < this.coolUntil; }

  async take({ low = false } = {}) {
    const start = this.now();
    for (;;) {
      const t = this.now();
      this.refill(t);
      const need = 1 + (low ? this.reserve : 0);
      if (t >= this.coolUntil && this.tokens >= need) {
        this.tokens -= 1; this.stats.sent++; this.stats.waitedMs += t - start;
        return;
      }
      const wait = Math.max(this.coolUntil - t, ((need - this.tokens) / this.perSec) * 1000, 25);
      await sleep(Math.min(wait, 5000));
    }
  }

  ok() { if (this.backoff) this.backoff = Math.floor(this.backoff / 2); if (this.backoff < this.baseBackoffMs) this.backoff = 0; }

  limited() {
    this.backoff = Math.min(this.maxBackoffMs, this.backoff ? this.backoff * 2 : this.baseBackoffMs);
    this.coolUntil = Math.max(this.coolUntil, this.now() + this.backoff);
    this.stats.limited++;
  }

  info() { return { sent: this.stats.sent, limited: this.stats.limited, coolingMs: Math.max(0, this.coolUntil - this.now()), backoffMs: this.backoff }; }
}

// الحدود المعروفة للمزودات المجانية (مشتركة لكل الصفحة)
export const LIMITS = {
  // العقدة العامة: صفقات ما فات، والمنحنيات، والإطلاقات الاحتياطية، وفحص التمويل (الأخير منخفض الأولوية)
  publicnode: new Limiter({ name: 'publicnode', perSec: 4, burst: 6, reserve: 2, baseBackoffMs: 3000 }),
  // GeckoTerminal بدون مفتاح: نحو 10 طلبات في الدقيقة لكل عنوان IP (وثائق CoinGecko)، وكل طلب مرفوض يُحسب أيضاً.
  // نستخدم 6 في الدقيقة كحد أقصى ليبقى هامش لأي صفحة أخرى مفتوحة من نفس الشبكة.
  gecko: new Limiter({ name: 'geckoterminal', perSec: 1 / 10, burst: 1, baseBackoffMs: 30_000, maxBackoffMs: 300_000 }),
};

export function limiterFor(url) {
  const u = String(url);
  if (u.includes('solana-rpc.publicnode.com')) return LIMITS.publicnode;
  if (u.includes('api.geckoterminal.com')) return LIMITS.gecko;
  return null;
}

/** fetch يمر بحد المزود (إن وُجد): ينتظر دوره، ويسجل الرفض لتهدئة كل الوحدات. */
export async function guardedFetch(fetchImpl, url, opts, { low = false } = {}) {
  const lim = limiterFor(url);
  if (!lim) return fetchImpl(url, opts);
  await lim.take({ low });
  let r;
  try { r = await fetchImpl(url, opts); } catch (e) { lim.limited(); throw e; }
  if (r.status === 429) lim.limited(); else lim.ok();
  return r;
}
