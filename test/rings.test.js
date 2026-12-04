// المحافظ المشتركة بين العملات: مزرعة عملات متشابهة بنفس المحافظ تُكشف، والمحافظ العابرة لا تربط العملات.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findRings } from '../src/core/rings.js';
import { organicWindow } from '../src/core/organic.js';

const coin = (mint, dev, users, t0 = 1000) => ({ mint, dev, trades: users.map((u, i) => ({ t: t0 + i * 10, user: u, sol: 0.5, tok: 10, isBuy: i % 2 === 0, sig: mint + i })) });
const farm = Array.from({ length: 24 }, (_, i) => 'F' + i);

test('مزرعة: 3 عملات بمطورين مختلفين ونفس 24 محفظة → حلقة في كل عملة', () => {
  const coins = [coin('A', 'dA', [...farm, 'a1', 'a2']), coin('B', 'dB', [...farm, 'b1']), coin('C', 'dC', [...farm.slice(0, 20), 'c1', 'c2', 'c3'])];
  const r = findRings(coins, 0);
  assert.equal(r.get('A').wallets.size, 24);
  assert.equal(r.get('A').sisters.size, 2);
  assert.ok(!r.get('A').wallets.has('a1'));
  assert.equal(r.get('C').wallets.size, 20);
});

test('عملتان نشطتان تشتركان في محافظ قليلة (بوتات عامة) لا تُربطان', () => {
  const A = coin('A', 'dA', [...Array.from({ length: 60 }, (_, i) => 'x' + i), 'g1', 'g2', 'g3', 'g4', 'g5']);
  const B = coin('B', 'dB', [...Array.from({ length: 40 }, (_, i) => 'y' + i), 'g1', 'g2', 'g3', 'g4', 'g5']);
  assert.equal(findRings([A, B], 0).size, 0);
  // 8 مشتركة لكنها أقل من نصف العملة الأصغر
  const C = coin('C', 'dC', [...Array.from({ length: 30 }, (_, i) => 'z' + i), ...farm.slice(0, 8)]);
  const D = coin('D', 'dD', [...Array.from({ length: 30 }, (_, i) => 'w' + i), ...farm.slice(0, 8)]);
  assert.equal(findRings([C, D], 0).size, 0);
});

test('صفقات محافظ الحلقة تُستبعد من الفوليوم الحقيقي، والباقي يبقى', () => {
  const T = 1_000_000;
  const trades = [
    { t: T + 1000, user: 'F0', isBuy: true, sol: 2, tok: 50, sig: 's1' },
    { t: T + 2000, user: 'F1', isBuy: false, sol: 1, tok: 20, sig: 's2' },
    { t: T + 3000, user: 'O', isBuy: true, sol: 0.7, tok: 15, sig: 's3' },
  ];
  const r = organicWindow(trades, T, T + 300_000, undefined, { ringWallets: new Set(['F0', 'F1']) });
  assert.ok(Math.abs(r.byRule.sharedRing - 3) < 1e-9);
  assert.ok(Math.abs(r.orgSol - 0.7) < 1e-9);
});
