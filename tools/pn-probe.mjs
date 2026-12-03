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

  // اختبار فرضية "كل اتصال مرتبط بعقدة خلفية": نفتح 8 اتصالات، وعلى كل واحد اشتراك إطلاقات فوراً
  const conns8 = [];
  for (let i = 0; i < 8; i++) {
    const c = mk('C' + i); await c.ready;
    c.r0 = c.sub('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'confirmed' }], 'C' + i + ' creates', (res) => {
      const v = res.value; if (v.err) return;
      const ce = decodeLogs(v.logs).find((e) => e.type === 'CreateEvent');
      if (ce && !created.some((x) => x.mint === ce.mint)) created.push({ curve: ce.curve, mint: ce.mint, at: sec() });
    });
    conns8.push(c);
    await sleep(400);
  }
  await sleep(6000);
  const good = conns8.filter((c) => c.r0.resp === 'ok'), bad = conns8.filter((c) => c.r0.resp !== 'ok');
  L('creates ack on', good.map((c) => c.name).join(',') || 'none', '| no ack on', bad.map((c) => c.name).join(',') || 'none');
  // على أول اتصال ناجح: اشتراك البرنامج + اشتراك صفقات لكل عملة جديدة لمدة 60ث
  const G1 = good[0], B1 = bad[0];
  if (G1) G1.sub('programSubscribe', [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }], G1.name + ' program curves (good conn)', (res) => { const k = res.value.pubkey; active.set(k, (active.get(k) || 0) + 1); });
  if (B1) B1.sub('programSubscribe', [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }], B1.name + ' program curves (bad conn)');
  let done = 0;
  const seenCurves = new Set();
  const t1 = Date.now();
  while (Date.now() - t1 < 60_000) {
    for (const c of created) {
      if (seenCurves.has(c.curve)) continue;
      seenCurves.add(c.curve);
      if (G1) G1.sub('logsSubscribe', [{ mentions: [c.curve] }, { commitment: 'processed' }], 'good-conn trade sub', null, 'T');
      if (B1) B1.sub('logsSubscribe', [{ mentions: [c.curve] }, { commitment: 'processed' }], 'bad-conn trade sub', null, 'U');
      done++;
    }
    await sleep(500);
  }
  // اتصال جديد مخصص للصفقات فقط
  const N = mk('N'); await N.ready;
  for (const c of created.slice(-5)) N.sub('logsSubscribe', [{ mentions: [c.curve] }, { commitment: 'processed' }], 'new-conn trade sub', null, 'V');
  const H = mk('H'); await H.ready;
  const keys = [...new Set([...created.map((c) => c.curve), ...[...active.keys()]])].slice(0, 500);
  for (const k of keys) { H.sub('accountSubscribe', [k, { encoding: 'base64', commitment: 'processed' }], 'H acct', null, 'H'); await sleep(10); }
  await sleep(15000);
  const T = sec();
  for (const c of conns) try { c.ws.close(); } catch {}
  const grp = (g) => { const a = reqs.filter((r) => r.group === g); return { sent: a.length, ok: a.filter((r) => r.resp === 'ok').length, err: a.filter((r) => r.resp && r.resp !== 'ok').length, noResp: a.filter((r) => !r.resp).length, firstErr: (a.find((r) => r.resp && r.resp !== 'ok') || {}).resp || null, notes: a.reduce((x, r) => x + r.notes, 0), kb: +(a.reduce((x, r) => x + r.bytes, 0) / 1024).toFixed(1) }; };
  const extra = { goodConnTrades: grp('T'), badConnTrades: grp('U'), newConnTrades: grp('V') };
  const hReqs = reqs.filter((r) => r.group === 'H');
  const hErr = hReqs.filter((r) => r.resp && r.resp !== 'ok');
  return {
    seconds: T, created: created.length, activeCurves: active.size,
    conns: conns.map((c) => ({ name: c.name, opened: c.opened, closes: c.closes, kb: +(c.bytes / 1024).toFixed(1) })),
    reqs: reqs.filter((r) => !r.group).map(({ conn, tag, method, sentAt, respAt, resp, notes, bytes }) => ({ conn, tag, method, sentAt, respAt, resp, notes, kb: +(bytes / 1024).toFixed(1) })),
    ...extra,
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
  `- صفقات لكل عملة على الاتصال الناجح: ${JSON.stringify(r.goodConnTrades)}`,
  `- صفقات لكل عملة على اتصال لم يرد: ${JSON.stringify(r.badConnTrades)}`,
  `- صفقات على اتصال جديد: ${JSON.stringify(r.newConnTrades)}`,
  `- حد accountSubscribe: أُرسل ${r.acctCap.sent} · مقبول ${r.acctCap.ok} · مرفوض ${r.acctCap.err} · بلا رد ${r.acctCap.noResp} · أول رفض عند رقم ${r.acctCap.firstErrIndex ?? '—'}: ${r.acctCap.firstErr ?? '—'} · إشعارات ${r.acctCap.notes}`,
  `- الاتصالات: ${r.conns.map((c) => `${c.name}:${c.opened ? 'مفتوح' : 'فشل'}${c.closes.length ? '(أُغلق ' + c.closes.map((x) => x.code + '@' + x.atSec).join(',') + ')' : ''} ${c.kb}KB`).join(' · ')}`,
  '```', ...r.log, '```',
].join('\n');
await writeFile('verify/pn-probe.json', JSON.stringify(r, null, 2));
await writeFile('verify/pn-probe.md', md + '\n');
console.log(md);
process.exit(0);
