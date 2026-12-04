// الفوليوم الحقيقي: كل قاعدة كشف على صفقات مصطنعة، والتداول العضوي لا يُستبعد.
import test from 'node:test';
import assert from 'node:assert/strict';
import { organicWindow } from '../src/core/organic.js';

const T = 1_000_000;
const tr = (t, user, isBuy, sol, tok, sig) => ({ t: T + t, user, isBuy, sol, tok, sig: sig || `s${t}${user}${isBuy}` });
const win = (list) => organicWindow(list.sort((a, b) => a.t - b.t), T, T + 300_000);
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('التداول العضوي: مشترون وبائعون مختلفون لا يُستبعد منهم شيء', () => {
  const r = win([tr(1000, 'A', true, 1, 100), tr(2000, 'B', true, 0.5, 48), tr(9000, 'C', false, 0.3, 30), tr(60000, 'A', false, 1.6, 100)]);
  assert.equal(r.flagged, 0);
  assert.ok(close(r.orgSol, r.sol));
  assert.ok(close(r.sol, 3.4));
});

test('R1 ذري: نفس المحفظة تشتري وتبيع في نفس المعاملة', () => {
  const r = win([tr(1000, 'W', true, 0.2, 10, 'X'), tr(1000, 'W', false, 0.2, 10, 'X'), tr(5000, 'B', true, 1, 50)]);
  assert.equal(r.flagged, 2);
  assert.ok(close(r.byRule.atomic, 0.4));
  assert.ok(close(r.orgSol, 1));
});

test('R1b ذري متعدد المحافظ: شراء من محفظة وبيع من أخرى بنفس الكمية في نفس المعاملة', () => {
  const r = win([tr(1000, 'W1', true, 0.3, 15, 'Y'), tr(1000, 'W2', false, 0.299, 15, 'Y'), tr(2000, 'B', true, 1, 50)]);
  assert.ok(close(r.byRule.atomicMulti, 0.599));
  assert.ok(close(r.orgSol, 1));
});

test('R2 ذهاب وعودة خلال 5 ثوانٍ بنفس الكمية والسعر (يشمل بوت الساندويتش)', () => {
  const r = win([tr(1000, 'M', true, 2, 100), tr(1500, 'V', true, 1, 49), tr(2400, 'M', false, 2.01, 100)]);
  assert.ok(close(r.byRule.fastRoundTrip, 4.01));
  assert.ok(close(r.orgSol, 1));
});

test('R2 لا يستبعد قنّاصاً باع بربح واضح (سعر مختلف)', () => {
  const r = win([tr(1000, 'S', true, 1, 100), tr(3000, 'S', false, 1.4, 100)]);
  assert.equal(r.flagged, 0);
});

test('R3 أزواج متكررة (3 أزواج متطابقة خلال النافذة، فرق أقل من 1%)', () => {
  const list = [];
  for (let k = 0; k < 3; k++) { list.push(tr(20000 * k + 1000, 'P', true, 0.5, 20)); list.push(tr(20000 * k + 11000, 'P', false, 0.499, 20)); }
  list.push(tr(30000, 'Q', true, 0.7, 25));
  const r = win(list);
  assert.ok(close(r.byRule.repeatPairs, 3 * (0.5 + 0.499)));
  assert.ok(close(r.orgSol, 0.7));
  // زوجان فقط: لا يكفي (شرط Chainalysis ثلاثة أزواج)
  const r2 = win(list.filter((x) => x.t < T + 40000 || x.user !== 'P').slice(0, 4).concat([tr(30000, 'Q', true, 0.7, 25)]));
  assert.equal(r2.byRule.repeatPairs, 0);
});

test('R4 محفظة صفرية المخاطرة: شراءان وبيعان ومجموعهما متساوٍ تقريباً بكميات مختلفة', () => {
  const r = win([tr(1000, 'Z', true, 0.4, 20), tr(50000, 'Z', true, 0.6, 28), tr(90000, 'Z', false, 0.7, 30), tr(150000, 'Z', false, 0.295, 18), tr(2000, 'R', true, 1, 50)]);
  assert.ok(close(r.byRule.zeroRisk, 1.995));
  assert.ok(close(r.orgSol, 1));
  assert.equal(r.flaggedWallets, 1);
});

test('الصفقات قبل النافذة تُستخدم للمطابقة فقط ولا تُحسب في الفوليوم', () => {
  const r = organicWindow([tr(-2000, 'M', true, 1, 50), tr(1000, 'M', false, 1, 50)].sort((a, b) => a.t - b.t), T, T + 300_000);
  assert.equal(r.trades, 1);
  assert.ok(close(r.sol, 1));
  assert.ok(close(r.byRule.fastRoundTrip, 1));
  assert.equal(r.orgSol, 0);
});

test('الشراء والبيع العضوي يُحسبان كلٌّ على حدة (صافي الشراء المعدّل في المستند)', () => {
  const r = win([tr(1000, 'W', true, 0.2, 10, 'X'), tr(1000, 'W', false, 0.2, 10, 'X'), tr(5000, 'B', true, 1, 50), tr(8000, 'C', false, 0.4, 19)]);
  assert.ok(close(r.orgBuySol, 1));
  assert.ok(close(r.orgSellSol, 0.4));
  assert.ok(close(r.top5Share, 1));
});
