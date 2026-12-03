// قياس "الريل تايم": كم ثانية بين إطلاق العملة على البلوكتشين وظهورها في الصفحة المنشورة؟
// يفتح الصفحة في كروم، ويسجل لحظة أول ظهور لكل عملة، ثم يقارنها بوقت البلوك من البلوكتشين.

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';

const SECONDS = Number(process.env.TEST_SECONDS || 180);
const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params) {
  for (const url of ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com']) {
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
  const within = (x) => Math.round((100 * a.filter((v) => v <= x).length) / a.length);
  return { n: a.length, median: q(0.5), p75: q(0.75), p90: q(0.9), max: s[s.length - 1], le3s: within(3), le5s: within(5), le10s: within(10), le20s: within(20) };
};

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(TARGET + '?t=' + Date.now(), { waitUntil: 'load' });
await page.waitForFunction(() => window.MI && window.MI.snapshot, null, { timeout: 30_000 });
const openedAt = Date.now();
console.log('page opened', TARGET);

const first = new Map(), firstDex = new Map(), firstChain = new Map();
while (Date.now() - openedAt < SECONDS * 1000) {
  const rows = await page.evaluate(() => window.MI.snapshot().rows.map((r) => ({ mint: r.mint, sig: r.sig, source: r.source, name: r.name, dexAt: r.m.dexAt, chainAt: r.m.chainAt })));
  const now = Date.now();
  for (const r of rows) {
    if (!first.has(r.mint)) first.set(r.mint, { seenAt: now, sig: r.sig, source: r.source, name: r.name });
    if (r.dexAt && !firstDex.has(r.mint)) firstDex.set(r.mint, r.dexAt);
    if (r.chainAt && !firstChain.has(r.mint)) firstChain.set(r.mint, r.chainAt);
  }
  await sleep(500);
}
const endAt = Date.now();
await page.screenshot({ path: 'verify/latency.png' }).catch(() => {});
await browser.close();

// أوقات البلوك لكل إطلاق في نفس الفترة
const sigs = (await rpc('getSignaturesForAddress', [MINT_AUTH, { limit: 1000 }])) || [];
const blockTime = new Map(sigs.filter((s) => !s.err && s.blockTime).map((s) => [s.signature, s.blockTime * 1000]));
// الإطلاقات بعد فتح الصفحة بـ 5 ث وقبل النهاية بـ 30 ث (حتى يكون لها وقت للظهور)
const launched = sigs.filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= openedAt + 5000 && s.blockTime * 1000 <= endAt - 30_000);
const bySig = new Map([...first.entries()].filter(([, v]) => v.sig).map(([mint, v]) => [v.sig, { mint, ...v }]));

const appear = { all: [], pp: [], chain: [] }, dexDelay = [], chainDelay = [];
let notSeen = 0;
for (const s of launched) {
  const c = bySig.get(s.signature);
  if (!c) { notSeen++; continue; }
  const d = (c.seenAt - s.blockTime * 1000) / 1000;
  appear.all.push(d); (appear[c.source] || (appear[c.source] = [])).push(d);
  if (firstDex.has(c.mint)) dexDelay.push((firstDex.get(c.mint) - s.blockTime * 1000) / 1000);
  if (firstChain.has(c.mint)) chainDelay.push((firstChain.get(c.mint) - s.blockTime * 1000) / 1000);
}

const r = {
  ranAt: new Date(openedAt).toISOString(), seconds: SECONDS, target: TARGET,
  launchedInWindow: launched.length, appeared: launched.length - notSeen, notSeen,
  appearDelaySec: { all: stats(appear.all), viaPumpPortal: stats(appear.pp), viaChain: stats(appear.chain) },
  liquidityFirstReadSec: stats(chainDelay), volumeDataFirstSec: stats(dexDelay),
};
const f = (x) => (x == null ? '—' : `وسيط ${x.median.toFixed(1)}ث · 90% خلال ${x.p90.toFixed(1)}ث · أقصى ${x.max.toFixed(1)}ث · خلال 5ث: ${x.le5s}% · خلال 10ث: ${x.le10s}% (عدد ${x.n})`);
const md = [
  `# قياس الريل تايم — ${r.ranAt}`,
  `الصفحة: ${TARGET} · مدة القياس: ${SECONDS} ث`,
  `- إطلاقات على البلوكتشين خلال القياس: **${r.launchedInWindow}** · ظهرت في الصفحة: **${r.appeared}**`,
  `- زمن ظهور العملة في الصفحة بعد إطلاقها: ${f(r.appearDelaySec.all)}`,
  `  - عن طريق بث PumpPortal: ${f(r.appearDelaySec.viaPumpPortal)}`,
  `  - عن طريق فحص البلوكتشين: ${f(r.appearDelaySec.viaChain)}`,
  `- أول قراءة للسيولة الحقيقية من البلوكتشين: ${f(r.liquidityFirstReadSec)}`,
  `- أول بيانات فوليوم وصفقات (DexScreener): ${f(r.volumeDataFirstSec)}`,
  `ملاحظة: وقت البلوك في سولانا بدقة ثانية واحدة، والجدول المرئي يتحدث كل ثانيتين.`,
].join('\n');
await mkdir('verify', { recursive: true });
await writeFile('verify/latency.json', JSON.stringify(r, null, 2));
await writeFile('verify/latency.md', md + '\n');
console.log(md);
