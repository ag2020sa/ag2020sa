// فحص مصادر البث المجانية من داخل المتصفح (نفس بيئة الصفحة المنشورة): أي مزود WebSocket مجاني
// يعطي إطلاقات pump.fun وصفقاتها لحظياً؟ ويقيس لكل مزود: الاكتمال مقارنة بالبلوكتشين، والتأخير، واستهلاك البيانات.
//
// الاشتراكات المختبرة لكل مزود:
//  - createsP / createsC : logsSubscribe على "سلطة السك" (تظهر في معاملات الإنشاء فقط) بالتزامين processed وconfirmed
//  - trade : logsSubscribe لكل عملة جديدة على حساب منحناها (كل صفقاتها مع أحداث TradeEvent)
//  - acct  : accountSubscribe لكل عملة على حساب منحناها (الاحتياطي بعد كل تغيير)
//  - prog  : programSubscribe على برنامج pump.fun بفلتر حسابات المنحنى (كل المنحنيات دفعة واحدة)
//  - all   : logsSubscribe على برنامج pump.fun كاملاً لمدة قصيرة (لقياس الحجم فقط)

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';
import { b58encode } from '../src/util/bytes.js';

const SECONDS = Number(process.env.TEST_SECONDS || 150);
const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const CURVE_DISC_B58 = b58encode(Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]));
const ENDPOINTS = [
  'wss://solana-rpc.publicnode.com',
  'wss://api.mainnet-beta.solana.com',
  'wss://solana.drpc.org',
  'wss://solana.api.onfinality.io/public-ws',
  'wss://solana-mainnet.public.blastapi.io',
  'wss://solana-mainnet.rpc.extrnode.com',
  'wss://solana.blockpi.network/v1/ws/public',
  'wss://rpc.ankr.com/solana/ws',
  'wss://solana.rpc.subquery.network/public',
  'wss://endpoints.omniatech.io/v1/ws/sol/mainnet/public',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===================== يعمل داخل المتصفح =====================
async function pageProbe({ seconds, endpoints, MINT_AUTH, PUMP, CURVE_DISC_B58, maxSubs, allSeconds, progSeconds, decodeUrl }) {
  const { decodeLogs } = await import(decodeUrl);
  const T0 = Date.now();
  const sec = () => +((Date.now() - T0) / 1000).toFixed(1);
  const coins = new Map();
  const eps = [];
  const pp = { opened: false, n: 0, sigs: {} };

  function newCoin(c, src) {
    if (!c.mint || !c.curve || coins.has(c.mint)) return;
    const coin = { mint: c.mint, curve: c.curve, sig: c.sig, firstAt: Date.now(), firstSrc: src };
    coins.set(c.mint, coin);
    for (const e of eps) e.watch(coin);
  }

  function conn(url, name, onNote) {
    const c = { name, opened: false, openMs: null, closes: [], error: null, bytes: 0, msgs: 0, reqs: new Map(), subs: new Map(), nextId: 1, pending: [], sent: 0 };
    const t = Date.now();
    try { c.ws = new WebSocket(url); } catch (e) { c.error = String(e); c.send = () => {}; return c; }
    c.send = (method, params, tag) => {
      const id = c.nextId++;
      c.reqs.set(id, tag); c.sent++;
      const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      if (c.ws.readyState === 1) c.ws.send(msg); else if (c.ws.readyState === 0) c.pending.push(msg);
    };
    c.ws.onopen = () => { c.opened = true; c.openMs = Date.now() - t; for (const m of c.pending) c.ws.send(m); c.pending = []; };
    c.ws.onerror = () => { c.error = c.error || 'ws error'; };
    c.ws.onclose = (e) => { c.closes.push({ atSec: sec(), code: e.code, reason: String(e.reason || '').slice(0, 120) }); };
    c.ws.onmessage = (ev) => {
      const s = typeof ev.data === 'string' ? ev.data : '';
      c.bytes += s.length; c.msgs++;
      let m; try { m = JSON.parse(s); } catch { return; }
      if (m.id != null && c.reqs.has(m.id)) {
        const tag = c.reqs.get(m.id); c.reqs.delete(m.id);
        if (m.error) onNote({ type: 'subErr', tag, error: JSON.stringify(m.error).slice(0, 200) });
        else { c.subs.set(m.result, tag); onNote({ type: 'subOk', tag }); }
        return;
      }
      if (m.params && m.params.subscription != null) {
        onNote({ type: 'note', tag: c.subs.get(m.params.subscription), result: m.params.result, size: s.length });
      } else if (m.error) {
        onNote({ type: 'connErr', error: JSON.stringify(m.error).slice(0, 200) });
      }
    };
    return c;
  }

  function endpoint(url) {
    const e = {
      url,
      slot: { ok: null, n: 0 },
      createsP: { ok: null, n: 0, sigs: {} },
      createsC: { ok: null, n: 0, sigs: {} },
      trade: { sent: 0, subOk: 0, subErr: 0, firstErr: null, ok: 0, failed: 0, bytes: 0, events: 0, sigs: {}, timeline: [] },
      acct: { sent: 0, subOk: 0, subErr: 0, firstErr: null, n: 0, bytes: 0, perCoin: {} },
      prog: { ok: null, n: 0, bytes: 0, seconds: progSeconds },
      all: { ok: null, n: 0, failed: 0, withEvents: 0, bytes: 0, seconds: allSeconds },
      connErrors: [],
    };
    const handle = (x) => {
      if (x.type === 'connErr') { if (e.connErrors.length < 5) e.connErrors.push(x.error); return; }
      const tag = x.tag; if (!tag) return;
      const k = typeof tag === 'string' ? tag : tag.k;
      if (x.type === 'subOk' || x.type === 'subErr') {
        const ok = x.type === 'subOk';
        if (k === 'trade' || k === 'acct') { ok ? e[k].subOk++ : e[k].subErr++; if (!ok && !e[k].firstErr) e[k].firstErr = x.error; }
        else e[k].ok = ok ? 'ok' : x.error;
        return;
      }
      const now = Date.now();
      const v = x.result && x.result.value;
      if (k === 'slot') { e.slot.n++; return; }
      if (k === 'createsP' || k === 'createsC') {
        e[k].n++;
        if (!v || v.err) return;
        if (!(v.signature in e[k].sigs)) e[k].sigs[v.signature] = now;
        const ce = decodeLogs(v.logs).find((ev) => ev.type === 'CreateEvent');
        if (ce) newCoin({ mint: ce.mint, curve: ce.curve, sig: v.signature }, url);
        return;
      }
      if (k === 'trade') {
        e.trade.bytes += x.size;
        if (!v) return;
        if (v.err) { e.trade.failed++; return; }
        e.trade.ok++;
        if (!(v.signature in e.trade.sigs)) e.trade.sigs[v.signature] = now;
        e.trade.events += decodeLogs(v.logs).filter((ev) => ev.type === 'TradeEvent').length;
        return;
      }
      if (k === 'acct') { e.acct.n++; e.acct.bytes += x.size; e.acct.perCoin[tag.mint] = (e.acct.perCoin[tag.mint] || 0) + 1; return; }
      if (k === 'prog') { e.prog.n++; e.prog.bytes += x.size; return; }
      if (k === 'all') {
        e.all.n++; e.all.bytes += x.size;
        if (v && v.err) e.all.failed++; else if (v && v.logs && v.logs.some((l) => l.startsWith('Program data: '))) e.all.withEvents++;
      }
    };
    e.c = { main: conn(url, 'main', handle), trade: conn(url, 'trade', handle), acct: conn(url, 'acct', handle), prog: conn(url, 'prog', handle), all: conn(url, 'all', handle) };
    e.c.main.send('slotSubscribe', [], 'slot');
    e.c.main.send('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'processed' }], 'createsP');
    e.c.main.send('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'confirmed' }], 'createsC');
    e.c.prog.send('programSubscribe', [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }], 'prog');
    e.c.all.send('logsSubscribe', [{ mentions: [PUMP] }, { commitment: 'processed' }], 'all');
    setTimeout(() => { try { e.c.all.ws.close(); } catch {} }, allSeconds * 1000);
    setTimeout(() => { try { e.c.prog.ws.close(); } catch {} }, progSeconds * 1000);
    e.watch = (coin) => {
      if (e.trade.sent < maxSubs) { e.trade.sent++; e.c.trade.send('logsSubscribe', [{ mentions: [coin.curve] }, { commitment: 'processed' }], { k: 'trade', mint: coin.mint }); }
      if (e.acct.sent < maxSubs) { e.acct.sent++; e.c.acct.send('accountSubscribe', [coin.curve, { encoding: 'base64', commitment: 'processed' }], { k: 'acct', mint: coin.mint }); }
    };
    return e;
  }

  // مرجع: بث PumpPortal
  try {
    const ws = new WebSocket('wss://pumpportal.fun/api/data');
    ws.onopen = () => { pp.opened = true; ws.send(JSON.stringify({ method: 'subscribeNewToken' })); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.txType !== 'create') return;
      pp.n++;
      if (m.signature && !(m.signature in pp.sigs)) pp.sigs[m.signature] = Date.now();
      newCoin({ mint: m.mint, curve: m.bondingCurveKey, sig: m.signature }, 'pumpportal');
    };
    pp.ws = ws;
  } catch {}

  for (const url of endpoints) eps.push(endpoint(url));

  const tick = setInterval(() => {
    for (const e of eps) e.trade.timeline.push({ atSec: sec(), bytes: e.trade.bytes, ok: e.trade.ok, failed: e.trade.failed, subs: e.trade.subOk });
  }, 10_000);
  await new Promise((r) => setTimeout(r, seconds * 1000));
  clearInterval(tick);
  const TEND = Date.now();
  try { pp.ws.close(); } catch {}
  for (const e of eps) for (const c of Object.values(e.c)) { try { c.ws.close(); } catch {} }

  const connInfo = (c) => ({ opened: c.opened, openMs: c.openMs, closes: c.closes, error: c.error, bytes: c.bytes, msgs: c.msgs });
  return {
    T0, TEND,
    pumpportal: { opened: pp.opened, n: pp.n, sigs: pp.sigs },
    coins: [...coins.values()],
    endpoints: eps.map((e) => ({
      url: e.url, conns: Object.fromEntries(Object.entries(e.c).map(([k, c]) => [k, connInfo(c)])), connErrors: e.connErrors,
      slot: e.slot, createsP: e.createsP, createsC: e.createsC, trade: e.trade, acct: e.acct, prog: e.prog, all: e.all,
    })),
  };
}

// ===================== Node: الحقيقة من البلوكتشين =====================
async function rpc(method, params) {
  for (const url of ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.result) return j.result;
    } catch {}
  }
  return null;
}
const stats = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: a.length, median: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), max: +s[s.length - 1].toFixed(2) };
};

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(TARGET + '?probe=' + Date.now(), { waitUntil: 'load' });
console.log('page opened, probing for', SECONDS, 's');
const raw = await page.evaluate(pageProbe, {
  seconds: SECONDS, endpoints: ENDPOINTS, MINT_AUTH, PUMP, CURVE_DISC_B58, maxSubs: 300, allSeconds: 20, progSeconds: 60,
  decodeUrl: new URL('src/solana/decode.js', TARGET).href,
});
await browser.close();
const { T0, TEND } = raw;

// 1) الإطلاقات الفعلية
const authSigs = ((await rpc('getSignaturesForAddress', [MINT_AUTH, { limit: 1000 }])) || [])
  .filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= T0 + 5000 && s.blockTime * 1000 <= TEND - 15_000);
const launchBT = new Map(authSigs.map((s) => [s.signature, s.blockTime * 1000]));
function coverage(sigMap, truth) {
  const lat = [];
  let hit = 0;
  for (const [sig, bt] of truth) if (sig in sigMap) { hit++; lat.push((sigMap[sig] - bt) / 1000); }
  return { truth: truth.size, hit, pct: truth.size ? Math.round((100 * hit) / truth.size) : null, latencySec: stats(lat) };
}

// 2) الصفقات الفعلية لعينة من العملات (أول 30 عملة اكتُشفت ولها دقيقة على الأقل قبل النهاية)
const sample = raw.coins.filter((c) => c.firstAt <= TEND - 60_000).slice(0, 30);
const tradeTruth = new Map(); // sig -> blockTime
const tradeTruthByCoin = {};
for (const c of sample) {
  const sigs = (await rpc('getSignaturesForAddress', [c.curve, { limit: 1000 }])) || [];
  const ok = sigs.filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= c.firstAt + 3000 && s.blockTime * 1000 <= TEND - 10_000);
  tradeTruthByCoin[c.mint] = ok.length;
  for (const s of ok) tradeTruth.set(s.signature, s.blockTime * 1000);
  await sleep(250);
}
const sampleTrades = tradeTruth.size;

const kb = (b, s) => +(b / 1024 / s).toFixed(1);
const result = {
  ranAt: new Date(T0).toISOString(), seconds: SECONDS, target: TARGET,
  launchesOnChain: authSigs.length,
  pumpportal: { opened: raw.pumpportal.opened, ...coverage(raw.pumpportal.sigs, launchBT) },
  coinsDiscovered: raw.coins.length,
  discoveredFirstBy: raw.coins.reduce((a, c) => ((a[c.firstSrc] = (a[c.firstSrc] || 0) + 1), a), {}),
  sample: { coins: sample.length, tradesOnChain: sampleTrades },
  endpoints: raw.endpoints.map((e) => {
    const tl = e.trade.timeline, last = tl[tl.length - 1], prev = tl[Math.max(0, tl.length - 4)];
    const sampleAcct = sample.reduce((a, c) => a + (e.acct.perCoin[c.mint] || 0), 0);
    return {
      url: e.url,
      ws: Object.fromEntries(Object.entries(e.conns).map(([k, c]) => [k, { opened: c.opened, openMs: c.openMs, error: c.error, closes: c.closes }])),
      connErrors: e.connErrors,
      slots: e.slot.n,
      createsProcessed: { sub: e.createsP.ok, notes: e.createsP.n, ...coverage(e.createsP.sigs, launchBT) },
      createsConfirmed: { sub: e.createsC.ok, notes: e.createsC.n, ...coverage(e.createsC.sigs, launchBT) },
      perCoinLogs: {
        subsSent: e.trade.sent, subsOk: e.trade.subOk, subsErr: e.trade.subErr, firstErr: e.trade.firstErr,
        okTx: e.trade.ok, failedTx: e.trade.failed, tradeEvents: e.trade.events,
        kbPerSec: kb(e.trade.bytes, SECONDS),
        kbPerSecLast30: last && prev && last.atSec > prev.atSec ? kb(last.bytes - prev.bytes, last.atSec - prev.atSec) : null,
        subsAtEnd: last ? last.subs : 0,
        sampleCoverage: coverage(e.trade.sigs, tradeTruth),
      },
      perCoinAccount: {
        subsSent: e.acct.sent, subsOk: e.acct.subOk, subsErr: e.acct.subErr, firstErr: e.acct.firstErr,
        notes: e.acct.n, kbPerSec: kb(e.acct.bytes, SECONDS),
        sampleNotesVsTrades: sampleTrades ? +(sampleAcct / sampleTrades).toFixed(2) : null,
      },
      programCurves: { sub: e.prog.ok, notes: e.prog.n, perSec: +(e.prog.n / e.prog.seconds).toFixed(1), kbPerSec: kb(e.prog.bytes, e.prog.seconds) },
      programAllLogs: { sub: e.all.ok, notes: e.all.n, perSec: +(e.all.n / e.all.seconds).toFixed(1), failedPct: e.all.n ? Math.round((100 * e.all.failed) / e.all.n) : null, kbPerSec: kb(e.all.bytes, e.all.seconds) },
    };
  }),
};

const yes = (x) => (x === 'ok' ? '✅' : x ? '❌' : '—');
const lat = (c) => (c.latencySec ? `${c.pct}% · وسيط ${c.latencySec.median}ث · 90% ${c.latencySec.p90}ث` : `${c.pct ?? 0}%`);
const md = [
  `# فحص مصادر البث المجانية من المتصفح — ${result.ranAt}`,
  `المدة ${SECONDS} ث · من داخل الصفحة المنشورة (${TARGET}) على سيرفر GitHub.`,
  `- إطلاقات فعلية على البلوكتشين في النافذة: **${result.launchesOnChain}**`,
  `- PumpPortal: ${lat(result.pumpportal)}`,
  `- عينة الصفقات: ${result.sample.coins} عملة · ${result.sample.tradesOnChain} صفقة ناجحة على البلوكتشين`,
  '',
  '## الإطلاقات (logsSubscribe على سلطة السك)',
  '| المزود | الاتصال | processed: الاكتمال والتأخير | confirmed: الاكتمال والتأخير |',
  '|---|---|---|---|',
  ...result.endpoints.map((e) => `| ${e.url} | ${e.ws.main.opened ? 'نجح' : 'فشل ' + (e.ws.main.closes[0]?.code ?? '')} | ${yes(e.createsProcessed.sub)} ${lat(e.createsProcessed)} | ${yes(e.createsConfirmed.sub)} ${lat(e.createsConfirmed)} |`),
  '',
  '## الصفقات لكل عملة (logsSubscribe على حساب المنحنى)',
  '| المزود | اشتراكات ناجحة/مرفوضة | الاكتمال والتأخير (العينة) | KB/ث (آخر 30ث) | معاملات ناجحة/فاشلة | أول رفض |',
  '|---|---|---|---|---|---|',
  ...result.endpoints.map((e) => { const p = e.perCoinLogs; return `| ${e.url} | ${p.subsOk}/${p.subsErr} | ${lat(p.sampleCoverage)} | ${p.kbPerSec} (${p.kbPerSecLast30 ?? '—'}) | ${p.okTx}/${p.failedTx} | ${p.firstErr ?? '—'} |`; }),
  '',
  '## الاحتياطي لكل عملة (accountSubscribe) وكل المنحنيات (programSubscribe) وكامل البرنامج',
  '| المزود | accountSubscribe ناجح/مرفوض · إشعار لكل صفقة · KB/ث | programSubscribe: إشعار/ث · KB/ث | كل سجلات البرنامج: إشعار/ث · فاشل% · KB/ث |',
  '|---|---|---|---|',
  ...result.endpoints.map((e) => { const a = e.perCoinAccount, g = e.programCurves, l = e.programAllLogs; return `| ${e.url} | ${a.subsOk}/${a.subsErr} · ${a.sampleNotesVsTrades ?? '—'} · ${a.kbPerSec} | ${yes(g.sub)} ${g.perSec} · ${g.kbPerSec} | ${yes(l.sub)} ${l.perSec} · ${l.failedPct ?? '—'}% · ${l.kbPerSec} |`; }),
  '',
  'التأخير = لحظة الوصول للمتصفح − وقت البلوك (وقت البلوك بدقة ثانية واحدة).',
].join('\n');
await writeFile('verify/ws-probe.json', JSON.stringify(result, null, 2));
await writeFile('verify/ws-probe.md', md + '\n');
console.log(md);
process.exit(0);
