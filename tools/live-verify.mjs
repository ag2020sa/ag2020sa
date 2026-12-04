// تحقق حي في السحابة (GitHub Actions): يفتح صفحة العملات في كروم على بيانات حقيقية،
// ثم يقارن أرقامها بمصادر مستقلة: حسابات منحنى الربط على البلوكتشين مباشرة، وDexScreener،
// وقائمة الإطلاقات من البلوكتشين لقياس الاكتمال. النتيجة تُحفظ في مجلد verify/.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readFile as readF } from 'node:fs/promises';
import { decodeLogs } from '../src/solana/decode.js';

const MINUTES = Number(process.env.VERIFY_MINUTES || 9);
const MINUTE_MS = Number(process.env.VERIFY_MINUTE_MS || 60_000); // للاختبار المحلي فقط
const MOCK = !!process.env.MOCK; // تشغيل تجريبي بلا إنترنت: مصادر محاكاة داخل الصفحة
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
const OUT = 'verify';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (r.status === 429) { await sleep(1500); continue; }
        const j = await r.json();
        if (j.error) throw new Error(j.error.message);
        return j.result;
      } catch (e) { last = e; await sleep(800); }
    }
  }
  throw last;
}

const DISC = createHash('sha256').update('account:BondingCurve').digest().subarray(0, 8);
/** يقرأ حسابات منحنى الربط مباشرة من البلوكتشين: الاحتياطي الحقيقي من SOL. */
async function curveAccounts(curves) {
  const out = new Map();
  for (let i = 0; i < curves.length; i += 100) {
    const batch = curves.slice(i, i + 100);
    const res = await rpc('getMultipleAccounts', [batch, { encoding: 'base64', commitment: 'confirmed' }]);
    res.value.forEach((acc, k) => {
      if (!acc) return;
      const b = Buffer.from(acc.data[0], 'base64');
      if (b.length < 49 || !b.subarray(0, 8).equals(DISC)) return;
      out.set(batch[k], {
        vTok: Number(b.readBigUInt64LE(8)) / 1e6, vSol: Number(b.readBigUInt64LE(16)) / 1e9,
        realTok: Number(b.readBigUInt64LE(24)) / 1e6, realSol: Number(b.readBigUInt64LE(32)) / 1e9, complete: b[48] === 1,
        len: b.length, hex: b.subarray(0, 160).toString('hex'), owner: acc.owner,
      });
    });
  }
  return out;
}

async function chainCreateSigs(sinceMs) {
  const sigs = [];
  let before;
  for (let p = 0; p < 5; p++) {
    const res = await rpc('getSignaturesForAddress', [MINT_AUTH, before ? { limit: 1000, before } : { limit: 1000 }]);
    if (!res.length) break;
    for (const s of res) if (!s.err && s.blockTime && s.blockTime * 1000 >= sinceMs) sigs.push({ sig: s.signature, t: s.blockTime * 1000 });
    if (res[res.length - 1].blockTime * 1000 < sinceMs || res.length < 1000) break;
    before = res[res.length - 1].signature;
  }
  return sigs;
}

const pct = (x) => (x * 100).toFixed(1) + '%';
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

async function main() {
  await mkdir(OUT, { recursive: true });
  const srv = spawn(process.execPath, ['tools/serve.js', '8787'], { stdio: 'inherit' });
  await sleep(1500);
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (MOCK) {
    const { readFile } = await import('node:fs/promises');
    await ctx.addInitScript({ content: await readFile('test/browser-mock.js', 'utf8') });
    await ctx.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, body: '', contentType: 'text/css' }));
    globalThis.fetch = async (u, o) => {
      const body = o?.body ? JSON.parse(o.body) : null;
      const res = body?.method === 'getMultipleAccounts' ? { value: body.params[0].map(() => null) } : body?.method === 'getSignaturesForAddress' ? [] : null;
      return new Response(JSON.stringify(body ? { jsonrpc: '2.0', id: 1, result: res } : []), { status: 200 });
    };
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => { errors.push('pageerror: ' + e.message); log('PAGEERROR', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push('console: ' + m.text()); log('CONSOLE', m.text()); } });
  page.on('requestfailed', (r) => log('REQFAILED', r.url().slice(0, 140), r.failure()?.errorText));
  page.on('response', (r) => { if (r.status() >= 400) log('HTTP', r.status(), r.url().slice(0, 140), r.headers()['content-type']); });
  // نختبر الرابط المنشور فعلاً إن وُجد، وإلا نسخة الكود المحلية من نفس الـ commit
  let target = 'http://localhost:8787/';
  const HOST = process.env.TARGET_URL === 'local' ? '' : process.env.TARGET_URL;
  if (HOST && !MOCK) {
    // ننتظر حتى ينشر GitHub Pages نفس النسخة (نقارن ملف version.json) — حتى 6 دقائق
    const want = (await readF('version.json', 'utf8').catch(() => '')).trim();
    for (let i = 0; i < 36; i++) {
      try {
        const r = await fetch(HOST.replace(/\/?$/, '/') + 'version.json?t=' + Date.now());
        const got = r.ok ? (await r.text()).trim() : `HTTP ${r.status}`;
        if (got === want) { target = HOST; break; }
        if (i % 6 === 0) log('pages not ready yet:', got.slice(0, 80));
      } catch (e) { if (i % 6 === 0) log('pages fetch error', e.message); }
      await sleep(10_000);
    }
    if (target !== HOST) errors.push('GitHub Pages did not serve this version in time: ' + HOST);
  }
  let openedAt = Date.now();
  log('target', target);
  await page.goto(target, { waitUntil: 'load' });
  const ready = async () => { try { await page.waitForFunction(() => window.MI && window.MI.snapshot, null, { timeout: 20_000 }); return true; } catch { return false; } };
  let hosting = { url: target, ok: await ready() };
  if (!hosting.ok) {
    const html = await page.content().catch(() => '');
    errors.push(`hosted page did not start (${target}); html=${html.slice(0, 200)}`);
    log('hosted page did not start, falling back to local copy of the same commit');
    target = 'http://localhost:8787/';
    openedAt = Date.now();
    await page.goto(target, { waitUntil: 'load' });
    if (!(await ready())) throw new Error('page did not start locally either: ' + errors.join(' | '));
  }
  log('page opened at', target);

  const timeline = [];
  const snap = () => page.evaluate(() => window.MI.snapshot());
  let chainAtMinus5 = null, setMinus5 = null;
  for (let m = 1; m <= MINUTES; m++) {
    await sleep(MINUTE_MS);
    const s = await snap();
    const curveRows = s.rows.filter((r) => r.m.phase === 'curve');
    timeline.push({ minute: m, coins: s.rows.length, curve: curveRows.length, amm: s.rows.length - curveRows.length,
      withDex: s.rows.filter((r) => r.m.dexAt).length, status: s.status });
    log(`min ${m}: coins=${s.rows.length} withDex=${timeline.at(-1).withDex} pp=${s.status.pumpportal} chain=${s.status.chainCreates}/${s.status.chainRecovered}`);
    if (m === MINUTES - 5) {
      // لقطة مرجعية مستقلة قبل 5 دقائق من النهاية: الاحتياطي الحقيقي على البلوكتشين لكل عملة على المنحنى
      setMinus5 = curveRows.filter((r) => r.curve && !r.mayhem).map((r) => ({ mint: r.mint, curve: r.curve }));
      try { chainAtMinus5 = await curveAccounts(setMinus5.map((x) => x.curve)); } catch (e) { errors.push('reference snapshot: ' + e.message); }
      log('reference snapshot', chainAtMinus5.size);
    }
  }

  // ===== النهاية: لقطة الصفحة + المصادر المستقلة في نفس اللحظة =====
  const final = await snap();
  const tEnd = Date.now();
  const rows = final.rows;
  const byMint = new Map(rows.map((r) => [r.mint, r]));
  const curveRows = rows.filter((r) => r.m.phase === 'curve' && r.curve && !r.mayhem && r.m.realSol != null);
  let chainNow = new Map();
  try { chainNow = await curveAccounts(curveRows.map((r) => r.curve)); } catch (e) { errors.push('curve accounts: ' + e.message); }

  // (1) السيولة الحقيقية: المشتقة من السعر في الصفحة مقابل الحساب على البلوكتشين
  const liq = [];
  for (const r of curveRows) {
    const c = chainNow.get(r.curve);
    if (!c || c.complete) continue;
    const ageDex = tEnd - (r.m.dexAt || 0);
    const chainMc = final.status.solUsd ? (c.vSol / c.vTok) * (c.supply || 1e9) * final.status.solUsd : null;
    liq.push({ mint: r.mint, name: r.name, source: r.source, liqSrc: r.m.liqSrc, chainAgeSec: r.m.chainAt ? Math.round((tEnd - r.m.chainAt) / 1000) : null,
      mcPage: r.m.mc, mcChain: chainMc, mcDex: r.m.mcDex, page: r.m.realSol, chain: c.realSol, diff: r.m.realSol - c.realSol, relErr: c.realSol > 0 ? Math.abs(r.m.realSol - c.realSol) / c.realSol : null,
      dexAgeSec: Math.round(ageDex / 1000), pageV0: r.m.V0, chainV0: c.vSol - c.realSol, pageVSol: r.m.vSol, chainVSol: c.vSol, priceSol: r.m.priceSol, chainPrice: c.vSol / c.vTok, init: r.init });
  }
  const liqErr = liq.filter((x) => x.chain > 0.5).map((x) => Math.abs(x.diff) / x.chain);

  // (2) صافي الشراء 5د: تغيّر الاحتياطي الحقيقي على البلوكتشين خلال نفس الخمس دقائق مقابل رقم الصفحة
  const net = [];
  if (chainAtMinus5) {
    for (const x of setMinus5) {
      const r = byMint.get(x.mint), a = chainAtMinus5.get(x.curve), b = chainNow.get(x.curve);
      if (!r || !a || !b || b.complete || r.m.netBuy5Sol == null) continue;
      net.push({ mint: x.mint, name: r.name, page: r.m.netBuy5Sol, chain: b.realSol - a.realSol });
    }
  }
  const netAbs = net.map((x) => Math.abs(x.page - x.chain));

  // (3) DexScreener مباشرة: القيمة السوقية وفوليوم 5د وعدد الصفقات
  const dexSample = rows.filter((r) => r.m.dexAt).slice(0, 90);
  const dex = [];
  for (let i = 0; i < dexSample.length; i += 30) {
    const batch = dexSample.slice(i, i + 30);
    try {
      const arr = await (await fetch('https://api.dexscreener.com/tokens/v1/solana/' + batch.map((r) => r.mint).join(','))).json();
      for (const r of batch) {
        const p = arr.find((x) => x.baseToken?.address === r.mint && (x.dexId === 'pumpfun' || x.dexId === 'pumpswap'));
        if (!p) continue;
        dex.push({ mint: r.mint, mcPage: r.m.mc, mcDex: p.marketCap ?? p.fdv, vol5Page: r.m.vol5, vol5Dex: p.volume?.m5 ?? 0,
          txPage: r.m.txs5, txDex: (p.txns?.m5?.buys || 0) + (p.txns?.m5?.sells || 0), dexAgeSec: Math.round((tEnd - r.m.dexAt) / 1000) });
      }
    } catch (e) { errors.push('dex verify: ' + e.message); }
  }
  const mcErr = dex.filter((d) => d.mcDex > 0).map((d) => Math.abs(d.mcPage - d.mcDex) / d.mcDex);

  // (4) الاكتمال: كل إطلاق على البلوكتشين منذ فتح الصفحة (عدا آخر 45 ثانية) هل وصل للصفحة؟
  let chainSigs = [];
  try { chainSigs = (await chainCreateSigs(openedAt)).filter((s) => s.t <= tEnd - 45_000); } catch (e) { errors.push('chain sigs: ' + e.message); }
  const pageSigs = new Set(rows.map((r) => r.sig).filter(Boolean));
  const missing = chainSigs.filter((s) => !pageSigs.has(s.sig));
  const bySource = rows.reduce((a, r) => ((a[r.source] = (a[r.source] || 0) + 1), a), {});

  // تشخيص: أي طرق RPC يقبلها المزود العام من داخل المتصفح؟
  let rpcProbe = null;
  try {
    const keys = rows.filter((r) => r.curve).slice(0, 100).map((r) => r.curve);
    rpcProbe = await page.evaluate(async (keys) => {
      const urls = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
      const tries = [['getMultipleAccounts', [keys.slice(0, 100), { encoding: 'base64' }]], ['getMultipleAccounts', [keys.slice(0, 20), { encoding: 'base64' }]],
        ['getMultipleAccounts', [keys.slice(0, 5), { encoding: 'base64' }]], ['getAccountInfo', [keys[0], { encoding: 'base64' }]], ['getSignaturesForAddress', [keys[0], { limit: 1 }]]];
      const out = [];
      for (const u of urls) for (const [m, p] of tries) {
        try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }) });
          const t = await r.text(); out.push({ u: u.slice(8, 30), m, n: Array.isArray(p[0]) ? p[0].length : 1, status: r.status, body: t.slice(0, 120) }); }
        catch (e) { out.push({ u: u.slice(8, 30), m, n: Array.isArray(p[0]) ? p[0].length : 1, err: String(e).slice(0, 80) }); }
      }
      return out;
    }, keys);
  } catch (e) { rpcProbe = String(e); }

  // تشخيص: لماذا لم تصل بعض الإطلاقات؟ نفك أول 8 منها من البلوكتشين
  const missingDecoded = [];
  for (const m of missing.slice(0, 8)) {
    try {
      const tx = await rpc('getTransaction', [m.sig, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
      const logs = tx?.meta?.logMessages || [];
      const evs = decodeLogs(logs);
      const c = evs.find((e) => e.type === 'CreateEvent');
      missingDecoded.push({ sig: m.sig.slice(0, 16), ix: logs.filter((l) => /Instruction: /.test(l)).map((l) => l.replace(/^Program log: Instruction: /, '')).slice(0, 6),
        events: evs.map((e) => e.type), create: c ? { mint: c.mint, name: c.name, symbol: c.symbol, mayhem: c.mayhem, vSol: c.vSol, vTok: c.vTok, supply: c.supply, tokenProgram: c.tokenProgram } : null,
        programs: [...new Set(logs.filter((l) => / invoke \[1\]/.test(l)).map((l) => l.split(' ')[1]))] });
    } catch (e) { missingDecoded.push({ sig: m.sig.slice(0, 16), err: e.message }); }
  }
  // تشخيص: حسابات منحنى غير متسقة مع الافتراض القياسي (vSol − 30 = realSol)
  const curveOdd = [];
  for (const r of curveRows) {
    const c = chainNow.get(r.curve);
    if (c && Math.abs(c.vSol - 30 - c.realSol) > 0.01 && curveOdd.length < 6) curveOdd.push({ mint: r.mint, name: r.name, init: r.init, phase: r.m.phase, chain: c });
  }

  // (5) بث الصفقات من برنامج pump.fun كله: هل تصل كل صفقات العملات المغطاة؟ مقارنة بتواقيع منحنياتها على البلوكتشين
  const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
  const upSec = Math.max(1, (tEnd - openedAt) / 1000);
  let pumpRate = null;
  try {
    const ps = await rpc('getSignaturesForAddress', [PUMP, { limit: 1000 }]);
    const ts = ps.filter((x) => x.blockTime).map((x) => x.blockTime);
    if (ts.length > 10) pumpRate = { sigs: ps.length, failed: ps.filter((x) => x.err).length, perSec: ps.length / Math.max(1, Math.max(...ts) - Math.min(...ts)) };
  } catch (e) { errors.push('pump rate: ' + e.message); }
  const tstat = final.status.live?.trades || null;
  const stream = { trades: tstat, tradeStream: final.status.tradeStream, checks: final.status.checks, fill: final.status.fill,
    notesPerSec: tstat ? tstat.notes / upSec : null, txPerSec: tstat ? tstat.tx / upSec : null, kbPerSec: tstat ? tstat.kb / upSec : null, pumpChain: pumpRate };
  const act = rows.filter((r) => r.m.phase === 'curve' && r.curve && (r.m.txs5 || 0) >= 2).sort((a, b) => (b.m.txs5 || 0) - (a.m.txs5 || 0)).slice(0, 30);
  const winFrom = tEnd - 6 * 60_000, winTo = tEnd - 25_000;
  const tradeComp = [], missDetail = [];
  for (const r of act) {
    const pt = await page.evaluate((m) => window.MI.trades(m), r.mint);
    if (!pt || pt.cov == null) { tradeComp.push({ mint: r.mint, name: r.name, cov: null }); continue; }
    const from = Math.max(winFrom, pt.cov + 3000);
    let sigs; try { sigs = await rpc('getSignaturesForAddress', [r.curve, { limit: 1000 }]); } catch (e) { errors.push('curve sigs: ' + e.message); continue; }
    const chainS = sigs.filter((x) => !x.err && x.blockTime && x.blockTime * 1000 >= from && x.blockTime * 1000 <= winTo);
    const pageSigs = new Set(pt.list.map((x) => x[0]));
    const miss = chainS.filter((x) => !pageSigs.has(x.signature));
    tradeComp.push({ mint: r.mint, name: r.name, chainTx: chainS.length, missing: miss.length, hold: pt.hold, txs5: r.m.txs5, vol5: r.m.vol5, org5: r.m.orgVol5, orgPct: r.m.orgPct, volSrc: r.m.volSrc });
    for (const x of miss.slice(0, 2)) {
      if (missDetail.length >= 14) break;
      try {
        const tx = await rpc('getTransaction', [x.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
        const logs = tx?.meta?.logMessages || [];
        const evs = decodeLogs(logs);
        missDetail.push({ sig: x.signature.slice(0, 20), coin: r.name, slot: tx?.slot, ix: logs.filter((l) => /Instruction: /.test(l)).map((l) => l.replace(/^Program log: Instruction: /, '')).slice(0, 6),
          events: evs.map((e) => e.type + (e.mint && e.mint !== r.mint ? '(other)' : '')), dataDiscs: logs.filter((l) => l.startsWith('Program data: ')).map((l) => Buffer.from(l.slice(14), 'base64').subarray(0, 8).toString('hex')),
          truncated: logs.some((l) => /truncated/i.test(l)), top: [...new Set(logs.filter((l) => / invoke \[1\]/.test(l)).map((l) => l.split(' ')[1]))] });
      } catch (e) { missDetail.push({ sig: x.signature.slice(0, 20), err: e.message }); }
    }
  }
  const tcTot = tradeComp.reduce((a, x) => a + (x.chainTx || 0), 0), tcMiss = tradeComp.reduce((a, x) => a + (x.missing || 0), 0);

  // (6) الفوليوم الحقيقي: كم عملة لها رقم، وكم نسبته من الكلي، وأي القواعد استبعدت أكثر
  const cr = rows.filter((r) => r.m.phase === 'curve');
  const withOrg = cr.filter((r) => r.m.orgVol5 != null);
  const byWhy = cr.reduce((a, r) => { const k = r.m.orgVol5 != null ? (r.m.orgApprox ? 'approx' : 'value') : (r.m.orgWhy || 'none'); a[k] = (a[k] || 0) + 1; return a; }, {});
  const sumSol = withOrg.reduce((a, r) => a + (r.m.org?.sol || 0), 0), sumOrg = withOrg.reduce((a, r) => a + (r.m.org?.orgSol || 0), 0);
  const ruleSol = {};
  for (const r of withOrg) for (const [k, v] of Object.entries(r.m.org?.byRule || {})) ruleSol[k] = (ruleSol[k] || 0) + v;
  const realVol = { curveCoins: cr.length, states: byWhy, totalSol5: sumSol, organicSol5: sumOrg, organicShare: sumSol ? sumOrg / sumSol : null,
    excludedByRuleSol: Object.fromEntries(Object.entries(ruleSol).sort((a, b) => b[1] - a[1])),
    top: withOrg.sort((a, b) => (b.m.vol5 || 0) - (a.m.vol5 || 0)).slice(0, 15).map((r) => ({ name: r.name, ageMin: Math.round((tEnd - r.createdAt) / 60000), vol5: Math.round(r.m.vol5 || 0), org5: Math.round(r.m.orgVol5 || 0), pct: r.m.orgPct != null ? Math.round(r.m.orgPct * 100) : null, chg: r.m.orgChg,
      rules: Object.entries(r.m.org?.byRule || {}).filter((e) => e[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => k + ':' + v.toFixed(2)) })) };
  log('STREAM', JSON.stringify({ notesPerSec: stream.notesPerSec, txPerSec: stream.txPerSec, kbPerSec: stream.kbPerSec, pumpChain: pumpRate, checks: stream.checks, fill: stream.fill, tradeStream: stream.tradeStream }));
  log('TRADES vs CHAIN', tcTot, 'missing', tcMiss);
  log('REALVOL', JSON.stringify({ states: byWhy, share: realVol.organicShare, rules: realVol.excludedByRuleSol }));

  // لقطات الشاشة
  await page.screenshot({ path: `${OUT}/desktop.png` });
  const first = await page.$('#rows tr');
  if (first) { await first.click(); await sleep(2500); await page.screenshot({ path: `${OUT}/detail.png` }); }
  const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await mob.goto(target); await sleep(MOCK ? 4000 : 20_000);
  await mob.screenshot({ path: `${OUT}/mobile.png` });

  const report = {
    ranAt: new Date().toISOString(), minutes: MINUTES, target, hosting, errors,
    coins: { total: rows.length, curve: rows.filter((r) => r.m.phase === 'curve').length, amm: rows.filter((r) => r.m.phase === 'amm').length, bySource,
      withDexData: rows.filter((r) => r.m.dexAt).length, withUniqueBuyers: rows.filter((r) => r.m.uniqueBuyers5 != null).length },
    completeness: { chainCreatesSinceOpen: chainSigs.length, receivedByPage: chainSigs.length - missing.length, missing: missing.slice(0, 20) },
    realLiquidityWorst: liq.filter((x) => x.chain > 0.5).sort((a, b) => (b.relErr || 0) - (a.relErr || 0)).slice(0, 12),
    realLiquidityBySrc: ['chain', 'derived'].map((k) => { const e = liq.filter((x) => x.liqSrc === k && x.chain > 0.5).map((x) => x.relErr); return { liqSrc: k, n: e.length, median: median(e), within2: e.filter((v) => v <= 0.02).length }; }),
    mcVsChain: (() => { const e = liq.filter((x) => x.mcChain > 0 && x.mcPage > 0).map((x) => Math.abs(x.mcPage - x.mcChain) / x.mcChain); return { n: e.length, median: median(e), within2: e.filter((v) => v <= 0.02).length }; })(),
    dexVsChainMc: (() => { const e = liq.filter((x) => x.mcChain > 0 && x.mcDex > 0).map((x) => Math.abs(x.mcDex - x.mcChain) / x.mcChain); return { n: e.length, median: median(e), within2: e.filter((v) => v <= 0.02).length, over20pct: e.filter((v) => v > 0.2).length }; })(),
    realLiquidity: { pageUnknown: rows.filter((r) => r.m.phase === 'curve' && !r.mayhem && r.m.realSol == null).length, compared: liq.length, comparedOver0_5Sol: liqErr.length, medianRelErr: median(liqErr), within2pct: liqErr.filter((e) => e <= 0.02).length, within10pct: liqErr.filter((e) => e <= 0.10).length, sample: liq.slice(0, 15) },
    netBuy5: { compared: net.length, medianAbsErrSol: median(netAbs), within0_25Sol: netAbs.filter((e) => e <= 0.25).length, sample: net.slice(0, 15) },
    dexscreener: { compared: dex.length, mcMedianRelErr: median(mcErr), sample: dex.slice(0, 10) },
    diagnostics: { rpcProbe, errorKinds: errors.reduce((a, e) => { const k = e.replace(/https?:\/\/[^ ']+/g, 'URL').slice(0, 90); a[k] = (a[k] || 0) + 1; return a; }, {}), ppPools: final.status.ppPools, ppOtherSample: final.status.ppOtherSample, missingDecoded, curveOdd, finalStatus: final.status },
    stream, tradeVsChain: { coins: tradeComp.length, chainTx: tcTot, missing: tcMiss, complete: tcTot ? 1 - tcMiss / tcTot : null, perCoin: tradeComp, missDetail },
    realVolume: realVol,
    timeline,
  };
  await writeFile(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  const md = [
    `# تقرير التحقق الحي — ${report.ranAt}`,
    `الرابط المختبَر: ${target} · مدة التشغيل: ${MINUTES} دقائق على بيانات حقيقية · أخطاء الصفحة: ${errors.length} (التفصيل في report.json)`,
    `## العملات`, `الإجمالي ${report.coins.total} (قبل التخرج ${report.coins.curve}، بعد التخرج ${report.coins.amm}) · حسب المصدر: ${JSON.stringify(bySource)} · ببيانات DexScreener: ${report.coins.withDexData} · بالمشترين الفريدين: ${report.coins.withUniqueBuyers}`,
    `## الاكتمال`, `إطلاقات على البلوكتشين منذ الفتح: ${chainSigs.length} · وصلت للصفحة: ${chainSigs.length - missing.length} (${chainSigs.length ? pct((chainSigs.length - missing.length) / chainSigs.length) : '—'})`,
    `## السيولة الحقيقية (الصفحة مقابل حساب المنحنى على البلوكتشين)`, `قورنت ${liq.length} عملة (منها ${liqErr.length} بسيولة أكبر من 0.5 SOL) · الخطأ النسبي الوسيط ${report.realLiquidity.medianRelErr != null ? pct(report.realLiquidity.medianRelErr) : '—'} · ضمن 2%: ${report.realLiquidity.within2pct} · ضمن 10%: ${report.realLiquidity.within10pct} · بلا ثوابت بعد: ${report.realLiquidity.pageUnknown}`,
    `## صافي الشراء 5د (الصفحة مقابل تغيّر الاحتياطي على البلوكتشين)`, `قورنت ${net.length} عملة · الفرق الوسيط ${report.netBuy5.medianAbsErrSol != null ? report.netBuy5.medianAbsErrSol.toFixed(3) + ' SOL' : '—'} · ضمن 0.25 SOL: ${report.netBuy5.within0_25Sol}`,
    `## القيمة السوقية مقابل البلوكتشين`, `قورنت ${report.mcVsChain.n} · الخطأ النسبي الوسيط ${report.mcVsChain.median != null ? pct(report.mcVsChain.median) : '—'} · ضمن 2%: ${report.mcVsChain.within2}`,
    `للمقارنة: قيمة DexScreener مقابل البلوكتشين — الخطأ الوسيط ${report.dexVsChainMc.median != null ? pct(report.dexVsChainMc.median) : '—'} · أكثر من 20%: ${report.dexVsChainMc.over20pct} من ${report.dexVsChainMc.n}`,
    `## مصادر السيولة في الصفحة`, JSON.stringify(report.realLiquidityBySrc),
    `## بث الصفقات (البرنامج كله)`, `رسائل/ث ${stream.notesPerSec?.toFixed(1)} · معاملات مفكوكة/ث ${stream.txPerSec?.toFixed(1)} · KB/ث ${stream.kbPerSec?.toFixed(1)} · معدل البرنامج على البلوكتشين/ث ${pumpRate?.perSec?.toFixed(1)} · ${JSON.stringify(stream.checks)} · ${JSON.stringify(stream.fill)}`,
    `## صفقات العملات النشطة مقابل البلوكتشين`, `${tradeComp.length} عملة · معاملات على البلوكتشين ${tcTot} · ناقصة في الصفحة ${tcMiss} (${tcTot ? pct(1 - tcMiss / tcTot) : '—'} مكتمل)`,
    `## الفوليوم الحقيقي`, `حالات الخانة: ${JSON.stringify(byWhy)} · نسبة الحقيقي من الكلي ${realVol.organicShare != null ? pct(realVol.organicShare) : '—'} · المستبعد حسب القاعدة (SOL): ${JSON.stringify(realVol.excludedByRuleSol)}`,
  ].join('\n\n');
  await writeFile(`${OUT}/report.md`, md + '\n');
  log(md);
  await browser.close();
  srv.kill();
}

main().catch((e) => { console.error(e); process.exit(1); });
