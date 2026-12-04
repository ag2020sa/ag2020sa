// الحد المشترك للطلبات: معدل ثابت، وتهدئة تتضاعف عند الرفض ثم تعود، والأولوية المنخفضة تترك هامشاً.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Limiter } from '../src/util/limiter.js';

test('المعدل: رصيد البداية ثم طلب لكل 1/perSec', () => {
  let t = 0;
  const L = new Limiter({ name: 'x', perSec: 2, burst: 2, now: () => t });
  assert.equal(L.ready(), true); L.tokens -= 1;
  assert.equal(L.ready(), true); L.tokens -= 1;
  assert.equal(L.ready(), false);
  t += 500; assert.equal(L.ready(), true);
});

test('الرفض: تهدئة تتضاعف حتى الحد الأعلى، والنجاح يخففها تدريجياً', () => {
  let t = 0;
  const L = new Limiter({ name: 'x', perSec: 10, burst: 5, baseBackoffMs: 1000, maxBackoffMs: 4000, now: () => t });
  L.limited(); assert.equal(L.backoff, 1000); assert.equal(L.cooling(), true);
  L.limited(); assert.equal(L.backoff, 2000);
  L.limited(); L.limited(); assert.equal(L.backoff, 4000);
  t += 4001; assert.equal(L.cooling(), false);
  L.ok(); assert.equal(L.backoff, 2000); L.ok(); assert.equal(L.backoff, 1000); L.ok(); assert.equal(L.backoff, 0);
});

test('الأولوية المنخفضة لا تأخذ الرصيد المحجوز للطلبات المهمة', () => {
  const L = new Limiter({ name: 'x', perSec: 1, burst: 3, reserve: 2, now: () => 0 });
  L.tokens = 2;
  assert.equal(L.ready({ low: true }), false);
  assert.equal(L.ready(), true);
  L.tokens = 3;
  assert.equal(L.ready({ low: true }), true);
});

// مخزن وهمي يحاكي localStorage المشترك بين نوافذ المتصفح
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

test('المشاركة: نافذتان في نفس المتصفح تتقاسمان حداً واحداً (طلب كل 10 ثوانٍ للاثنتين معاً)', async () => {
  let t = 1_000_000;
  const store = memStore();
  const mk = () => new Limiter({ name: 'g', perSec: 1 / 10, burst: 1, baseBackoffMs: 30_000, maxBackoffMs: 300_000, shared: { store, key: 'k' }, now: () => t });
  const A = mk(), B = mk();
  assert.equal(A.ready(), true); assert.equal(B.ready(), true);
  await A.take();
  assert.equal(B.ready(), false, 'B ينتظر دوره لأن A أرسل للتو');
  t += 9_999; assert.equal(B.ready(), false);
  t += 1; assert.equal(B.ready(), true);
});

test('المشاركة: رفض في نافذة يهدّئ الأخرى، ويبقى بعد إعادة التحميل، والتهدئة تتضاعف من المستوى المشترك', () => {
  let t = 5_000_000;
  const store = memStore();
  const mk = () => new Limiter({ name: 'g', perSec: 1 / 10, burst: 1, baseBackoffMs: 30_000, maxBackoffMs: 300_000, shared: { store, key: 'k' }, now: () => t });
  const A = mk(), B = mk();
  A.limited();
  assert.equal(B.cooling(), true); assert.equal(B.ready(), false);
  const C = mk(); // إعادة تحميل الصفحة = نسخة جديدة بنفس المخزن
  assert.equal(C.ready(), false);
  B.limited(); assert.equal(B.backoff, 60_000, 'تضاعف من 30 ثانية المشتركة');
  t += 60_001;
  assert.equal(C.ready(), true);
  C.ok(); assert.equal(C.info().backoffMs, 30_000, 'النجاح يخفف التهدئة المشتركة');
});

test('المشاركة: القيم التالفة أو البعيدة جداً في المستقبل تُهمل ولا تجمّد الصفحة', () => {
  let t = 10_000;
  const store = memStore();
  const L = new Limiter({ name: 'g', perSec: 1 / 10, burst: 1, maxBackoffMs: 300_000, shared: { store, key: 'k' }, now: () => t });
  store.setItem('k', '{bad json');
  assert.equal(L.ready(), true);
  store.setItem('k', JSON.stringify({ next: t + 86_400_000, cool: t + 86_400_000, backoff: 1e12 }));
  assert.equal(L.ready(), true);
  assert.ok(L.sh().backoff <= 300_000);
});
