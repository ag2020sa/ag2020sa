// تغطية صفقات كل عملة من اشتراك بثها: بداية السجل، الصفقة السابقة لإطلاقها، كشف الفائت، والانقطاع والخمول.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracker } from '../src/core/tracker.js';
import { StreamCoverage } from '../src/core/coverage.js';

// أداة بناء: متتبع بساعة يدوية، وجلب وهمي يسجل الطلبات، ومؤقتات تُشغَّل يدوياً، واشتراكات حية قابلة للتحكم
function setup({ slotFor = () => null, readCurves = null } = {}) {
  const clock = { t: 10_000_000 };
  const tracker = new Tracker({ now: () => clock.t });
  tracker.tradesOn = true;
  const reqs = [];
  const fill = { request: (mint, job) => reqs.push({ mint, ...job }) };
  const timers = [];
  const misses = [];
  const liveSet = new Set();
  const sync = new StreamCoverage({ tracker, fill, now: () => clock.t, setTimer: (f) => timers.push(f), onMiss: (c) => misses.push(c.mint),
    live: (c) => liveSet.has(c.mint), slotFor, readCurves });
  const runTimers = () => { const fs = timers.splice(0); fs.forEach((f) => f()); };
  return { clock, tracker, reqs, sync, timers, runTimers, misses, liveSet };
}
const MINT = 'So11111111111111111111111111111111111111112';
const B = 'Bm11111111111111111111111111111111111111112';
const trade = (over = {}) => ({ type: 'TradeEvent', mint: MINT, sol: 1, tok: 1000, isBuy: true, user: 'U1', ts: 1, vSol: 31, vTok: 1e9, realSol: 1, realTok: 7e8, order: 0, ...over });
const acct = (realSol) => ({ vTok: 1e9 - realSol * 1e6, vSol: 30 + realSol, realTok: 7e8, realSol, supply: 1e9, complete: false });

/** عملة مرصودة لحظة إطلاقها، اشتراكها تأكد وجلب ثوانيها الأولى اكتمل → سجلها كامل منذ الإطلاق. */
function liveCoin(ctx, mint = MINT, at = ctx.clock.t) {
  const coin = ctx.sync.added(ctx.tracker.addCreate({ mint, sig: 'C-' + mint.slice(0, 4), t: at, slot: 100, dev: 'Dev' }, 'live'));
  ctx.liveSet.add(mint);
  ctx.sync.up(coin, at + 500);
  ctx.reqs.pop().onDone(true);
  return coin;
}

test('تأكيد اشتراك عملة جديدة: تُجلب ثوانيها الأولى (تقريبية حتى الاكتمال)، ثم سجلها كامل منذ الإطلاق', () => {
  const ctx = setup();
  const { clock, tracker, reqs, sync, liveSet } = ctx;
  const coin = sync.added(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100 }, 'live'));
  liveSet.add(MINT);
  sync.up(coin, clock.t + 800);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].until, 'C0'); assert.equal(coin.covHold, true);
  tracker.solUsd = 100;
  assert.equal(tracker.metrics(coin).orgApprox, true);
  reqs[0].onDone(true);
  assert.equal(coin.tradeCov, coin.createdAt - 1); assert.equal(coin.covHold, false);
});

test('صفقة وصلت قبل حدث إطلاق عملتها (قنّاص نفس البلوك): تنتظر ثم تُضاف عند وصول الإطلاق', () => {
  const { clock, tracker, sync } = setup();
  sync.tx([trade({ user: 'Sniper' })], 'T0', 100);
  assert.equal(sync.parkedN, 1);
  const coin = sync.added(tracker.addCreate({ mint: MINT, sig: 'C0', t: clock.t, slot: 100, dev: 'Dev' }, 'live'));
  assert.equal(sync.parkedN, 0);
  assert.equal(coin.trades.length, 1);
  assert.ok(coin.launchWallets.has('Sniper'));
  sync.tx([trade({ mint: 'Other111111111111111111111111111111111111111' })], 'T9', 100);
  clock.t += 16_000; sync.prune();
  assert.equal(sync.parkedN, 0);
});

test('تسلسل الاحتياطي: صفقة فائتة بين صفقتين تُكتشف فوراً وتُجلب في الخلفية والعملة تبقى معروضة', () => {
  const ctx = setup();
  const { reqs, sync, misses } = ctx;
  const coin = liveCoin(ctx);
  sync.tx([trade({ sol: 1, realSol: 1 })], 'T1', 101);
  sync.tx([trade({ sol: 0.5, realSol: 1.5 })], 'T2', 102);
  sync.tx([trade({ sol: 0.25, isBuy: false, realSol: 1.25 })], 'T3', 103); // بيع
  assert.equal(sync.checks.breaks, 0);
  sync.tx([trade({ sol: 1, realSol: 3.25 })], 'T5', 105); // فاتت صفقة (1.25 → 2.25)
  assert.equal(sync.checks.breaks, 1);
  assert.deepEqual(misses, [MINT]);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].until, 'T3');
  assert.equal(coin.covHold, false);
  reqs[0].onDone(false);
  assert.equal(coin.tradeCov, coin.createdAt - 1); // تعذر جلب صفقة مفردة لا يُسقط التغطية
  sync.tx([trade({ sol: 9, realSol: 99 })], 'Tlate', 90); // متأخرة عن ترتيبها: لا تُقارن
  assert.equal(sync.checks.breaks, 1);
});

test('آخر صفقة فاتت ولا تليها صفقة: تُكتشف من تغيّر المنحنى بعد أن يتجاوز اتصالها ذلك البلوك', () => {
  let ss = 100;
  const ctx = setup({ slotFor: () => ss });
  const { reqs, sync, runTimers } = ctx;
  const coin = liveCoin(ctx);
  sync.curve(coin, acct(1), 100);
  sync.tx([trade({ realSol: 2, sol: 2 })], 'T1', 101);
  sync.curve(coin, acct(2), 101);
  ss = 101; runTimers();
  assert.equal(sync.checks.curveOk, 1); assert.equal(sync.checks.tail, 0);
  sync.curve(coin, acct(3), 110); // المنحنى تغيّر والاتصال ما زال عند 101
  runTimers();
  assert.equal(sync.checks.tail, 0); // أُجّل الحكم
  ss = 120; runTimers();
  assert.equal(sync.checks.tail, 1);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].until, 'T1'); assert.equal(coin.covHold, false);
  assert.equal(sync.info().complete, 0.5);
});

test('انقطاع اتصال العملة: «تقريبية» حتى تعود؛ بث المنحنيات الثابت يحسم فوراً — لم تتغير = بلا جلب، تغيّرت = جلب الانقطاع فقط', () => {
  const ctx = setup();
  const { clock, tracker, reqs, sync, liveSet } = ctx;
  tracker.curvesLiveSince = clock.t - 120_000;
  const a = liveCoin(ctx, MINT), b = liveCoin(ctx, B);
  sync.tx([trade({ sol: 1, realSol: 1 })], 'TA', 101); sync.tx([trade({ mint: B, sol: 1, realSol: 1 })], 'TB', 101);
  sync.curve(a, acct(1), 101); sync.curve(b, acct(1), 101);
  clock.t += 5000;
  liveSet.clear(); sync.gap(a, clock.t); sync.gap(b, clock.t);
  assert.equal(a.covHold, true); assert.equal(b.covHold, true);
  sync.curve(b, acct(4), 130); // b تداولت أثناء الانقطاع
  clock.t += 5000; liveSet.add(MINT); liveSet.add(B);
  sync.up(a, clock.t); sync.up(b, clock.t);
  assert.equal(a.covHold, false); // لم يفتها شيء
  assert.equal(reqs.length, 1); assert.equal(reqs[0].mint, B); assert.equal(reqs[0].until, 'TB');
  reqs[0].onDone(true);
  assert.equal(b.covHold, false); assert.equal(b.tradeCov, b.createdAt - 1);
});

test('انقطاع مع عدم ثبات بث المنحنيات: قراءة المنحنى تحسم، أو أول صفقة بعد العودة', async () => {
  const reads = new Map([[MINT, acct(1)]]);
  let pend = null;
  const ctx = setup({ readCurves: async (coins) => (coins[0].mint === MINT ? reads : await new Promise((r) => (pend = r))) });
  const { clock, tracker, reqs, sync, liveSet } = ctx;
  tracker.curvesLiveSince = null;
  const a = liveCoin(ctx, MINT), b = liveCoin(ctx, B);
  sync.tx([trade({ sol: 1, realSol: 1 })], 'TA', 101); sync.tx([trade({ mint: B, sol: 1, realSol: 1 })], 'TB', 101);
  liveSet.clear(); sync.gap(a, clock.t); sync.gap(b, clock.t);
  clock.t += 20_000; liveSet.add(MINT); liveSet.add(B);
  sync.up(a, clock.t); sync.up(b, clock.t);
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.equal(a.covHold, false); // القراءة طابقت ما قبل الانقطاع
  sync.tx([trade({ mint: B, sol: 1, realSol: 5 })], 'TB2', 200); // قبلها 4 ≠ 1: فاتت صفقات
  assert.equal(b.covHold, true);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].mint, B); assert.equal(reqs[0].until, 'TB');
  pend?.(new Map());
});

test('خمول: إيقاف بث العملة لا يعلّمها، وعند عودتها للنشاط يُحسم ما فاتها', () => {
  const ctx = setup();
  const { clock, tracker, reqs, sync, liveSet } = ctx;
  tracker.curvesLiveSince = clock.t - 60_000;
  const a = liveCoin(ctx);
  sync.tx([trade({ sol: 1, realSol: 1 })], 'T1', 101);
  sync.curve(a, acct(1), 101);
  clock.t += 11 * 60_000;
  liveSet.clear(); sync.gap(a, clock.t, false);
  assert.equal(a.covHold, false); assert.ok(a.gapCheck);
  sync.curve(a, acct(2), 300); // عادت للنشاط (صفقة قبل عودة الاشتراك)
  liveSet.add(MINT); sync.up(a, clock.t + 1000);
  assert.equal(reqs.length, 1); assert.equal(reqs[0].until, 'T1'); assert.equal(a.covHold, true);
});

test('أثناء جلب ما فات بعد انقطاع: الفوليوم الحقيقي يظهر تقريبياً بدل «يُجمع»، والسكور ينتظر الاكتمال', () => {
  const ctx = setup();
  const { clock, tracker, reqs, sync, liveSet } = ctx;
  tracker.solUsd = 200; tracker.curvesLiveSince = null;
  const coin = liveCoin(ctx, MINT, clock.t - 30_000);
  sync.tx([trade({ sol: 1, realSol: 1, user: 'A' })], 'T1', 101);
  let m = tracker.metrics(coin);
  assert.ok(m.orgVol5 > 0); assert.equal(m.orgApprox, false); assert.ok(m.score);
  liveSet.clear(); sync.gap(coin, clock.t); clock.t += 3000; liveSet.add(MINT);
  sync.up(coin, clock.t); // بلا قراءة منحنيات ولا ثبات: جلب مباشر
  assert.equal(reqs.length, 1); assert.equal(coin.covHold, true);
  m = tracker.metrics(coin);
  assert.ok(m.orgVol5 > 0); assert.equal(m.orgApprox, true); assert.equal(m.score, null); assert.equal(m.scoreWhy, 'pending');
  reqs[0].onDone(true);
  m = tracker.metrics(coin);
  assert.equal(m.orgApprox, false); assert.ok(m.score);
});

test('تغيّر الفوليوم الحقيقي عن الـ5 دقائق السابقة', () => {
  const ctx = setup();
  const { clock, tracker, sync } = ctx;
  tracker.solUsd = 100;
  const coin = liveCoin(ctx);
  let rs = 0;
  const buy = (user, sol, slot) => { rs += sol; sync.tx([trade({ user, sol, realSol: rs })], 'S' + slot, slot); };
  buy('A', 1, 101); buy('B', 1, 102);
  clock.t += 6 * 60_000;
  buy('C', 1, 201); buy('D', 2, 202);
  const m = tracker.metrics(coin);
  assert.ok(Math.abs(m.orgVol5 - 300) < 1e-6);
  assert.ok(Math.abs(m.orgPrev5 - 200) < 1e-6);
  assert.ok(Math.abs(m.orgChg - 0.5) < 1e-9); // ▲50%
});

test('عملة من قبل فتح الصفحة: التغطية من لحظة تأكيد اشتراكها بدون جلب', () => {
  const { clock, tracker, reqs, sync, liveSet } = setup();
  const coin = sync.added(tracker.addCreate({ mint: MINT, name: 'Old', t: clock.t - 600_000 }, 'backfill'));
  liveSet.add(MINT); sync.up(coin, clock.t);
  assert.equal(reqs.length, 0);
  assert.equal(coin.tradeCov, clock.t);
});
