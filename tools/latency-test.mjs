// قياس "الريل تايم" والجودة على الصفحة المنشورة نفسها، من متصفح كروم على سيرفر GitHub:
//  1) زمن ظهور كل عملة بعد إطلاقها على البلوكتشين (ومصدرها).
//  2) زمن أول سيولة حقيقية من البلوكتشين، وأول فوليوم (من صفقات البلوكتشين أو DexScreener).
//  3) اكتمال سجل الصفقات: كل صفقة ناجحة على البلوكتشين لعينة من العملات يجب أن تكون في الصفحة.
//  4) استهلاك البيانات وزمن حساب الجدول في المتصفح.

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';
import { decodeLogs } from '../src/solana/decode.js';

const SECONDS = Number(process.env.TEST_SECONDS || 240);
const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];

async function rpc(method, params) {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of RPCS) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (j.result !== undefined && j.result !== null) return j.result;
      } catch {}
    }
    await sleep(800);
  }
  return null;
}

const stats = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const within = (x) => Math.round((100 * a.filter((v) => v <= x).length) / a.length);
  return { n: a.length, median: q(0.5), p75: q(0.75), p90: q(0.9), max: s[s.length - 1], le2s: within(2), le3s: within(3), le5s: within(5), le10s: within(10) };
};

// انتظار نشر نفس النسخة على GitHub Pages (مقارنة version.json)
const want = (await import('node:fs/promises').then((f) => f.readFile('version.json', 'utf8')).catch(() => '')).trim();
for (let i = 0; i < 40 && want; i++) {
  try {
    const got = (await (await fetch(TARGET + 'version.json?t=' + Date.now())).text()).trim();
    if (got === want) break;
    if (i % 6 === 0) console.log('waiting for pages:', got.slice(0, 60), '!=', want.slice(0, 60));
  } catch {}
  await sleep(10_000);
}

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(TARGET + '?t=' + Date.now(), { waitUntil: 'load' });
await page.waitForFunction(() => window.MI && window.MI.snapshot, null, { timeout: 30_000 });
const openedAt = Date.now();
console.log('page opened', TARGET);

const first = new Map(), firstChain = new Map(), firstLive = new Map(), firstVol = new Map();
const snapMs = [];
let lastStatus = null;
while (Date.now() - openedAt < SECONDS * 1000) {
  const { rows, status, ms } = await page.evaluate(() => {
    const t = performance.now();
    const s = window.MI.snapshot();
    const ms = performance.now() - t;
    return { ms, status: s.status, rows: s.rows.map((r) => ({ mint: r.mint, sig: r.sig, source: r.source, chainAt: r.m.chainAt, volSrc: r.m.volSrc, dexAt: r.m.dexAt })) };
  });
  snapMs.push(ms); lastStatus = status;
  const now = Date.now();
  for (const r of rows) {
    if (!first.has(r.mint)) first.set(r.mint, { seenAt: now, sig: r.sig, source: r.source });
    if (r.chainAt && !firstChain.has(r.mint)) firstChain.set(r.mint, now);
    if (r.volSrc === 'live' && !firstLive.has(r.mint)) firstLive.set(r.mint, now);
    if ((r.volSrc === 'live' || r.dexAt) && !firstVol.has(r.mint)) firstVol.set(r.mint, now);
  }
  await sleep(250);
}

// ===== لقطة نهائية لاكتمال الصفقات: عينة من العملات المغطاة ببث الصفقات =====
const T = Date.now();
const finalRows = await page.evaluate(() => window.MI.snapshot().rows.filter((r) => r.m.volSrc === 'live' && r.m.phase === 'curve').map((r) => ({ mint: r.mint, curve: r.curve, txs5: r.m.txs5, name: r.name })));
const sample = finalRows.filter((r) => r.txs5 >= 2 && r.txs5 <= 150).sort((a, b) => b.txs5 - a.txs5).slice(0, 15);
const pageTrades = {};
for (const r of sample) pageTrades[r.mint] = await page.evaluate((m) => window.MI.trades(m), r.mint);
const perf = await page.evaluate(() => ({ heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null }));
await page.screenshot({ path: 'verify/latency.png' }).catch(() => {});
const endAt = Date.now();
await browser.close();

// ===== الإطلاقات على البلوكتشين =====
const sigs = (await rpc('getSignaturesForAddress', [MINT_AUTH, { limit: 1000 }])) || [];
const launched = sigs.filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= openedAt + 5000 && s.blockTime * 1000 <= endAt - 30_000);
const bySig = new Map([...first.entries()].filter(([, v]) => v.sig).map(([mint, v]) => [v.sig, { mint, ...v }]));
const appear = { all: [] }, chainDelay = [], liveDelay = [], volDelay = [];
let notSeen = 0, liveWithin30 = 0;
for (const s of launched) {
  const c = bySig.get(s.signature);
  if (!c) { notSeen++; (globalThis.__missing ||= []).push(s.signature); continue; }
  const bt = s.blockTime * 1000;
  const d = (c.seenAt - bt) / 1000;
  appear.all.push(d); (appear[c.source] || (appear[c.source] = [])).push(d);
  if (firstChain.has(c.mint)) chainDelay.push((firstChain.get(c.mint) - bt) / 1000);
  if (firstLive.has(c.mint)) { const x = (firstLive.get(c.mint) - bt) / 1000; liveDelay.push(x); if (x <= 30) liveWithin30++; }
  if (firstVol.has(c.mint)) volDelay.push((firstVol.get(c.mint) - bt) / 1000);
}

// ===== اكتمال الصفقات: كل صفقة ناجحة على البلوكتشين في النافذة يجب أن تكون في الصفحة =====
const tx = { coins: 0, chainTrades: 0, matched: 0, missing: 0, notTrades: 0, extra: 0, missingSample: [] };
for (const r of sample) {
  const pt = pageTrades[r.mint];
  if (!pt || pt.cov == null) continue;
  const have = new Set(pt.list.map((x) => x[0]));
  const cs = (await rpc('getSignaturesForAddress', [r.curve, { limit: 1000 }])) || [];
  // نافذة آمنة: بعد بداية تغطية الصفحة وقبل اللقطة بـ 5 ث (وقت البلوك بدقة ثانية)
  const from = Math.max(T - 290_000, pt.cov + 2000), to = T - 5000;
  const inWin = cs.filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= from && s.blockTime * 1000 <= to);
  tx.coins++;
  for (const s of inWin) {
    if (have.has(s.signature)) { tx.chainTrades++; tx.matched++; continue; }
    // ليست في الصفحة: هل هي صفقة فعلاً؟ (قد تكون معاملة أخرى تذكر حساب المنحنى)
    const t = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    const isTrade = !!t && decodeLogs(t.meta?.logMessages).some((e) => e.type === 'TradeEvent' && e.mint === r.mint);
    if (isTrade) { tx.chainTrades++; tx.missing++; if (tx.missingSample.length < 8) tx.missingSample.push({ coin: r.name, sig: s.signature, blockTime: s.blockTime }); }
    else tx.notTrades++;
    await sleep(150);
  }
  const chainSet = new Set(cs.map((s) => s.signature));
  if (cs.length < 1000) tx.extra += pt.list.filter((x) => x[1] >= from + 3000 && x[1] <= to - 3000 && !chainSet.has(x[0])).length;
  await sleep(200);
}

const L = lastStatus?.live || {};
const kb = (L.creates?.kb || 0) + (L.creates2?.kb || 0) + (L.curves?.kb || 0) + (L.trades?.kb || 0);
const r = {
  ranAt: new Date(openedAt).toISOString(), seconds: SECONDS, target: TARGET, pageErrors,
  launchedInWindow: launched.length, appeared: launched.length - notSeen, notSeen, notSeenSigs: globalThis.__missing || [],
  appearDelaySec: Object.fromEntries(Object.entries(appear).map(([k, v]) => [k, stats(v)])),
  liquidityFirstSec: stats(chainDelay), liveVolumeFirstSec: stats(liveDelay), anyVolumeFirstSec: stats(volDelay),
  liveCoverageWithin30s: launched.length - notSeen ? Math.round((100 * liveWithin30) / (launched.length - notSeen)) : null,
  tradeCompleteness: { ...tx, pct: tx.chainTrades ? +((100 * tx.matched) / tx.chainTrades).toFixed(2) : null },
  bandwidthKBps: +(kb / SECONDS).toFixed(1),
  snapshotMs: stats(snapMs), heapMB: perf.heapMB,
  live: L, fill: lastStatus?.fill, checks: lastStatus?.checks,
};
const f = (x) => (x == null ? '—' : `وسيط ${x.median.toFixed(1)}ث · 90% خلال ${x.p90.toFixed(1)}ث · أقصى ${x.max.toFixed(1)}ث · خلال 2ث: ${x.le2s}% · خلال 5ث: ${x.le5s}% (عدد ${x.n})`);
const srcName = { live: 'بث سولانا', pp: 'PumpPortal', chain: 'فحص البلوكتشين', backfill: 'قبل الفتح' };
const md = [
  `# قياس الريل تايم والجودة — ${r.ranAt}`,
  `الصفحة: ${TARGET} · مدة القياس: ${SECONDS} ث · من كروم على سيرفر GitHub`,
  `- إطلاقات على البلوكتشين خلال القياس: **${r.launchedInWindow}** · ظهرت في الصفحة: **${r.appeared}**`,
  `- زمن ظهور العملة بعد إطلاقها: ${f(r.appearDelaySec.all)}`,
  ...Object.entries(r.appearDelaySec).filter(([k]) => k !== 'all').map(([k, v]) => `  - أول ظهور عن طريق ${srcName[k] || k}: ${f(v)}`),
  `- أول سيولة حقيقية من البلوكتشين: ${f(r.liquidityFirstSec)}`,
  `- أول فوليوم وصفقات ومشترين من صفقات البلوكتشين (سجل كامل منذ الإطلاق): ${f(r.liveVolumeFirstSec)}`,
  `- العملات الجديدة التي اكتمل سجل صفقاتها خلال 30ث: ${r.liveCoverageWithin30s ?? '—'}%`,
  `- اكتمال الصفقات (عينة ${tx.coins} عملة، آخر 5 دقائق): **${tx.matched} من ${tx.chainTrades}** صفقة على البلوكتشين موجودة في الصفحة (${r.tradeCompleteness.pct ?? '—'}%) · ناقصة: ${tx.missing} · زائدة: ${tx.extra}`,
  `- استهلاك البيانات للبث: ${r.bandwidthKBps} KB/ث · زمن حساب الجدول كل ثانية: وسيط ${r.snapshotMs?.median.toFixed(1)}ms (أقصى ${r.snapshotMs?.max.toFixed(1)}ms) · ذاكرة ${r.heapMB ?? '—'}MB`,
  `- حالة البث: الإطلاقات ${L.creates?.status}/${L.creates2?.status} (إعادة اتصال ${L.creates?.reconnects}/${L.creates2?.reconnects}) · المنحنيات ${L.curves?.status} (إعادة اتصال ${L.curves?.reconnects}) · الصفقات ${L.trades?.live}/${L.trades?.shards} اتصال، ${L.trades?.subs} اشتراك (إعادة إرسال ${L.trades?.stale}, نقل ${L.trades?.moved}, إعادة اتصال ${L.trades?.reconnects}) · جلب ما فات: ${JSON.stringify(r.fill)} · صفقات فاتت واستُردت: ${r.checks?.missed ?? 0}`,
  pageErrors.length ? `- أخطاء الصفحة: ${pageErrors.slice(0, 3).join(' | ')}` : '- أخطاء الصفحة: لا يوجد',
  `ملاحظة: وقت البلوك في سولانا بدقة ثانية واحدة.`,
].join('\n');
await writeFile('verify/latency.json', JSON.stringify(r, null, 2));
await writeFile('verify/latency.md', md + '\n');
console.log(md);
process.exit(0);
