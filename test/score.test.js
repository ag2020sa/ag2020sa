// السكور: كل مكون حسب الدراسات، وإعادة التوزيع عند غياب مكون، وكشف النسخ، والتكامل مع المتتبع.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrationScore, devBuyPoints, NameRegistry, nameKey, lockedFrac } from '../src/core/score.js';
import { Tracker } from '../src/core/tracker.js';
import { decodeLogs } from '../src/solana/decode.js';
import { PUMP } from '../src/solana/programs.js';

const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const full = { progress: 0.5, realSol: 42.5, trades: 224, devTrades: 0, devNetSol: 0, orgPct: 0.8, devInitSol: 1.5, nameCopy: false, devSoldFrac: 0, devRebuy10: false };

test('SOL المحبوس من نسبة التوكنات المباعة بمعادلة المنحنى', () => {
  assert.equal(lockedFrac(0), 0);
  assert.ok(near(lockedFrac(1), 1, 1e-3));
  // 20 SOL محبوسة = 54% من التوكنات تقريباً
  assert.ok(near(lockedFrac(0.54) * 85, 20, 0.3));
});

test('عملة متوسطة: النقاط تطابق المعادلات', () => {
  const s = migrationScore(full);
  assert.ok(near(s.parts.progress.pts, 30 * lockedFrac(0.5), 1e-9));
  // 42.5 SOL في 224 صفقة = 0.19 SOL لكل صفقة (وسيط المتخرجات) → كامل نقاط السرعة
  assert.ok(near(s.parts.velocity.pts, 20, 0.05));
  assert.ok(near(migrationScore({ ...full, trades: 2240 }).parts.velocity.pts, 20 * (Math.log10(42.5 / 2240) - Math.log10(0.01)) / (Math.log10(0.19) - Math.log10(0.01)), 1e-9));
  assert.ok(near(s.parts.organic.pts, 16));
  assert.ok(near(s.parts.devBuy.pts, 10 * 10.6 / 40.5, 1e-9));
  assert.equal(s.parts.name.pts, 10);
  assert.equal(s.parts.devBehavior.pts, 10);
  const sum = Object.values(s.parts).reduce((a, p) => a + p.pts, 0);
  assert.equal(s.score, Math.round(sum));
});

test('السرعة لا تُحتسب كاملة قبل 20 SOL، ولا تُحسب صفقات المطور', () => {
  // المطور اشترى 2 SOL في صفقة واحدة فقط: بدون المطور لا يوجد شيء
  assert.equal(migrationScore({ realSol: 2, trades: 1, devTrades: 1, devNetSol: 2 }).parts.velocity.pts, 0);
  const a = migrationScore({ realSol: 10, trades: 20 }).parts.velocity.pts; // 0.5 SOL/صفقة لكن 10 SOL فقط
  assert.ok(near(a, 20 * 1 * 0.5));
});

test('شراء المطور: النقاط بنسبة معدل الوصول إلى 20 SOL في كل فئة (Gafarov)', () => {
  assert.ok(near(devBuyPoints(0), 10 * 5.3 / 40.5));
  assert.ok(near(devBuyPoints(0.3), 10 * 2.1 / 40.5));
  assert.ok(near(devBuyPoints(0.7), 10 * 13.4 / 40.5));
  assert.ok(near(devBuyPoints(3), 10 * 17.8 / 40.5));
  assert.equal(devBuyPoints(6), 10);
  assert.equal(devBuyPoints(null), null);
});

test('النسخة تأخذ 0.86/9.20 من نقاط الاسم، والتصريف وإعادة الشراء السريعة تُخصم', () => {
  const s = migrationScore({ ...full, nameCopy: true, devSoldFrac: 0.5, devRebuy10: true });
  assert.ok(near(s.parts.name.pts, 10 * 0.86 / 9.2));
  assert.equal(s.parts.devBehavior.pts, 2);
  assert.equal(migrationScore({ ...full, devSoldFrac: 1.3 }).parts.devBehavior.pts, 0);
});

test('المكون غير المتاح يُستبعد ويُعاد التوزيع', () => {
  const s = migrationScore({ progress: 1, orgPct: 1 });
  assert.ok(s.score >= 99);
  assert.equal(Object.keys(s.parts).length, 2);
  assert.equal(migrationScore({}).score, null);
});

test('سجل الأسماء: الأول أصلي، ونفس الرمز بعده نسخة (مع $ وحالة الأحرف)، والأقدم إنشاءً هو الأصل، ويُحفظ', () => {
  const mem = new Map(); const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const n = new NameRegistry({ store });
  const k1 = n.add('A', 'GTAVI', 1000), k2 = n.add('B', '$gtavi', 2000);
  assert.equal(k1, k2); assert.equal(nameKey(' $GtAvI '), 'gtavi');
  assert.equal(n.isCopy('A', k1), false); assert.equal(n.isCopy('B', k2), true); assert.equal(n.count(k1), 2);
  n.add('C', 'GTAVI', 500); // ظهرت متأخرة لكنها أُنشئت قبلهما
  assert.equal(n.isCopy('C', k1), false); assert.equal(n.isCopy('A', k1), true);
  n.save();
  const n2 = new NameRegistry({ store });
  assert.equal(n2.isCopy('D', n2.add('D', 'gtavi', 9000)), true);
  assert.equal(n.isCopy('X', nameKey('')), null);
});

test('المتتبع: السكور لعملة رُصدت منذ إطلاقها، وعدادات المطور (إعادة شراء خلال 10ث ثم بيع)', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/onchain.json', import.meta.url)));
  const logs = [`Program ${PUMP} invoke [1]`, 'Program log: Instruction: Create', `Program data: ${fx.kneepads.create}`, `Program data: ${fx.kneepads.trade}`, `Program ${PUMP} success`];
  const ev = decodeLogs(logs);
  const ce = ev.find((x) => x.type === 'CreateEvent'), te = ev.find((x) => x.type === 'TradeEvent');
  let now = 1_000_000;
  const tr = new Tracker({ now: () => now });
  tr.solUsd = 100; tr.tradesOn = true;
  const coin = tr.addCreate({ mint: ce.mint, name: ce.name, symbol: 'KNEE', dev: te.user, curve: ce.curve, sig: 'S0', t: now, supply: ce.supply, devTrade: te, initSol: te.sol, slot: 400 }, 'live');
  assert.equal(tr.metrics(coin).score, null); // قبل اكتمال السجل
  assert.equal(tr.metrics(coin).scoreWhy, 'pending');
  tr.setTradeCoverage(coin.mint, coin.createdAt - 1);
  now += 4000;
  tr.addTrade(coin.mint, { ...te, order: 0 }, 'S1', 401, now); // المطور يشتري مرة أخرى بعد 4 ثوانٍ
  now += 30_000;
  tr.addTrade(coin.mint, { ...te, isBuy: false, tok: te.tok, sol: te.sol * 0.9, order: 0 }, 'S2', 470, now); // يبيع نصف ما اشتراه
  const m = tr.metrics(coin);
  assert.ok(m.score && m.score.score >= 0 && m.score.score <= 100);
  assert.equal(coin.dv.n, 3); assert.equal(coin.dv.rebuy10, true);
  assert.ok(near(m.score.parts.devBehavior.val, 0.5));
  assert.equal(m.score.parts.name.val, false);
  assert.ok(near(m.score.parts.devBuy.val, te.sol));
});

test('بعد تصريف المطور: السرعة تُحسب من SOL الموجود الآن فقط ولا تتضخم بما سحبه', () => {
  // المطور اشترى 1 وباع 21 (devNet = -20)، والمنحنى فيه 0.3 SOL الآن
  assert.equal(migrationScore({ realSol: 0.3, trades: 60, devTrades: 2, devNetSol: -20 }).parts.velocity.pts < 0.5, true);
});
