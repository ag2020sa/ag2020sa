// تغطية الصفقات من بث البرنامج الواحد: متى يكتمل سجل العملة، والصفقة السابقة لإطلاقها، وفحص الاكتمال، والانقطاع.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracker } from '../src/core/tracker.js';
import { StreamCoverage } from '../src/core/coverage.js';

// أداة بناء: متتبع بساعة يدوية، وجلب وهمي يسجل الطلبات، ومؤقتات تُشغَّل يدوياً
function setup({ streamSlot = () => null, readCurves = null } = {}) {
  const clock = { t: 10_000_000 };
  const tracker = new Tracker({ now: () => clock.t });
  const reqs = [];
  const fill = { request: (mint, job) => reqs.push({ mint, ...job }) };
  const timers = [];
  const misses = [];
  const sync = new StreamCoverage({ tracker, fill, now: () => clock.t, setTimer: (f) => timers.push(f), onMiss: (c) => misses.push(c.mint), streamSlot, readCurves });
  const runTimers = () => { const fs = timers.splice(0); fs.forEach((f) => f()); };
  return { clock, tracker, reqs, sync, timers, runTimers, misses };
}
// مفاتيح وهمية صالحة الطول (اشتقاق المنحنى يحتاج 32 بايت؛ الاختبار لا يعتمد على عنوان المنحنى)
const MINT = 'So11111111111111111111111111111111111111112';
const trade = (over = {}) => ({ type: 'TradeEvent', mint: MINT, sol: 1, tok: 1000, isBuy: true, user: 'U1', ts: 1, vSol: 31, vTok: 1e9, realSol: 1, realTok: 7e8, order: 0, ...over });
const acct = (realSol) => ({ vTok: 1e9 - realSol * 1e6, vSol: 30 + realSol, realTok: 7e8, realSol, supply: 1e9, complete: false });

test('البث حي قبل الإطلاق بوقت كافٍ: السجل كامل منذ الإطلاق فوراً بدون جلب، والصفقات تُضاف', () => {
  const { clock, tracker, reqs, sync } = setup();
  sync.up(clock.t);
  clock.t += 10_000;
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100 }, 'live'));
  assert.equal(coin.tradeCov, coin.createdAt - 1);
  assert.equal(reqs.length, 0);
  sync.tx([trade()], 'T1', 101);
  assert.equal(coin.trades.length, 1);
  assert.equal(coin.lastSlot, 101);
});

test('البث بدأ قرب الإطلاق: تُجلب صفقات الثواني الأولى من البلوكتشين، ثم يكتمل السجل منذ الإطلاق', () => {
  const { clock, tracker, reqs, sync } = setup();
  sync.up(clock.t);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t + 500, slot: 100 }, 'live'));
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].until, 'C0');
  assert.equal(coin.covHold, true);
  reqs[0].onDone(true);
  assert.equal(coin.tradeCov, coin.createdAt - 1);
  assert.equal(coin.covHold, false);
});

test('صفقة وصلت قبل حدث إطلاق عملتها (قنّاص نفس البلوك): تنتظر ثم تُضاف عند وصول الإطلاق', () => {
  const { clock, tracker, sync } = setup();
  sync.up(clock.t - 60_000);
  sync.tx([trade({ user: 'Sniper' })], 'T0', 100);
  assert.equal(sync.parkedN, 1);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100, dev: 'Dev' }, 'live'));
  assert.equal(sync.parkedN, 0);
  assert.equal(coin.trades.length, 1);
  assert.ok(coin.launchWallets.has('Sniper'));
  // الانتظار محدود بالوقت
  sync.tx([trade({ mint: 'Other111111111111111111111111111111111111111' })], 'T9', 100);
  clock.t += 16_000; sync.prune();
  assert.equal(sync.parkedN, 0);
});

test('تسلسل الاحتياطي: صفقات متصلة بلا فجوة، وصفقة فائتة بينها تُكتشف فوراً وتُجلب من بعد الصفقة السابقة', () => {
  const { clock, tracker, reqs, sync, misses } = setup();
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100 }, 'live'));
  sync.tx([trade({ sol: 1, realSol: 1 })], 'T1', 101);                 // 0 → 1
  sync.tx([trade({ sol: 0.5, realSol: 1.5 })], 'T2', 102);             // 1 → 1.5
  sync.tx([trade({ sol: 0.25, isBuy: false, realSol: 1.25 })], 'T3', 103); // بيع: 1.5 → 1.25
  assert.equal(sync.checks.breaks, 0);
  assert.equal(sync.checks.live, 3);
  // فاتت صفقة (1.25 → 2.25) فوصلت التالية (2.25 → 3.25): الفرق يكشفها
  sync.tx([trade({ sol: 1, realSol: 3.25 })], 'T5', 105);
  assert.equal(sync.checks.breaks, 1);
  assert.deepEqual(misses, [MINT]);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].until, 'T3'); // نجلب ما بعد آخر صفقة متصلة
  assert.equal(coin.covHold, false); // في الخلفية: العملة تبقى معروضة
  reqs[0].onDone(false);
  assert.equal(coin.tradeCov, coin.createdAt - 1); // تعذر جلب صفقة مفردة لا يُسقط تغطية العملة
  // صفقة متأخرة عن ترتيبها لا تُقارن ولا تكسر التسلسل
  sync.tx([trade({ sol: 9, realSol: 99 })], 'Tlate', 90);
  assert.equal(sync.checks.breaks, 1);
  // نسبة الاكتمال: صفقات البث ÷ (البث + المجلوبة)
  assert.equal(sync.info(1).complete, 5 / 6); // 5 من البث (منها المتأخرة) وواحدة مجلوبة
});

test('آخر صفقة فاتت البث ولا تليها صفقة: تُكتشف من تغيّر احتياطي المنحنى وتُجلب', () => {
  const { clock, tracker, reqs, sync, runTimers } = setup();
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100 }, 'live'));
  sync.curve(coin, acct(1), 100); // أول قراءة: مرجع فقط
  sync.tx([trade({ realSol: 2, sol: 2 })], 'T1', 101);
  sync.curve(coin, acct(2), 101);
  runTimers();
  assert.equal(sync.checks.tail, 0); // وصلت صفقته
  sync.curve(coin, acct(3), 105); // تغيّر بدون صفقة
  runTimers();
  assert.equal(sync.checks.tail, 1);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].until, 'T1');
  assert.equal(coin.covHold, false);
});

test('تأخر البث نفسه ليس فقداً: لا نحكم بالفوات حتى يتجاوز البث بلوك التغيّر', () => {
  let ss = 100;
  const { clock, tracker, reqs, sync, runTimers } = setup({ streamSlot: () => ss });
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100 }, 'live'));
  sync.curve(coin, acct(1), 100);
  sync.curve(coin, acct(2), 110); // المنحنى تغيّر عند البلوك 110 والبث ما زال عند 100
  runTimers();
  assert.equal(sync.checks.tail, 0); // أُجّل الحكم
  sync.tx([trade({ sol: 2, realSol: 2 })], 'T1', 110); ss = 111; // وصلت متأخرة
  runTimers();
  assert.equal(sync.checks.tail, 0);
  assert.equal(reqs.length, 0);
  // أما إذا تجاوز البث البلوك ولم تصل: فائتة
  sync.curve(coin, acct(3), 120); ss = 130;
  runTimers();
  assert.equal(sync.checks.tail, 1);
});

test('أثناء جلب ما فات بعد انقطاع: الفوليوم الحقيقي يظهر تقريبياً بدل «يُجمع»، والسكور ينتظر الاكتمال', () => {
  const { clock, tracker, reqs, sync } = setup();
  tracker.solUsd = 200; tracker.curvesLiveSince = null; tracker.tradesOn = true;
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t - 30_000, slot: 100, dev: 'Dev' }, 'live'));
  sync.tx([trade({ sol: 1, realSol: 1, user: 'A' })], 'T1', 101);
  let m = tracker.metrics(coin);
  assert.ok(m.orgVol5 > 0); assert.equal(m.orgApprox, false); assert.ok(m.score);
  sync.gap(clock.t); clock.t += 3000; sync.up(clock.t); // انقطاع: كل العملات المغطاة تُجلب (بث المنحنيات لم يكن ثابتاً)
  assert.equal(reqs.length, 1); assert.equal(coin.covHold, true);
  m = tracker.metrics(coin);
  assert.ok(m.orgVol5 > 0); assert.equal(m.orgApprox, true); assert.equal(m.score, null); assert.equal(m.scoreWhy, 'pending');
  reqs[0].onDone(true);
  m = tracker.metrics(coin);
  assert.equal(m.orgApprox, false); assert.ok(m.score);
});

test('تغيّر الفوليوم الحقيقي عن الـ5 دقائق السابقة', () => {
  const { clock, tracker, sync } = setup();
  tracker.solUsd = 100;
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100, dev: 'Dev' }, 'live'));
  let rs = 0;
  const buy = (user, sol, slot) => { rs += sol; sync.tx([trade({ user, sol, realSol: rs })], 'S' + slot, slot); };
  buy('A', 1, 101); buy('B', 1, 102); // الدقائق الخمس الأولى: 2 SOL
  clock.t += 6 * 60_000;
  buy('C', 1, 201); buy('D', 2, 202); // الحالية: 3 SOL
  const m = tracker.metrics(coin);
  assert.ok(Math.abs(m.orgVol5 - 300) < 1e-6);
  assert.ok(Math.abs(m.orgPrev5 - 200) < 1e-6);
  assert.ok(Math.abs(m.orgChg - 0.5) < 1e-9); // ▲50%
});

test('انقطاع البث: لا نعتمد على السجل، وعند العودة نجلب فقط للعملات التي تغيّر منحناها أثناءه', () => {
  const { clock, tracker, reqs, sync } = setup();
  tracker.curvesLiveSince = clock.t - 120_000; // بث المنحنيات حي طوال الوقت
  sync.up(clock.t - 60_000);
  const a = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t - 50_000, slot: 100 }, 'live'));
  const B = 'Bm11111111111111111111111111111111111111112';
  const b = sync.cover(tracker.addCreate({ mint: B, sig: 'C1', t: clock.t - 50_000, slot: 100 }, 'live'));
  sync.tx([trade()], 'T1', 101); sync.tx([trade({ mint: B })], 'T2', 101);
  clock.t += 10_000; // آخر نشاط قبل الانقطاع بعشر ثوانٍ (خارج هامش الأمان)
  sync.gap(clock.t);
  assert.equal(a.covHold, true); assert.equal(b.covHold, true);
  clock.t += 5000;
  tracker.applyChain(MINT, acct(5), 120, 'acct'); // تغيّر منحنى a أثناء الانقطاع
  clock.t += 5000;
  sync.up(clock.t);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].mint, MINT);
  assert.equal(b.covHold, false); // لم يفته شيء
  reqs[0].onDone(true);
  assert.equal(a.covHold, false);
  assert.equal(a.tradeCov, a.createdAt - 1); // سجلها ما زال كاملاً منذ الإطلاق
});

test('انقطاع مع انقطاع بث المنحنيات أيضاً: نجلب لكل العملات المغطاة احتياطاً', () => {
  const { clock, tracker, reqs, sync } = setup();
  tracker.curvesLiveSince = null;
  sync.up(clock.t - 60_000);
  sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t - 50_000, slot: 100 }, 'live'));
  sync.tx([trade()], 'T1', 101);
  sync.gap(clock.t);
  clock.t += 5000;
  sync.up(clock.t);
  assert.equal(reqs.length, 1);
});

test('عملة من قبل فتح الصفحة: التغطية من الآن بدون جلب، ولا سكور (السجل ليس منذ الإطلاق)', () => {
  const { clock, tracker, reqs, sync } = setup();
  sync.up(clock.t - 60_000);
  const coin = sync.cover(tracker.addCreate({ mint: MINT, name: 'Old', t: clock.t - 600_000 }, 'backfill'));
  assert.equal(reqs.length, 0);
  assert.equal(coin.tradeCov, clock.t);
  assert.equal(coin.covHold, false);
});

test('بعد انقطاع شمل المنحنيات: قراءة المنحنى تحسم — نفس احتياطي ما قبل الانقطاع = لا جلب، وغيره = جلب صفقات الانقطاع', async () => {
  const B = 'Bm11111111111111111111111111111111111111112';
  const reads = new Map([[MINT, acct(1)], [B, acct(7)]]);
  const { clock, tracker, reqs, sync } = setup({ readCurves: async () => reads });
  tracker.curvesLiveSince = null;
  sync.up(clock.t - 60_000);
  const a = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t - 50_000, slot: 100 }, 'live'));
  const b = sync.cover(tracker.addCreate({ mint: B, sig: 'C1', t: clock.t - 50_000, slot: 100 }, 'live'));
  sync.tx([trade({ sol: 1, realSol: 1 })], 'TA', 101);
  sync.tx([trade({ mint: B, sol: 1, realSol: 1 })], 'TB', 101);
  sync.gap(clock.t); clock.t += 30_000; sync.up(clock.t);
  assert.equal(a.covHold, true); assert.equal(b.covHold, true);
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.equal(a.covHold, false); // لم يتداول أثناء الانقطاع
  assert.equal(reqs.length, 1); assert.equal(reqs[0].mint, B); assert.equal(reqs[0].until, 'TB'); // جلب صفقات الانقطاع فقط
});

test('بعد الانقطاع: أول صفقة تحسم — احتياطيها قبل الصفقة يطابق ما قبل الانقطاع = لم يفت شيء، وإلا يُجلب', () => {
  const B = 'Bm11111111111111111111111111111111111111112';
  const { clock, tracker, reqs, sync } = setup({ readCurves: () => new Promise(() => {}) }); // قراءة لا تنتهي: الحسم من البث
  tracker.curvesLiveSince = null;
  sync.up(clock.t - 60_000);
  const a = sync.cover(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t - 50_000, slot: 100 }, 'live'));
  const b = sync.cover(tracker.addCreate({ mint: B, sig: 'C1', t: clock.t - 50_000, slot: 100 }, 'live'));
  sync.tx([trade({ sol: 1, realSol: 1 })], 'TA', 101);
  sync.tx([trade({ mint: B, sol: 1, realSol: 1 })], 'TB', 101);
  sync.gap(clock.t); clock.t += 20_000; sync.up(clock.t);
  sync.tx([trade({ sol: 1, realSol: 2 })], 'TA2', 200);             // قبلها 1 = ما قبل الانقطاع
  sync.tx([trade({ mint: B, sol: 1, realSol: 5 })], 'TB2', 200);    // قبلها 4 ≠ 1: فاتت صفقات
  assert.equal(a.covHold, false);
  assert.equal(b.covHold, true);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].mint, B); assert.equal(reqs[0].until, 'TB');
});
