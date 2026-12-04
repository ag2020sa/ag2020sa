// البث اللحظي: فك الإطلاق وصفقة المطور من سجلات حقيقية، وحساب مؤشرات المستند من سجل الصفقات.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LiveFeed } from '../src/sources/live.js';
import { Tracker } from '../src/core/tracker.js';
import { PUMP, PUMP_MINT_AUTHORITY } from '../src/solana/programs.js';
import { decodeLogs } from '../src/solana/decode.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/onchain.json', import.meta.url)));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
const logsOf = (...datas) => [
  `Program ${PUMP} invoke [1]`, 'Program log: Instruction: Create',
  ...datas.map((d) => `Program data: ${d}`),
  `Program ${PUMP} success`,
];

/** WebSocket وهمي: يسجل الطلبات، ونرد عليه يدوياً. */
class FakeWS {
  static all = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeWS.all.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 1); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  reply(o) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('بث الإطلاقات: حدث الإنشاء وصفقة المطور من السجلات مباشرة (Kneepads الحقيقية)', async () => {
  FakeWS.all = [];
  const got = [];
  const feed = new LiveFeed({ WS: FakeWS, onCreate: (c) => got.push(c), trades: false });
  feed.start();
  await tick();
  assert.equal(FakeWS.all.filter((w) => w.sent.some((m) => m.method === 'logsSubscribe')).length, 1); // الثانية تبدأ بعد 1.5ث
  const ws = FakeWS.all[0];
  const subs = ws.sent.filter((m) => m.method === 'logsSubscribe');
  assert.equal(subs.length, 1);
  assert.deepEqual(subs[0].params[0], { mentions: [PUMP_MINT_AUTHORITY] });
  ws.reply({ jsonrpc: '2.0', id: subs[0].id, result: 11 });
  // اشتراك واحد (confirmed)
  const note = { jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 11, result: { context: { slot: 400 }, value: { signature: fx.kneepads.createSig, err: null, logs: logsOf(fx.kneepads.create, fx.kneepads.trade) } } } };
  ws.reply(note);
  ws.reply(note); // نفس الإطلاق مرتين: لا يتكرر
  assert.equal(got.length, 1);
  const c = got[0], e = fx.kneepads.expect;
  assert.equal(c.mint, e.mint); assert.equal(c.curve, e.curve); assert.equal(c.name, e.name);
  assert.ok(near(c.devTrade.sol, e.sol)); assert.ok(near(c.vSol, e.vSol)); assert.ok(near(c.realSol, e.realSol));
  assert.equal(feed.ch.creates.status, 'live');
  feed.stop();
});

test('المتتبع: الإطلاق مع صفقة المطور يعطي السيولة والقيمة السوقية فوراً، والفوليوم من سجل الصفقات', () => {
  let now = 1_000_000;
  const tr = new Tracker({ now: () => now });
  tr.solUsd = 200;
  const ev = decodeLogs(logsOf(fx.kneepads.create, fx.kneepads.trade));
  const ce = ev.find((x) => x.type === 'CreateEvent'), te = ev.find((x) => x.type === 'TradeEvent');
  const coin = tr.addCreate({ mint: ce.mint, name: ce.name, curve: ce.curve, sig: 'S0', t: now, supply: ce.supply, devTrade: te, slot: 400 }, 'live');
  let m = tr.metrics(coin);
  assert.equal(m.liqSrc, 'chain');
  assert.ok(near(m.realSol, fx.kneepads.expect.realSol));
  assert.ok(near(m.mc, (te.vSol / te.vTok) * ce.supply * 200));
  assert.equal(m.volSrc, null); // قبل اكتمال التغطية: لا نعرض فوليوم من سجل ناقص
  // اكتمل جلب ما فات: السجل كامل منذ الإطلاق
  tr.setTradeCoverage(coin.mint, coin.createdAt - 1);
  m = tr.metrics(coin);
  assert.equal(m.volSrc, 'live');
  assert.ok(near(m.vol5, te.sol * 200));
  assert.equal(m.txs5, 1); assert.equal(m.uniqueBuyers5, 1); assert.equal(m.prev5, 0); assert.equal(m.acc, 'new');
  assert.ok(near(m.netBuy, te.sol * 200));

  // صفقة بيع بعد دقيقة (نفس الحدث معكوساً كبيع ببقية الأرقام)
  now += 60_000;
  const sell = { ...te, isBuy: false, sol: 2, user: 'Seller1', realSol: te.realSol - 2, vSol: te.vSol - 2, order: 0 };
  assert.equal(tr.addTrade(coin.mint, sell, 'S1', 401, now), true);
  assert.equal(tr.addTrade(coin.mint, sell, 'S1', 401, now), false); // نفس الصفقة لا تتكرر (بث + جلب)
  m = tr.metrics(coin);
  assert.equal(m.txs5, 2); assert.equal(m.buys5, 1); assert.equal(m.sells5, 1);
  assert.ok(near(m.vol5, (te.sol + 2) * 200));
  assert.ok(near(m.netBuy5Sol, te.sol - 2));
  assert.ok(near(m.realSol, te.realSol - 2)); // الاحتياطي تحدّث من الصفقة نفسها
  // صافي الشراء من الصفقات = تغيّر الاحتياطي الحقيقي (تحقق من اتساق المصدرين)
  assert.ok(near(m.netBuy5Sol, m.realSol - 0));

  // بعد قرابة 6 دقائق: صفقة المطور خرجت من النافذة وأصبحت في "الخمس السابقة"، والبيع ما زال داخلها
  now += 5 * 60_000 - 1000;
  m = tr.metrics(coin);
  assert.equal(m.txs5, 1);
  assert.ok(near(m.prev5, te.sol * 200));
  assert.ok(near(m.vol24, (te.sol + 2) * 200)); // كل التداول منذ الإطلاق

  // أثناء ترميم فجوة في البث: نعرض ما نعرفه بعلامة «تقريبي»، ولا سكور حتى يكتمل
  coin.covHold = true;
  m = tr.metrics(coin);
  assert.equal(m.volSrc, 'live'); assert.equal(m.orgApprox, true); assert.equal(m.score, null);
});

test('المتتبع: قراءة حساب أقدم لا تكتب فوق احتياطي أحدث، والصفقة لا تكتب فوق نهاية نفس البلوك', () => {
  const tr = new Tracker();
  const coin = tr.addCreate({ mint: 'M', curve: 'C', sig: 'S', t: Date.now() }, 'live');
  const st = (realSol) => ({ vTok: 1e9 - realSol * 1e6, vSol: 30 + realSol, realTok: 7e8, realSol, supply: 1e9, complete: false });
  tr.applyChain('M', st(5), 100, 'acct');
  tr.applyChain('M', st(4), 99, 'acct');
  assert.equal(coin.chain.realSol, 5);
  tr.applyChain('M', st(4.5), 100, 'trade');
  assert.equal(coin.chain.realSol, 5);
  tr.applyChain('M', st(6), 101, 'trade');
  assert.equal(coin.chain.realSol, 6);
  assert.equal(tr.coinByCurve('C'), coin);
});

test('بث الصفقات: اشتراك لكل عملة، وتأكيده يُبلَغ، والانقطاع يُبلَغ بالعملات المتأثرة', async () => {
  FakeWS.all = [];
  const acks = [], gaps = [], trades = [];
  const feed = new LiveFeed({ WS: FakeWS, perShard: 2, maxShards: 2,
    onTradeAck: (curve, mint) => acks.push(mint), onTradeGap: (metas) => gaps.push(metas.map((x) => x.mint)), onTrade: (mint, evs) => trades.push([mint, evs.length]) });
  feed.start();
  for (const i of [1, 2, 3, 4, 5]) feed.watchTrades('Curve' + i, 'Mint' + i);
  assert.equal(feed.shards.length, 2);
  assert.equal(feed.isWatched('Curve5'), false); // الحد الأقصى للاشتراكات
  await tick();
  const sh0 = feed.shards[0].ws;
  const reqs = sh0.sent.filter((m) => m.method === 'logsSubscribe');
  assert.equal(reqs.length, 2);
  reqs.forEach((r, i) => sh0.reply({ jsonrpc: '2.0', id: r.id, result: 50 + i }));
  assert.equal(acks.length, 2);
  assert.equal(feed.tradeLive(reqs[0].params[0].mentions[0]), true);
  sh0.reply({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 50, result: { context: { slot: 9 }, value: { signature: 'T1', err: null, logs: logsOf(fx.kneepads.trade) } } } });
  sh0.reply({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 50, result: { context: { slot: 9 }, value: { signature: 'T2', err: { x: 1 }, logs: [] } } } }); // فاشلة: تُتجاهل
  assert.equal(trades.length, 1);
  assert.equal(feed.slotFor(reqs[0].params[0].mentions[0]), 9);
  sh0.onclose?.();
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].length, 2);
  feed.unwatchTrades('Curve1');
  assert.equal(feed.isWatched('Curve1'), false);
  feed.stop();
});

test('بث الصفقات: الاشتراك المرفوض ينتقل لاتصال آخر بدل أن يبقى معلقاً بلا صفقات', async () => {
  FakeWS.all = [];
  const feed = new LiveFeed({ WS: FakeWS, perShard: 2, maxShards: 2 });
  feed.start();
  feed.watchTrades('CurveA', 'MintA'); feed.watchTrades('CurveB', 'MintB'); feed.watchTrades('CurveC', 'MintC');
  await tick();
  const s0 = feed.shards[0], ws0 = s0.ws;
  const rA = ws0.sent.find((m) => m.method === 'logsSubscribe' && m.params[0].mentions[0] === 'CurveA');
  ws0.reply({ jsonrpc: '2.0', id: rA.id, error: { code: -32000, message: 'limit' } });
  assert.notEqual(feed.shardOf.get('CurveA'), s0); // نُقل
  assert.equal(feed.isWatched('CurveA'), true);
  assert.equal(feed.status().trades.rejectMoves, 1);
  feed.stop();
});

test('بث الصفقات: عملة فاتتها صفقتان يُعاد اشتراكها على اتصال آخر، واتصال معطل 20 ثانية تُنقل عملاته', async () => {
  FakeWS.all = [];
  let now = 1_000_000;
  const feed = new LiveFeed({ WS: FakeWS, perShard: 3, maxShards: 2, now: () => now });
  feed.start();
  for (const i of [1, 2, 3, 4]) feed.watchTrades('C' + i, 'M' + i); // 3 على الأول وواحدة على الثاني
  await tick();
  const [s0, s1] = feed.shards;
  for (const sh of [s0, s1]) for (const r of sh.ws.sent.filter((m) => m.method === 'logsSubscribe')) sh.ws.reply({ jsonrpc: '2.0', id: r.id, result: r.id + 100 });
  s0.lastMsgAt = Date.now();
  feed.noteMiss('C1'); assert.equal(feed.shardOf.get('C1'), s0);
  now += 1000; feed.noteMiss('C1');
  assert.equal(feed.shardOf.get('C1'), s1); // أُعيد على الاتصال الآخر
  assert.equal(feed.status().trades.missMoves, 1);
  // الاتصال الأول ينقطع ولا يعود 20 ثانية: عملاته تُنقل للثاني (بقدر سعته)
  s0.restart('test'); s0.retry = () => {}; // لا يعيد الاتصال
  s0.downSince = now - 21_000;
  feed.rescue();
  assert.ok(feed.status().trades.rescued >= 1);
  assert.ok([...feed.shardOf.values()].filter((x) => x === s1).length <= 3);
  feed.stop();
});
