// حدود الطلبات المشتركة لكل مزود مجاني: كل وحدات الصفحة تمر من نفس العداد لنفس المزود،
// فلا يتجاوز مجموعها حد المزود، وعند الرفض (429) يتوقف الجميع مؤقتاً بتهدئة تتضاعف ثم تعود تدريجياً.
// ملاحظة: GeckoTerminal يرسل رفض 429 بدون ترويسة CORS، فيظهر في المتصفح كخطأ شبكة؛ لذلك يُعامل خطأ الشبكة كرفض.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Limiter {
  /**
   * perSec: معدل الطلبات المسموح، burst: أقصى رصيد متراكم،
   * reserve: رصيد يُترك للطلبات المهمة (الطلبات منخفضة الأولوية لا تأخذه).
   * shared: { store, key } — حالة مشتركة بين كل نوافذ الصفحة في نفس المتصفح (وبعد إعادة التحميل):
   *   موعد الطلب التالي المسموح، ونهاية التهدئة، ومقدارها. فلا تتجاوز نافذتان معاً حد المزود.
   */
  constructor({ name, perSec, burst = 1, reserve = 0, baseBackoffMs = 2000, maxBackoffMs = 60_000, shared = null, now = () => Date.now() }) {
    Object.assign(this, { name, perSec, burst, reserve, baseBackoffMs, maxBackoffMs, shared, now });
    this.tokens = burst; this.at = now(); this.coolUntil = 0; this.backoff = 0;
    this.stats = { sent: 0, limited: 0, waitedMs: 0 };
  }

  /** الحالة المشتركة؛ القيم البعيدة جداً في المستقبل (ساعة جهاز تغيّرت أو بيانات تالفة) تُهمل. */
  sh(t = this.now()) {
    if (!this.shared) return null;
    let o = null;
    try { o = JSON.parse(this.shared.store.getItem(this.shared.key) || 'null'); } catch { o = null; }
    if (!o || typeof o !== 'object') o = {};
    const far = t + this.maxBackoffMs + 1000 / this.perSec + 60_000;
    const v = (x) => (Number.isFinite(x) && x <= far ? x : 0);
    return { next: v(o.next), cool: v(o.cool), backoff: Number.isFinite(o.backoff) ? Math.min(this.maxBackoffMs, Math.max(0, o.backoff)) : 0 };
  }

  put(o) { if (!this.shared) return; try { this.shared.store.setItem(this.shared.key, JSON.stringify(o)); } catch { /* تخزين غير متاح */ } }

  /** أقرب وقت يُسمح فيه بالإرسال: تهدئة هذه النافذة، وتهدئة/دور النوافذ الأخرى. */
  gate(t = this.now(), sh = this.sh(t)) { return Math.max(this.coolUntil, sh ? Math.max(sh.next, sh.cool) : 0); }

  refill(t) { this.tokens = Math.min(this.burst, this.tokens + ((t - this.at) / 1000) * this.perSec); this.at = t; }

  /** هل يمكن الإرسال الآن بدون انتظار؟ (للحلقات التي تفضّل تخطي الدور بدل الانتظار) */
  ready({ low = false } = {}) {
    const t = this.now();
    this.refill(t);
    return t >= this.gate(t) && this.tokens >= 1 + (low ? this.reserve : 0);
  }

  cooling() { const t = this.now(); const sh = this.sh(t); return t < Math.max(this.coolUntil, sh ? sh.cool : 0); }

  async take({ low = false } = {}) {
    const start = this.now();
    for (;;) {
      const t = this.now();
      this.refill(t);
      const need = 1 + (low ? this.reserve : 0);
      const sh = this.sh(t);
      const gate = this.gate(t, sh);
      if (t >= gate && this.tokens >= need) {
        this.tokens -= 1; this.stats.sent++; this.stats.waitedMs += t - start;
        if (sh) this.put({ ...sh, next: t + 1000 / this.perSec });
        return;
      }
      const wait = Math.max(gate - t, ((need - this.tokens) / this.perSec) * 1000, 25);
      await sleep(Math.min(wait, 5000));
    }
  }

  ok() {
    const sh = this.sh();
    const halve = (b) => { b = Math.floor(b / 2); return b < this.baseBackoffMs ? 0 : b; };
    if (this.backoff) this.backoff = halve(this.backoff);
    if (sh && sh.backoff) this.put({ ...sh, backoff: halve(sh.backoff) });
  }

  limited() {
    const t = this.now();
    const sh = this.sh(t);
    const prev = Math.max(this.backoff, sh ? sh.backoff : 0);
    this.backoff = Math.min(this.maxBackoffMs, prev ? prev * 2 : this.baseBackoffMs);
    this.coolUntil = Math.max(this.coolUntil, t + this.backoff);
    if (sh) this.put({ ...sh, cool: Math.max(sh.cool, this.coolUntil), backoff: this.backoff });
    this.stats.limited++;
  }

  info() {
    const t = this.now(); const sh = this.sh(t);
    return { sent: this.stats.sent, limited: this.stats.limited, coolingMs: Math.max(0, Math.max(this.coolUntil, sh ? sh.cool : 0) - t), backoffMs: Math.max(this.backoff, sh ? sh.backoff : 0), shared: !!sh };
  }
}

// تخزين المتصفح (إن وُجد) لمشاركة حد GeckoTerminal بين النوافذ وبعد إعادة التحميل
const browserStore = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();

// الحدود المعروفة للمزودات المجانية (مشتركة لكل الصفحة)
export const LIMITS = {
  // العقدة العامة: صفقات ما فات، والمنحنيات، والإطلاقات الاحتياطية، وفحص التمويل (الأخير منخفض الأولوية)
  publicnode: new Limiter({ name: 'publicnode', perSec: 4, burst: 6, reserve: 2, baseBackoffMs: 3000 }),
  // GeckoTerminal بدون مفتاح: نحو 10 طلبات في الدقيقة لكل عنوان IP (وثائق CoinGecko)، وكل طلب مرفوض يُحسب أيضاً.
  // نستخدم 6 في الدقيقة كحد أقصى، مشتركة بين كل نوافذ الصفحة في نفس المتصفح (وتبقى التهدئة بعد إعادة التحميل).
  gecko: new Limiter({ name: 'geckoterminal', perSec: 1 / 10, burst: 1, baseBackoffMs: 30_000, maxBackoffMs: 300_000,
    shared: browserStore ? { store: browserStore, key: 'mi.limit.gecko.v1' } : null }),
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
