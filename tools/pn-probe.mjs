// فحص مركّز لبث publicnode من المتصفح: لماذا لا يرد على اشتراك صفقات العملة الواحدة؟
// يجرب الاشتراك على عدة اتصالات وبصيغ مختلفة، ويقيس حد اشتراكات الحسابات (accountSubscribe).

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';
import { b58encode } from '../src/util/bytes.js';

const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const CURVE_DISC_B58 = b58encode(Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]));

async function pnProbe({ decodeUrl, CURVE_DISC_B58 }) {
  const { decodeLogs } = await import(decodeUrl);
  const URL_ = 'wss://solana-rpc.publicnode.com';
  const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
  const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
  const T0 = Date.now();
  const sec = () => +((Date.now() - T0) / 1000).toFixed(1);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = [];
  const L = (...a) => { if (log.length < 400) log.push(sec() + 's ' + a.join(' ')); };
  const created = [];
  const active = new Map();
  const reqs = [];
  const conns = [];

  function mk(name) {
    const c = { name, id: 1, reqs: new Map(), subs: new Map(), opened: false, closes: [], bytes: 0 };
    c.ws = new WebSocket(URL_);
    conns.push(c);
    c.ready = new Promise((r) => { c.ws.onopen = () => { c.opened = true; r(); }; setTimeout(r, 8000); });
    c.ws.onclose = (e) => { c.closes.push({ atSec: sec(), code: e.code }); L(name, 'closed', e.code); };
    c.ws.onmessage = (ev) => {
      c.bytes += ev.data.length;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id != null && c.reqs.has(m.id)) {
        const r = c.reqs.get(m.id); c.reqs.delete(m.id);
        r.respAt = sec(); r.resp = m.error ? 'ERR ' + JSON.stringify(m.error).slice(0, 160) : 'ok';
        if (!m.error) c.subs.set(m.result, r);
        if (r.group !== 'H') L(name, 'resp', r.tag, r.resp);
        return;
      }
      if (m.params) {
        const r = c.subs.get(m.params.subscription);
        if (r) { r.notes++; r.bytes += ev.data.length; if (r.onNote) try { r.onNote(m.params.result); } catch {} }
      } else L(name, 'other', ev.data.slice(0, 200));
    };
    c.sub = (method, params, tag, onNote, group) => {
      const id = c.id++;
      const r = { conn: name, tag, method, sentAt: sec(), respAt: null, resp: null, notes: 0, bytes: 0, onNote, group };
      c.reqs.set(id, r); reqs.push(r);
      if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); else r.resp = 'not sent (state ' + c.ws.readyState + ')';
      return r;
    };
    return c;
  }

  const A = mk('A'); await A.ready;
  A.sub('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'confirmed' }], 'A1 creates (confirmed)', (res) => {
    const v = res.value; if (v.err) return;
    const ce = decodeLogs(v.logs).find((e) => e.type === 'CreateEvent');
    if (ce) created.push({ curve: ce.curve, mint: ce.mint, at: sec() });
  });
  const P = mk('P'); await P.ready;
  P.sub('programSubscribe', [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }], 'P1 all curves', (res) => {
    const k = res.value.pubkey; active.set(k, (active.get(k) || 0) + 1);
  });
  await sleep(15000);
  const hot = () => [...active.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  let h = hot();
  L('active curves seen', active.size, 'hottest counts', [...active.values()].sort((a, b) => b - a).slice(0, 5).join(','));

  const B = mk('B'); await B.ready;
  B.sub('logsSubscribe', [{ mentions: [h[0]] }, { commitment: 'processed' }], 'B1 hot curve processed');
  await sleep(6000);
  B.sub('logsSubscribe', [{ mentions: [h[1]] }, { commitment: 'confirmed' }], 'B2 hot curve confirmed');
  await sleep(6000);
  B.sub('logsSubscribe', [{ mentions: [h[2]] }], 'B3 hot curve default commitment');
  await sleep(6000);
  A.sub('logsSubscribe', [{ mentions: [h[3]] }, { commitment: 'confirmed' }], 'A2 hot curve on creates conn');
  await sleep(6000);
  const nw = created[created.length - 1];
  const D = mk('D'); await D.ready;
  if (nw) {
    D.sub('logsSubscribe', [{ mentions: [nw.curve] }, { commitment: 'confirmed' }], 'D1 newest curve');
    D.sub('logsSubscribe', [{ mentions: [nw.mint] }, { commitment: 'confirmed' }], 'D2 newest mint');
  }
  D.sub('logsSubscribe', [{ mentions: ['pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'] }, { commitment: 'confirmed' }], 'D3 PumpSwap program');
  D.sub('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'processed' }], 'D4 creates again (processed)');
  await sleep(6000);
  // نغلق A ثم نجرب اتصالاً جديداً (هل الحد لكل IP؟)
  try { A.ws.close(); } catch {}
  await sleep(4000);
  h = hot();
  const G = mk('G'); await G.ready;
  G.sub('logsSubscribe', [{ mentions: [h[4] || h[0]] }, { commitment: 'confirmed' }], 'G1 hot curve after closing A');
  // H: حد accountSubscribe
  const H = mk('H'); await H.ready;
  const keys = [...new Set([...created.map((c) => c.curve), ...hot()])].slice(0, 500);
  for (const k of keys) { H.sub('accountSubscribe', [k, { encoding: 'base64', commitment: 'processed' }], 'H acct', null, 'H'); await sleep(15); }
  await sleep(25000);
  const T = sec();
  for (const c of conns) try { c.ws.close(); } catch {}
  const hReqs = reqs.filter((r) => r.group === 'H');
  const hErr = hReqs.filter((r) => r.resp && r.resp !== 'ok');
  return {
    seconds: T, created: created.length, activeCurves: active.size,
    conns: conns.map((c) => ({ name: c.name, opened: c.opened, closes: c.closes, kb: +(c.bytes / 1024).toFixed(1) })),
    reqs: reqs.filter((r) => r.group !== 'H').map(({ conn, tag, method, sentAt, respAt, resp, notes, bytes }) => ({ conn, tag, method, sentAt, respAt, resp, notes, kb: +(bytes / 1024).toFixed(1) })),
    acctCap: { sent: hReqs.length, ok: hReqs.filter((r) => r.resp === 'ok').length, err: hErr.length, noResp: hReqs.filter((r) => !r.resp).length, firstErr: hErr[0]?.resp ?? null, firstErrIndex: hErr.length ? hReqs.indexOf(hErr[0]) : null, notes: hReqs.reduce((a, r) => a + r.notes, 0) },
    log,
  };
}

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(TARGET + '?pn=' + Date.now(), { waitUntil: 'load' });
const r = await page.evaluate(pnProbe, { decodeUrl: new URL('src/solana/decode.js', TARGET).href, CURVE_DISC_B58 });
await browser.close();
const md = [
  `# فحص publicnode المركّز — ${new Date().toISOString()}`,
  `مدة ${r.seconds}ث · إطلاقات وصلت ${r.created} · منحنيات نشطة ظهرت في programSubscribe: ${r.activeCurves}`,
  '| الاتصال | الاشتراك | أُرسل | رد | النتيجة | إشعارات | KB |', '|---|---|---|---|---|---|---|',
  ...r.reqs.map((x) => `| ${x.conn} | ${x.tag} | ${x.sentAt} | ${x.respAt ?? '—'} | ${x.resp ?? 'لا رد'} | ${x.notes} | ${x.kb} |`),
  `- حد accountSubscribe: أُرسل ${r.acctCap.sent} · مقبول ${r.acctCap.ok} · مرفوض ${r.acctCap.err} · بلا رد ${r.acctCap.noResp} · أول رفض عند رقم ${r.acctCap.firstErrIndex ?? '—'}: ${r.acctCap.firstErr ?? '—'} · إشعارات ${r.acctCap.notes}`,
  `- الاتصالات: ${r.conns.map((c) => `${c.name}:${c.opened ? 'مفتوح' : 'فشل'}${c.closes.length ? '(أُغلق ' + c.closes.map((x) => x.code + '@' + x.atSec).join(',') + ')' : ''} ${c.kb}KB`).join(' · ')}`,
  '```', ...r.log, '```',
].join('\n');
await writeFile('verify/pn-probe.json', JSON.stringify(r, null, 2));
await writeFile('verify/pn-probe.md', md + '\n');
console.log(md);
process.exit(0);
