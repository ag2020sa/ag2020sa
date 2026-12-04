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
