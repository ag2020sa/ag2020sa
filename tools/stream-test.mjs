// اختبار بسيط ومباشر: هل تصل بيانات من البث؟
// يفتح بث PumpPortal (WebSocket) وبث سولانا المباشر (logsSubscribe) لمدة محددة ويسجّل كل ما يصل،
// ثم يقارن عدد العملات الواصلة بعدد الإطلاقات الفعلية على البلوكتشين في نفس الفترة.

import { writeFile, mkdir } from 'node:fs/promises';

const SECONDS = Number(process.env.TEST_SECONDS || 120);
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (...a) => console.log(`[${sec()}s]`, ...a);

// ===== 1) بث PumpPortal =====
const pp = { url: 'wss://pumpportal.fun/api/data', opened: false, openedAtSec: null, firstCreateSec: null, closes: [], errors: 0,
  acks: [], creates: 0, migrations: 0, trades: 0, other: [], coins: [], tradeTest: null };
function runPumpPortal() {
  const ws = new WebSocket(pp.url);
  ws.onopen = () => {
    pp.opened = true; pp.openedAtSec = Number(sec());
    log('PumpPortal: متصل');
    ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
    ws.send(JSON.stringify({ method: 'subscribeMigration' }));
  };
  ws.onerror = () => { pp.errors++; };
  ws.onclose = (e) => { pp.closes.push({ atSec: Number(sec()), code: e.code, reason: e.reason }); };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (m.txType === 'create') {
      pp.creates++;
      if (pp.firstCreateSec == null) pp.firstCreateSec = Number(sec());
      pp.coins.push({ atSec: Number(sec()), name: m.name, symbol: m.symbol, mint: m.mint, sig: m.signature, devBuySol: m.solAmount, mcSol: m.marketCapSol, pool: m.pool, mayhem: m.is_mayhem_mode });
      log(`عملة جديدة: ${m.name} ($${m.symbol}) pool=${m.pool} شراء المطور=${m.solAmount} SOL`);
      if (!pp.tradeTest) { // نجرب الاشتراك في صفقات عملة واحدة بدون مفتاح
        pp.tradeTest = { mint: m.mint, sentAtSec: Number(sec()), replies: [] };
        ws.send(JSON.stringify({ method: 'subscribeTokenTrade', keys: [m.mint] }));
      }
      return;
    }
    if (m.txType === 'migrate' || m.txType === 'migration') { pp.migrations++; log('تخرّج عملة:', m.mint); return; }
    if (m.txType === 'buy' || m.txType === 'sell') { pp.trades++; return; }
    if (m.message || m.errors || m.error) {
      const txt = JSON.stringify(m).slice(0, 300);
      if (pp.tradeTest && /trade|key|api/i.test(txt) && !/token creation|migration/i.test(txt)) pp.tradeTest.replies.push(txt);
      else pp.acks.push(txt);
      log('PumpPortal رسالة:', txt);
      return;
    }
    if (pp.other.length < 5) pp.other.push(JSON.stringify(m).slice(0, 300));
  };
  return ws;
}

// ===== 2) بث سولانا المباشر (logsSubscribe على برنامج pump.fun) =====
const rpcWs = [];
function runSolanaWs(url) {
  const r = { url, opened: false, subscribed: null, notifications: 0, withEvents: 0, failedTx: 0, closes: [], error: null };
  rpcWs.push(r);
  let ws;
  try { ws = new WebSocket(url); } catch (e) { r.error = String(e); return null; }
  ws.onopen = () => {
    r.opened = true;
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [PUMP] }, { commitment: 'confirmed' }] }));
  };
  ws.onerror = () => { r.error = r.error || 'ws error'; };
  ws.onclose = (e) => { r.closes.push({ atSec: Number(sec()), code: e.code }); };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (m.id === 1) { r.subscribed = m.error ? 'error: ' + JSON.stringify(m.error).slice(0, 200) : 'ok'; return; }
    if (m.method === 'logsNotification') {
      r.notifications++;
      const v = m.params.result.value;
      if (v.err) r.failedTx++;
      else if (v.logs.some((l) => l.startsWith('Program data: '))) r.withEvents++;
    }
  };
  return ws;
}

// ===== 3) عدد الإطلاقات الفعلية على البلوكتشين في نفس الفترة (للمقارنة) =====
async function chainCreates(fromMs, toMs) {
  for (const url of ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [MINT_AUTH, { limit: 1000 }] }) });
      const j = await r.json();
      if (!j.result) continue;
      const inWin = j.result.filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= fromMs && s.blockTime * 1000 <= toMs);
      return { source: url, count: inWin.length, sigs: new Set(inWin.map((s) => s.signature)) };
    } catch {}
  }
  return null;
}

const sockets = [runPumpPortal(), runSolanaWs('wss://solana-rpc.publicnode.com'), runSolanaWs('wss://api.mainnet-beta.solana.com')];
await new Promise((r) => setTimeout(r, SECONDS * 1000));
const tEnd = Date.now();
for (const s of sockets) try { s?.close(); } catch {}

// نستثني آخر 20 ثانية من المقارنة لأن البث قد يكون في الطريق
const chain = await chainCreates(t0 + 5_000, tEnd - 20_000);
const ppInWin = pp.coins.filter((c) => c.atSec >= 5 && c.atSec <= SECONDS - 20);
const matched = chain ? pp.coins.filter((c) => chain.sigs.has(c.sig)).length : null;

const summary = {
  ranAt: new Date(t0).toISOString(), seconds: SECONDS,
  pumpportal: { opened: pp.opened, openedAtSec: pp.openedAtSec, firstCreateSec: pp.firstCreateSec, creates: pp.creates,
    createsPerMinute: +(pp.creates / (SECONDS / 60)).toFixed(1), migrations: pp.migrations, acks: pp.acks, tradeWithoutKey: pp.tradeTest, closes: pp.closes, errors: pp.errors,
    pools: pp.coins.reduce((a, c) => ((a[c.pool] = (a[c.pool] || 0) + 1), a), {}) },
  solanaWs: rpcWs.map(({ url, opened, subscribed, notifications, withEvents, failedTx, closes, error }) => ({ url, opened, subscribed, notifications, withEvents, failedTx, closes, error })),
  chainSameWindow: chain ? { count: chain.count, ppMatched: matched, ppReceivedInWindow: ppInWin.length } : 'unavailable',
  firstCoins: pp.coins.slice(0, 25),
};

const md = [
  `# اختبار البث المباشر — ${summary.ranAt}`,
  `المدة: ${SECONDS} ثانية، من سيرفر GitHub.`,
  `## بث PumpPortal (wss://pumpportal.fun/api/data)`,
  `- الاتصال: ${pp.opened ? `نجح بعد ${pp.openedAtSec} ث` : 'فشل'}`,
  `- أول عملة وصلت بعد: ${pp.firstCreateSec ?? '—'} ث`,
  `- عملات جديدة وصلت: **${pp.creates}** (${summary.pumpportal.createsPerMinute} في الدقيقة) · تخرّج: ${pp.migrations}`,
  `- توزيع pool: ${JSON.stringify(summary.pumpportal.pools)}`,
  `- الاشتراك في صفقات عملة بدون مفتاح: ${pp.tradeTest ? (pp.tradeTest.replies[0] || 'لا رد') + ` · صفقات وصلت: ${pp.trades}` : 'لم يُجرب'}`,
  `- رسائل النظام: ${pp.acks.join(' | ') || '—'}`,
  `## بث سولانا المباشر (logsSubscribe على برنامج pump.fun)`,
  ...summary.solanaWs.map((r) => `- ${r.url}: اتصال ${r.opened ? 'نجح' : 'فشل'} · اشتراك ${r.subscribed ?? '—'} · إشعارات ${r.notifications} (بأحداث ${r.withEvents}، فاشلة ${r.failedTx})${r.closes.length ? ` · أُغلق بكود ${r.closes.map((c) => c.code).join(',')}` : ''}`),
  `## مقارنة مع البلوكتشين في نفس الفترة`,
  chain ? `- إطلاقات فعلية على البلوكتشين: **${chain.count}** · منها وصل من PumpPortal: **${matched}** (${chain.count ? Math.round((100 * matched) / chain.count) : 0}%)` : '- تعذر جلب العدد من البلوكتشين',
  `## أول العملات الواصلة من PumpPortal`,
  '| الوقت | الاسم | الرمز | شراء المطور (SOL) | pool |', '|---|---|---|---|---|',
  ...pp.coins.slice(0, 25).map((c) => `| ${c.atSec}ث | ${String(c.name).replace(/\|/g, '/')} | ${String(c.symbol).replace(/\|/g, '/')} | ${Number(c.devBuySol || 0).toFixed(3)} | ${c.pool} |`),
].join('\n');

await mkdir('verify', { recursive: true });
await writeFile('verify/stream-test.json', JSON.stringify(summary, null, 2));
await writeFile('verify/stream-test.md', md + '\n');
console.log('\n' + md);
process.exit(0);
