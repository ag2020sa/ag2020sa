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

test('بث الصفقات: اشتراك واحد على البرنامج كله على اتصالين، والمكرر يُحذف، والفاشلة تُتجاهل، والإطلاق يُلتقط منه', async () => {
  FakeWS.all = [];
  const created = [], txs = [], ups = [], gaps = [];
  const feed = new LiveFeed({ WS: FakeWS, tradeConns: 2, onCreate: (c) => created.push(c), onTx: (evs, sig) => txs.push([sig, evs.length]),
    onTradeUp: (t) => ups.push(t), onTradeGap: (from, last) => gaps.push(last) });
  feed.start();
  await tick(2100); // الاتصال الثاني يبدأ بعد ثانيتين
  const tws = FakeWS.all.filter((w) => w.sent.some((m) => m.method === 'logsSubscribe' && m.params[0].mentions?.[0] === PUMP));
  assert.equal(tws.length, 2);
  for (const w of tws) assert.deepEqual(w.sent.find((m) => m.method === 'logsSubscribe').params, [{ mentions: [PUMP] }, { commitment: 'confirmed' }]);
  const ack = (w, id) => w.reply({ jsonrpc: '2.0', id: w.sent.find((m) => m.method === 'logsSubscribe').id, result: id });
  ack(tws[0], 70); ack(tws[1], 71);
  assert.equal(ups.length, 1); // حي مرة واحدة (أول اتصال)
  const note = (w, sub, sig, logs, err = null) => w.reply({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: sub, result: { context: { slot: 500 }, value: { signature: sig, err, logs } } } });
  const createLogs = logsOf(fx.kneepads.create, fx.kneepads.trade);
  note(tws[0], 70, fx.kneepads.createSig, createLogs);
  note(tws[1], 71, fx.kneepads.createSig, createLogs); // نفس المعاملة من الاتصال الآخر
  note(tws[0], 70, 'FAILED', [], { x: 1 });
  note(tws[1], 71, 'T2', logsOf(fx.kneepads.trade));
  assert.equal(created.length, 1);
  assert.equal(created[0].mint, fx.kneepads.expect.mint);
  assert.deepEqual(txs, [[fx.kneepads.createSig, 2], ['T2', 1]]);
  const st = feed.status().trades;
  assert.equal(st.conns, 2); assert.equal(st.live, 2); assert.equal(st.dupes, 1); assert.equal(st.tx, 2);
  // انقطاع اتصال واحد: لا فجوة (الآخر يغطي). انقطاع الاثنين: فجوة واحدة تبدأ من آخر رسالة
  tws[0].onclose?.();
  assert.equal(gaps.length, 0);
  tws[1].onclose?.();
  assert.equal(gaps.length, 1);
  assert.ok(gaps[0] > 0);
  feed.stop();
});

test('بث الصفقات: الاتصال الذي يوصل أقل بوضوح من الآخر يُعاد اتصاله', async () => {
  FakeWS.all = [];
  let now = 1_000_000;
  const feed = new LiveFeed({ WS: FakeWS, tradeConns: 2, now: () => now });
  feed.start();
  await tick(2100);
  const tws = FakeWS.all.filter((w) => w.sent.some((m) => m.method === 'logsSubscribe' && m.params[0].mentions?.[0] === PUMP));
  tws.forEach((w, i) => w.reply({ jsonrpc: '2.0', id: w.sent.find((m) => m.method === 'logsSubscribe').id, result: 80 + i }));
  feed.win.at = now; for (const c of feed.tch) c.upSince = now - 1000;
  for (let k = 0; k < 300; k++) {
    const v = { context: { slot: 1 }, value: { signature: 'S' + k, err: null, logs: [] } };
    tws[0].reply({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 80, result: v } });
    if (k % 2) tws[1].reply({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 81, result: v } }); // نصف المعاملات فقط
  }
  now += 31_000;
  feed.checkLag();
  assert.equal(feed.lagRestarts, 1);
  assert.equal(feed.tch[1].status, 'lag');
  assert.notEqual(feed.tch[0].status, 'lag');
  feed.stop();
});
