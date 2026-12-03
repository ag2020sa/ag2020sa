import test from 'node:test';
import assert from 'node:assert/strict';
import { docCalculator, docRelations, curveFromPrice, CURVE } from '../src/core/doc.js';
import { Tracker } from '../src/core/tracker.js';
import { parseDexPairs } from '../src/sources/markets.js';
import { normalizeCreate } from '../src/sources/pumpportal.js';
import { parseCurveAccount } from '../src/sources/curves.js';
import { readFileSync } from 'node:fs';

const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b));

test('حاسبة المستند ص6: نفس النتائج حرفياً', () => {
  const r = docCalculator({ mc: 100000, liq: 20000, buy5: 40000, sell5: 20000, prev5: 15000, susShare: 0.2 });
  assert.equal(r.vol5, 60000); assert.equal(r.adjVol, 48000);
  assert.ok(near(r.volLiq, 3)); assert.ok(near(r.adjVolLiq, 2.4));
  assert.ok(near(r.liqMc, 0.2)); assert.ok(near(r.volMc, 0.6));
  assert.equal(r.netBuy, 20000); assert.ok(near(r.netBuyRatio, 1 / 3)); assert.ok(near(r.acc, 4));
});

test('أمثلة المستند ص2–3 للعلاقات', () => {
  // أ. سيولة 20 ألف
  for (const [v, x] of [[5000, 0.25], [20000, 1], [60000, 3], [100000, 5]]) assert.ok(near(docRelations({ liq: 20000, vol5: v }).volLiq, x));
  // ب. قيمة سوقية 100 ألف
  for (const [l, x] of [[2000, 0.02], [10000, 0.1], [20000, 0.2], [40000, 0.4]]) assert.ok(near(docRelations({ mc: 100000, liq: l }).liqMc, x));
  // ج.
  for (const [v, x] of [[5000, 0.05], [20000, 0.2], [50000, 0.5], [150000, 1.5]]) assert.ok(near(docRelations({ mc: 100000, vol5: v }).volMc, x));
  // د. صافي الشراء
  for (const [b, s, x] of [[80000, 20000, 0.6], [51000, 49000, 0.02], [20000, 80000, -0.6]]) assert.ok(near(docRelations({ vol5: b + s, buy5: b, sell5: s }).netBuyRatio, x));
  // هـ. التسارع: A من 12 ألف إلى 20 ألف، B من 25 ألف إلى 20 ألف، وسابق صفر = بداية جديدة
  assert.ok(near(docRelations({ vol5: 20000, prev5: 12000 }).acc, 20000 / 12000));
  assert.ok(near(docRelations({ vol5: 20000, prev5: 25000 }).acc, 0.8));
  assert.equal(docRelations({ vol5: 500, prev5: 0 }).acc, 'new');
  assert.equal(docRelations({ vol5: 0, prev5: 0 }).acc, null);
  // لا قسمة على سيولة صفرية
  assert.equal(docRelations({ liq: 0, vol5: 100 }).volLiq, null);
});

test('السيولة الحقيقية من السعر تطابق احتياطي Kneepads الحقيقي على البلوكتشين', () => {
  const price = 39.905894006 / 806647759.730935; // بعد شراء المطور (من حدث TradeEvent الحقيقي)
  const c = curveFromPrice(price);
  assert.ok(near(c.vSol, 39.905894006, 1e-9));
  assert.ok(near(c.realSol, 9.905894006, 1e-8));
  assert.ok(near(curveFromPrice(CURVE.V_SOL0 / CURVE.V_TOK0).realSol, 0, 1e-9));
  // عند اكتمال المنحنى: كل الـ 793.1 مليون مباعة
  const vTokEnd = CURVE.V_TOK0 - CURVE.REAL_TOK0, vSolEnd = CURVE.K / vTokEnd;
  assert.ok(near(curveFromPrice(vSolEnd / vTokEnd).progress, 1));
});

test('التتبع: صافي الشراء من تغيّر الاحتياطي الحقيقي، والتسارع من لقطة قبل 5 دقائق', () => {
  let now = 1_000_000;
  const tr = new Tracker({ now: () => now });
  tr.solUsd = 100;
  tr.addCreate({ mint: 'M1', name: 'Test', symbol: 'TST', vSol: 31, vTok: CURVE.K / 31, initSol: 1, initTok: CURVE.V_TOK0 - CURVE.K / 31, t: now }, 'pp');
  const priceAt = (vSol) => vSol * vSol / CURVE.K;
  // بعد دقيقة: احتياطي حقيقي 5 SOL، فوليوم 5د = 2000$
  now += 60_000;
  tr.applyDex('M1', { dexId: 'pumpfun', pair: 'P1', priceSol: priceAt(35), vol5: 2000, buys5: 30, sells5: 10, mcUsd: 1, vol24: 2000 });
  let m = tr.metrics(tr.coins.get('M1'));
  assert.ok(near(m.realSol, 5)); assert.ok(near(m.liq, 500));
  assert.equal(m.acc, 'new');                    // أحدث من 5 دقائق
  assert.ok(near(m.netBuy, 500));                // من 0 إلى 5 SOL × 100$
  assert.ok(near(m.buy5, 1250)); assert.ok(near(m.sell5, 750));
  assert.ok(near(m.netBuyRatio, 0.25));
  // بعد 5 دقائق أخرى: احتياطي 8 SOL، فوليوم 3000$ مقابل 2000$ قبل 5 دقائق
  now += 5 * 60_000;
  tr.applyDex('M1', { dexId: 'pumpfun', pair: 'P1', priceSol: priceAt(38), vol5: 3000, buys5: 20, sells5: 20, mcUsd: 1, vol24: 5000 });
  m = tr.metrics(tr.coins.get('M1'));
  assert.ok(near(m.prev5, 2000)); assert.ok(near(m.acc, 1.5));
  assert.ok(near(m.netBuy, 300));                // 8 − 5 = 3 SOL
  assert.equal(m.txs5, 40);
  assert.equal(m.holders, null);                 // لا يُخمَّن
});

test('Mayhem: لا تُشتق السيولة من معادلة المنحنى', () => {
  const tr = new Tracker(); tr.solUsd = 100;
  tr.addCreate({ mint: 'MY', mayhem: true, vSol: 30.5, vTok: 1.05e9 }, 'pp');
  tr.applyDex('MY', { dexId: 'pumpfun', pair: 'X', priceSol: 2e-8, vol5: 100, buys5: 1, sells5: 1 });
  const m = tr.metrics(tr.coins.get('MY'));
  assert.equal(m.liq, null); assert.equal(m.netBuy, null); assert.equal(m.volLiq, null);
});

test('تفكيك رد DexScreener واختيار زوج PumpSwap بعد التخرج', () => {
  const W = 'So11111111111111111111111111111111111111112';
  const arr = [
    { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'C1', baseToken: { address: 'A' }, quoteToken: { address: W }, priceNative: '0.00000003', priceUsd: '0.0000022', marketCap: 2200, volume: { m5: 500, h24: 800 }, txns: { m5: { buys: 5, sells: 2 } } },
    { chainId: 'solana', dexId: 'pumpswap', pairAddress: 'S1', baseToken: { address: 'B' }, quoteToken: { address: W }, priceNative: '0.0000005', liquidity: { usd: 20000, quote: 85 }, volume: { m5: 9000 }, txns: { m5: { buys: 50, sells: 40 } } },
    { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'C2', baseToken: { address: 'B' }, quoteToken: { address: W } },
    { chainId: 'solana', dexId: 'raydium', pairAddress: 'R', baseToken: { address: 'A' }, quoteToken: { address: W } },
  ];
  const m = parseDexPairs(arr, ['A', 'B']);
  assert.equal(m.get('A').pair, 'C1'); assert.equal(m.get('A').buys5, 5); assert.ok(near(m.get('A').priceSol, 3e-8));
  assert.equal(m.get('B').dexId, 'pumpswap'); assert.equal(m.get('B').liqQuote, 85);
});

test('توحيد رسالة إنشاء PumpPortal (SOL أو lamports)', () => {
  const a = normalizeCreate({ mint: 'X', txType: 'create', vSolInBondingCurve: 39.9, vTokensInBondingCurve: 806647759.7, solAmount: 9.9, initialBuy: 266e6, is_mayhem_mode: false, pool: 'pump' });
  const b = normalizeCreate({ mint: 'Y', txType: 'create', vSolInBondingCurve: 39900000000, vTokensInBondingCurve: 806647759700000, isMayhemMode: true });
  assert.ok(near(a.vSol, 39.9)); assert.ok(near(b.vSol, 39.9)); assert.ok(near(b.vTok, 806647759.7));
  assert.equal(b.mayhem, true); assert.equal(b.pool, 'pump');
});

test('منحنيات باحتياطي افتراضي مختلف (اكتشفها التحقق الحي): السيولة من حساب البلوكتشين الحقيقي', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/curve-accounts.json', import.meta.url)));
  for (const f of fx) {
    const a = parseCurveAccount(f.b64);
    assert.ok(near(a.vSol, f.vSol)); assert.ok(near(a.realSol, f.realSol)); assert.ok(near(a.vTok, f.vTok));
    assert.ok(Math.abs(a.vSol - 30) > 1, 'ليست 30 SOL');
    let now = 1e12;
    const tr = new Tracker({ now: () => now }); tr.solUsd = 70;
    tr.addCreate({ mint: f.mint, curve: 'c', t: now - 60_000 }, 'backfill');
    tr.applyChain(f.mint, a);
    let m = tr.metrics(tr.coins.get(f.mint));
    assert.equal(m.liqSrc, 'chain');
    assert.ok(Math.abs(m.realSol - a.realSol) < 1e-9);
    assert.ok(near(m.mc, (a.vSol / a.vTok) * a.supply * 70));
    // بعد تقادم القراءة: الاشتقاق من السعر بثوابت هذه العملة يعطي نفس الاحتياطي الحقيقي
    now += 120_000;
    tr.applyDex(f.mint, { dexId: 'pumpfun', pair: 'c', priceSol: a.vSol / a.vTok, vol5: 0, buys5: 0, sells5: 0 });
    m = tr.metrics(tr.coins.get(f.mint));
    assert.equal(m.liqSrc, 'derived');
    assert.ok(Math.abs(m.realSol - a.realSol) < 1e-6, `${f.name}: ${m.realSol} vs ${a.realSol}`);
    // افتراض 30 SOL الثابت كان سيعطي رقماً خاطئاً
    assert.ok(Math.abs(curveFromPrice(a.vSol / a.vTok).realSol - a.realSol) > 0.5 || a.vSol < 30);
  }
  // بدون ثوابت (لا بيانات إطلاق ولا قراءة) لا نخمّن السيولة
  const tr = new Tracker(); tr.solUsd = 70;
  tr.addCreate({ mint: 'X', curve: 'c' }, 'backfill');
  tr.applyDex('X', { dexId: 'pumpfun', pair: 'c', priceSol: 3e-8, vol5: 10, buys5: 1, sells5: 0 });
  assert.equal(tr.metrics(tr.coins.get('X')).liq, null);
});

test('صافي الشراء من قراءات البلوكتشين قبل وبعد خمس دقائق، واكتمال المنحنى = تخرّج', () => {
  let now = 1e12;
  const tr = new Tracker({ now: () => now }); tr.solUsd = 100;
  tr.addCreate({ mint: 'Z', curve: 'c', t: now - 20 * 60_000 }, 'pp');
  const acc = (realSol, V0 = 42) => ({ vSol: V0 + realSol, vTok: (V0 * 1.07e9) / (V0 + realSol), realSol, realTok: (V0 * 1.07e9) / (V0 + realSol) - 2.799e8, supply: 1e9, complete: false });
  tr.applyChain('Z', acc(3));
  now += 5 * 60_000;
  tr.applyDex('Z', { dexId: 'pumpfun', pair: 'c', priceSol: 1e-7, vol5: 1000, buys5: 5, sells5: 5 });
  tr.applyChain('Z', acc(5.5));
  const m = tr.metrics(tr.coins.get('Z'));
  assert.ok(near(m.netBuy5Sol, 2.5)); assert.ok(near(m.netBuy, 250));
  assert.ok(near(m.buy5, 625)); assert.ok(near(m.sell5, 375));
  tr.applyChain('Z', { ...acc(0), complete: true });
  assert.equal(tr.coins.get('Z').phase, 'amm');
});
