import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeLogs, decodeEventBytes, decodeCpiEvent } from '../src/solana/decode.js';
import { PUMP, PUMP_AMM } from '../src/solana/programs.js';
import { b58encode, b58decode, fromBase64 } from '../src/util/bytes.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/onchain.json', import.meta.url)));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

const wrap = (prog, datas, extra = []) => [
  `Program ComputeBudget111111111111111111111111111111 invoke [1]`,
  `Program ComputeBudget111111111111111111111111111111 success`,
  `Program ${prog} invoke [1]`,
  `Program log: Instruction: Buy`,
  ...extra,
  ...datas.map((d) => `Program data: ${d}`),
  `Program ${prog} consumed 50000 of 200000 compute units`,
  `Program ${prog} success`,
];

test('base58 ذهاباً وإياباً', () => {
  const k = fx.kneepads.expect.mint;
  assert.equal(b58encode(b58decode(k)), k);
  assert.equal(b58decode(k).length, 32);
  assert.equal(b58encode(new Uint8Array(32)), '11111111111111111111111111111111');
});

test('CreateEvent + TradeEvent حقيقيان (Kneepads) يطابقان أرقام PumpPortal', () => {
  const ev = decodeLogs(wrap(PUMP, [fx.kneepads.create, fx.kneepads.trade]));
  assert.equal(ev.length, 2);
  const [c, t] = ev;
  const x = fx.kneepads.expect;
  assert.equal(c.type, 'CreateEvent');
  assert.equal(c.name, x.name); assert.equal(c.symbol, x.symbol); // اسم العملة لا يُستبدل بنوع الحدث
  assert.equal(c.mint, x.mint); assert.equal(c.curve, x.curve); assert.equal(c.user, x.user);
  assert.equal(c.mayhem, false);
  assert.ok(near(c.vSol, 30)); assert.ok(near(c.vTok, 1073000000)); assert.ok(near(c.realTok, 793100000)); assert.ok(near(c.supply, 1e9));
  assert.equal(t.type, 'TradeEvent');
  assert.equal(t.mint, x.mint); assert.equal(t.isBuy, true); assert.equal(t.user, x.user);
  assert.ok(near(t.sol, x.sol)); assert.ok(near(t.tok, x.tok)); assert.ok(near(t.vSol, x.vSol)); assert.ok(near(t.vTok, x.vTok)); assert.ok(near(t.realSol, x.realSol));
  assert.equal(t.ix, 'buy');
  assert.equal(t.feeBps, 95); assert.equal(t.creatorFeeBps, 30);
});

test('علم Mayhem يُقرأ من CreateEvent الحقيقي (dogbaton)', () => {
  const ev = decodeLogs(wrap(PUMP, [fx.dogbaton.create, fx.dogbaton.trade]));
  assert.equal(ev[0].mayhem, true);
  assert.equal(ev[0].symbol, 'dogbaton');
  assert.ok(near(ev[1].sol, fx.dogbaton.expect.sol));
  assert.ok(near(ev[1].realSol, fx.dogbaton.expect.realSol));
});

test('أحداث PumpSwap الحقيقية (بيع وشراء) تُفك بالحقول الصحيحة', () => {
  const ev = decodeLogs([...wrap(PUMP_AMM, [fx.ammSell.data]), ...wrap(PUMP_AMM, [fx.ammBuy.data])]);
  assert.equal(ev.length, 2);
  const [s, b] = ev;
  assert.equal(s.type, 'SellEvent'); assert.equal(s.isBuy, false);
  for (const [e, x] of [[s, fx.ammSell.expect], [b, fx.ammBuy.expect]]) {
    assert.equal(e.pool, x.pool); assert.equal(e.user, x.user);
    assert.equal(e.baseRaw, x.baseRaw); assert.equal(e.quoteRaw, x.quoteRaw);
    assert.equal(e.poolBaseRaw, x.poolBaseRaw); assert.equal(e.poolQuoteRaw, x.poolQuoteRaw);
  }
  assert.equal(b.type, 'BuyEvent'); assert.equal(b.isBuy, true);
});

test('حدث بنفس المميز من برنامج آخر يُتجاهل (الربط بالبرنامج)', () => {
  const other = 'BotProg1111111111111111111111111111111111111';
  assert.equal(decodeLogs(wrap(other, [fx.kneepads.trade])).length, 0);
  // حدث pump.fun داخل استدعاء متداخل من برنامج آخر ما زال يُنسب لـ pump.fun
  const nested = [
    `Program ${other} invoke [1]`,
    `Program ${PUMP} invoke [2]`,
    `Program data: ${fx.kneepads.trade}`,
    `Program ${PUMP} success`,
    `Program data: ${fx.kneepads.trade}`,
    `Program ${other} success`,
  ];
  assert.equal(decodeLogs(nested).length, 1);
});

test('بيانات تالفة لا تكسر المفكك', () => {
  assert.equal(decodeLogs(wrap(PUMP, ['vdt/007mYe4=', '!!!', ''])).length, 0);
  assert.equal(decodeEventBytes(new Uint8Array(4), PUMP), null);
  assert.equal(decodeLogs(null).length, 0);
});

test('أحداث emit_cpi تُفك من بيانات التعليمة الداخلية', () => {
  const raw = fromBase64(fx.kneepads.trade);
  const withTag = new Uint8Array(raw.length + 8);
  withTag.set([228, 69, 165, 46, 81, 203, 154, 29]); withTag.set(raw, 8);
  const e = decodeCpiEvent(withTag, PUMP);
  assert.equal(e.type, 'TradeEvent');
  assert.equal(decodeCpiEvent(raw, PUMP), null);
});
