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

test('R2 ذهاب وعودة خلال 5 ثوانٍ بنفس الكمية والسعر', () => {
  const r = win([tr(1000, 'M', true, 2, 100), tr(1500, 'V', false, 1, 49), tr(4400, 'M', false, 2.01, 100)]);
  assert.ok(close(r.byRule.fastRoundTrip, 4.01));
  assert.ok(close(r.orgSol, 1));
});

test('نمط الساندويتش (شراء، ضحية تشتري، بيع نفس الكمية) يُصنف ساندويتش وليس ذهاباً وعودة عادياً', () => {
  const r = win([tr(1000, 'M', true, 2, 100), tr(1500, 'V', true, 1, 49), tr(2400, 'M', false, 2.01, 100)]);
  assert.ok(close(r.byRule.sandwich, 4.01));
  assert.equal(r.byRule.fastRoundTrip, 0);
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

// ── القواعد الجديدة: المطور، الحزمة، العناقيد، الساندويتش، الذهاب والعودة، البوت، الغبار ──
const trs = (t, user, isBuy, sol, tok, slot, sig) => ({ ...tr(t, user, isBuy, sol, tok, sig), slot });
const winC = (list, coin) => organicWindow(list.sort((a, b) => a.t - b.t), T, T + 300_000, undefined, coin);

test('R5 المطور: كل صفقات محفظة المنشئ تُستبعد (شراء الإطلاق والتصريف)', () => {
  const r = winC([tr(1000, 'DEV', true, 15.75, 500), tr(40000, 'DEV', false, 39.7, 500), tr(5000, 'A', true, 1, 30)], { dev: 'DEV' });
  assert.ok(close(r.byRule.dev, 55.45));
  assert.ok(close(r.orgSol, 1));
});

test('R6 حزمة الإطلاق: محفظة اشترت في نفس بلوك الإنشاء تُستبعد صفقاتها كلها', () => {
  const r = winC([tr(1000, 'P', true, 34.45, 900), tr(90000, 'P', false, 30, 900), tr(2000, 'A', true, 2, 50)], { dev: 'DEV', launchWallets: new Set(['P']) });
  assert.ok(close(r.byRule.launchBundle, 64.45));
  assert.ok(close(r.orgSol, 2));
});

test('R10 عنقود تمويل: 3 محافظ بممول خاص واحد تُستبعد، ومحفظتان فقط لا تكفيان', () => {
  const funders = { W1: 'F', W2: 'F', W3: 'F', X1: 'G', X2: 'G', O: 'H' };
  const funderOf = (w) => funders[w] || null;
  const list = [tr(1000, 'W1', true, 1, 40), tr(2000, 'W2', true, 1.2, 45), tr(3000, 'W3', true, 0.8, 30), tr(4000, 'X1', true, 0.5, 20), tr(5000, 'X2', true, 0.5, 19), tr(6000, 'O', true, 2, 60)];
  const r = winC(list, { dev: 'DEV', funderOf });
  assert.ok(close(r.byRule.fundCluster, 3));
  assert.ok(close(r.orgSol, 3));
  assert.equal(r.flaggedWallets, 3);
});

test('R10 مموّلة من المطور: محفظة أول SOL لها من المطور أو من ممول المطور', () => {
  const funders = { DEV: 'F0', K1: 'DEV', K2: 'F0' };
  const r = winC([tr(1000, 'K1', true, 3, 90), tr(2000, 'K2', true, 2, 55), tr(3000, 'A', true, 1, 25)], { dev: 'DEV', funderOf: (w) => funders[w] || null });
  assert.ok(close(r.byRule.devFunded, 5));
  assert.ok(close(r.orgSol, 1));
});

test('R11 ساندويتش: شراء قبل الضحية وبيع نفس الكمية بعدها في نفس البلوك (حتى بربح أكبر من 2%)', () => {
  const r = winC([trs(1000, 'MEV', true, 2, 100, 500), trs(1100, 'VIC', true, 1, 45, 500), trs(1200, 'MEV', false, 2.1, 100, 500), trs(9000, 'B', true, 1, 44, 520)], {});
  assert.ok(close(r.byRule.sandwich, 4.1));
  assert.ok(close(r.orgSol, 2)); // الضحية والمشتري العادي يبقيان
});

test('R11 لا يُعد ساندويتش بدون ضحية بينهما أو بفارق بلوكات كبير', () => {
  const noVictim = winC([trs(1000, 'M', true, 2, 100, 500), trs(1200, 'M', false, 2.3, 100, 500)], {});
  assert.equal(noVictim.byRule.sandwich, 0);
  const far = winC([trs(1000, 'M', true, 2, 100, 500), trs(1500, 'V', true, 1, 45, 501), trs(4000, 'M', false, 2.3, 100, 508)], {});
  assert.equal(far.byRule.sandwich, 0);
});

test('R7 ذهاب وعودة صفري: محفظة باعت نفس الكمية بنفس السعر بعد دقيقتين', () => {
  const r = win([tr(1000, 'V', true, 0.5, 1000), tr(121000, 'V', false, 0.495, 1000), tr(3000, 'A', true, 1, 30)]);
  assert.ok(close(r.byRule.roundTrip, 0.995));
  assert.ok(close(r.orgSol, 1));
});

test('R8 بوت متكرر: 8 صفقات في الجهتين بمجموعين متقاربين، ومتداول عادي بصفقتين لا يُستبعد', () => {
  const list = [];
  for (let k = 0; k < 4; k++) { list.push(tr(30000 * k + 1000, 'BOT', true, 0.3 + k * 0.05, 10 + k)); list.push(tr(30000 * k + 16000, 'BOT', false, 0.25 + k * 0.04, 7 + k)); }
  list.push(tr(2000, 'H', true, 1, 30), tr(200000, 'H', false, 1.5, 30));
  const r = win(list);
  assert.equal(r.byRuleN.botChurn, 8);
  assert.ok(close(r.orgSol, 2.5));
});

test('R9 غبار: صفقات أقل من 0.001 SOL لتضخيم العدد', () => {
  const list = [tr(1000, 'A', true, 1, 30)];
  for (let k = 0; k < 15; k++) list.push(tr(2000 + k * 1000, 'D' + k, true, 0.0000978, 0.003));
  const r = win(list);
  assert.equal(r.byRuleN.dust, 15);
  assert.ok(close(r.orgSol, 1));
  assert.equal(r.orgTrades, 1);
});

test('R1b محافظ متعددة في معاملة واحدة (شراء من 3 محافظ معاً) تُستبعد، إلا معاملة الإنشاء', () => {
  const list = [tr(1000, 'G1', true, 1.541, 40, 'TX'), tr(1000, 'G2', true, 2.183, 55, 'TX'), tr(1000, 'G3', true, 2.42, 60, 'TX'), tr(5000, 'A', true, 1, 20)];
  const r = winC(list, {});
  assert.ok(close(r.byRule.atomicMulti, 6.144));
  assert.ok(close(r.orgSol, 1));
  const r2 = winC(list.map((x) => ({ ...x })), { createSig: 'TX' });
  assert.equal(r2.byRule.atomicMulti, 0);
});

test('R10 مرتبطة بالحزمة: محفظة اشترت لاحقاً وممولها هو ممول إحدى محافظ حزمة الإطلاق', () => {
  const funders = { P: 'HUB', L1: 'HUB', L2: 'P' };
  const r = winC([tr(1000, 'P', true, 3, 90), tr(60000, 'L1', true, 1, 20), tr(70000, 'L2', true, 0.5, 9), tr(80000, 'A', true, 1, 18)],
    { dev: 'DEV', launchWallets: new Set(['P']), funderOf: (w) => funders[w] || null });
  assert.ok(close(r.byRule.launchBundle, 3));
  assert.ok(close(r.byRule.devFunded, 1.5));
  assert.ok(close(r.orgSol, 1));
});

test('R10 محفظتان بممول واحد: إحداهما تشتري والأخرى تبيع بمجموعين متقاربين → عنقود؛ وكلتاهما تشتريان فقط → لا', () => {
  const funders = { W1: 'F', W2: 'F' };
  const fo = (w) => funders[w] || null;
  const r = winC([tr(1000, 'W1', true, 1, 40), tr(90000, 'W2', false, 0.95, 40), tr(5000, 'A', true, 1, 30)], { funderOf: fo });
  assert.ok(close(r.byRule.fundCluster, 1.95));
  const r2 = winC([tr(1000, 'W1', true, 1, 40), tr(90000, 'W2', true, 0.95, 38)], { funderOf: fo });
  assert.equal(r2.byRule.fundCluster, 0);
});

test('R11 ساندويتش بخروج مجزأ (حالة حية): دخول قبل مشترٍ كبير، بيع جزء في نفس البلوك والباقي بعد 5 بلوكات', () => {
  const r = winC([
    trs(1000, 'ATK', true, 4.938, 128, 695), trs(1001, 'BIG', true, 35, 409, 695), trs(1002, 'ATK', false, 4.557, 29, 695), trs(3000, 'ATK', false, 11.75, 98, 700),
    trs(9000, 'C', true, 1, 10, 720),
  ], {});
  assert.ok(close(r.byRule.sandwich, 4.938 + 4.557 + 11.75));
  assert.ok(close(r.orgSol, 36)); // الضحية والمشتري العادي يبقيان
});

test('R11 لا يُعد ساندويتش إذا لم يُغلق المركز خلال ثوانٍ (احتفظ بأغلب الكمية)', () => {
  const r = winC([trs(1000, 'ATK', true, 5, 128, 695), trs(1001, 'BIG', true, 35, 409, 695), trs(1002, 'ATK', false, 4.6, 29, 695), trs(60000, 'ATK', false, 9, 98, 850)], {});
  assert.equal(r.byRule.sandwich, 0);
});
