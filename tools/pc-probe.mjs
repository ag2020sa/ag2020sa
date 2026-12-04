// فحص الاشتراك لكل عملة على العقدة العامة المجانية من داخل المتصفح:
//  1) كم اشتراك يقبل الاتصال الواحد؟ (حد الاتصال)
//  2) هل تصل صفقات كل عملة مشترَك فيها؟ نقارن كل تغيّر في احتياطي منحناها (بث المنحنيات = الحقيقة) بإشعار سجلاتها.
//  3) processed مقابل confirmed، وعدد الاتصالات الممكن فتحها.

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';
import { b58encode } from '../src/util/bytes.js';

const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const SECONDS = Number(process.env.TEST_SECONDS || 150);
const CURVE_DISC_B58 = b58encode(Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]));

async function probe({ CURVE_DISC_B58, SECONDS, CONNS, PER, CAP_N }) {
  const URL_ = 'wss://solana-rpc.publicnode.com';
  const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
  const T0 = Date.now();
  const sec = () => +((Date.now() - T0) / 1000).toFixed(1);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = [];
  const L = (...a) => { if (log.length < 300) log.push(sec() + 's ' + a.join(' ')); };
  const conns = [];
  const updates = new Map(); // curve -> [{slot, sol, at}]
  const lastSol = new Map();
  const notes = new Map();   // curve -> Map(slot -> {ok, conn})

  function mk(name) {
    const c = { name, id: 1, reqs: new Map(), subs: new Map(), opened: false, closes: [], bytes: 0, notes: 0, sent: 0, acked: 0, err: 0, ackMs: [] };
    c.ws = new WebSocket(URL_);
    conns.push(c);
    c.ready = new Promise((r) => { c.ws.onopen = () => { c.opened = true; r(); }; c.ws.onerror = () => r(); setTimeout(r, 10000); });
    c.ws.onclose = (e) => { c.closes.push({ atSec: sec(), code: e.code }); L(name, 'closed', e.code); };
    c.ws.onmessage = (ev) => {
      c.bytes += ev.data.length;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id != null && c.reqs.has(m.id)) {
        const r = c.reqs.get(m.id); c.reqs.delete(m.id);
        if (m.error) { c.err++; r.resp = 'ERR ' + JSON.stringify(m.error).slice(0, 120); L(name, 'sub error', r.resp); return; }
        c.acked++; c.ackMs.push(Date.now() - r.sentMs); r.resp = 'ok'; r.ackAt = Date.now(); c.subs.set(m.result, r);
        return;
      }
      if (m.params) {
        const r = c.subs.get(m.params.subscription);
        if (!r) return;
        c.notes++;
        try { r.onNote?.(m.params.result); } catch {}
      }
    };
    c.sub = (method, params, onNote, meta = {}) => {
      const id = c.id++;
      const r = { method, sentMs: Date.now(), resp: null, onNote, ...meta };
      c.reqs.set(id, r); c.sent++;
      if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); else r.resp = 'not sent';
      return r;
    };
    return c;
  }

  // الحقيقة: كل تغيّر في احتياطي أي منحنى
  const CUR = mk('CUR'); await CUR.ready;
  CUR.sub('programSubscribe', [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }], (res) => {
    const v = res.value; const slot = res.context?.slot;
    const b = Uint8Array.from(atob(v.account.data[0]), (ch) => ch.charCodeAt(0));
    if (b.length < 41) return;
    const sol = Number(new DataView(b.buffer).getBigUint64(32, true));
    const prev = lastSol.get(v.pubkey); lastSol.set(v.pubkey, sol);
    if (prev == null || prev === sol) return;
    let a = updates.get(v.pubkey); if (!a) updates.set(v.pubkey, (a = []));
    a.push({ slot, sol, at: Date.now() });
  });
  await sleep(20000); // نجمع منحنيات نشطة
  const ranked = [...updates.entries()].sort((a, b) => b[1].length - a[1].length).map(([k]) => k);
  L('active curves after 20s', ranked.length);
  const onLogs = (curve, conn) => (res) => {
    const v = res.value; const slot = res.context?.slot;
    let m = notes.get(curve); if (!m) notes.set(curve, (m = new Map()));
    if (!m.has(slot) || !v.err) m.set(slot, { ok: !v.err, conn });
  };

  // (1) حد الاتصال الواحد: CAP_N اشتراك متتالي على اتصال واحد
  const CAP = mk('CAP'); await CAP.ready;
  const capReqs = [];
  for (let i = 0; i < CAP_N && i < ranked.length; i++) { capReqs.push(CAP.sub('logsSubscribe', [{ mentions: [ranked[i]] }, { commitment: 'processed' }], onLogs(ranked[i], 'CAP'), { curve: ranked[i], idx: i })); await sleep(60); }

  // (2) التسليم: CONNS اتصال × PER عملة (نصفها processed ونصفها confirmed)، عملات مختلفة عن اختبار الحد
  const pool = ranked.slice(CAP_N);
  const assigned = [];
  let k = 0;
  for (let i = 0; i < CONNS; i++) {
    const c = mk('P' + i); await c.ready;
    const commitment = i % 2 ? 'confirmed' : 'processed';
    c.commitment = commitment;
    for (let j = 0; j < PER && k < pool.length; j++, k++) {
      const curve = pool[k];
      const r = c.sub('logsSubscribe', [{ mentions: [curve] }, { commitment }], onLogs(curve, c.name), { curve });
      assigned.push({ curve, conn: c, r });
      await sleep(120);
    }
  }
  L('subscribed', assigned.length, 'curves on', CONNS, 'conns');
  const tStart = Date.now();
  while (Date.now() - T0 < SECONDS * 1000) await sleep(1000);
  const tEnd = Date.now() - 20000; // نستثني آخر 20 ثانية (تأخر التسليم)

  // المطابقة: كل تغيّر في احتياطي منحنى بعد تأكيد اشتراكه، هل وصل إشعار سجلاته بنفس البلوك؟
  const per = new Map();
  for (const a of [...assigned, ...capReqs.map((r) => ({ curve: r.curve, conn: CAP, r }))]) {
    const name = a.conn.name;
    let s = per.get(name); if (!s) per.set(name, (s = { conn: name, commitment: a.conn.commitment || 'processed', subs: 0, acked: 0, expected: 0, got: 0, coinsWithAll: 0, coinsWithNone: 0, coinsActive: 0 }));
    s.subs++;
    if (a.r.resp !== 'ok') continue;
    s.acked++;
    const ups = (updates.get(a.curve) || []).filter((u) => u.at >= a.r.ackAt + 1000 && u.at <= tEnd);
    if (!ups.length) continue;
    s.coinsActive++;
    const m = notes.get(a.curve) || new Map();
    let got = 0;
    for (const u of ups) if (m.get(u.slot)?.ok) got++;
    s.expected += ups.length; s.got += got;
    if (got === ups.length) s.coinsWithAll++; if (got === 0) s.coinsWithNone++;
  }
  const capAckIdx = capReqs.map((r, i) => (r.resp === 'ok' ? i : null)).filter((x) => x != null);
  for (const c of conns) try { c.ws.close(); } catch {}
  return {
    seconds: sec(), activeCurves: ranked.length,
    cap: { sent: capReqs.length, acked: capReqs.filter((r) => r.resp === 'ok').length, errors: capReqs.filter((r) => r.resp && r.resp !== 'ok').length, firstNoAck: capReqs.findIndex((r) => r.resp !== 'ok'), lastAckIdx: capAckIdx.at(-1) ?? null },
    delivery: [...per.values()].map((s) => ({ ...s, pct: s.expected ? +(100 * s.got / s.expected).toFixed(1) : null })),
    conns: conns.map((c) => ({ name: c.name, opened: c.opened, closes: c.closes, sent: c.sent, acked: c.acked, err: c.err, notes: c.notes, kb: +(c.bytes / 1024).toFixed(1),
      ackMedMs: c.ackMs.length ? c.ackMs.sort((a, b) => a - b)[Math.floor(c.ackMs.length / 2)] : null, ackMaxMs: c.ackMs.length ? Math.max(...c.ackMs) : null })),
    log,
  };
}

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(TARGET + '?pc=' + Date.now(), { waitUntil: 'load' });
const r = await page.evaluate(probe, { CURVE_DISC_B58, SECONDS, CONNS: 10, PER: 20, CAP_N: 60 });
await browser.close();
const tot = r.delivery.filter((d) => d.conn !== 'CAP').reduce((a, d) => ({ e: a.e + d.expected, g: a.g + d.got }), { e: 0, g: 0 });
const md = [
  `# فحص الاشتراك لكل عملة على العقدة العامة — ${new Date().toISOString()}`,
  `مدة ${r.seconds}ث · منحنيات نشطة ${r.activeCurves}`,
  `- حد الاتصال الواحد: أُرسل ${r.cap.sent} · قُبل ${r.cap.acked} · رُفض ${r.cap.errors} · أول اشتراك بلا تأكيد رقم ${r.cap.firstNoAck} · آخر مقبول رقم ${r.cap.lastAckIdx}`,
  `- التسليم الإجمالي (10 اتصالات × 20 عملة): ${tot.g}/${tot.e} = ${tot.e ? (100 * tot.g / tot.e).toFixed(1) : '—'}%`,
  '| الاتصال | الالتزام | اشتراكات | مؤكدة | متوقع | وصل | % | عملات كاملة | عملات صفر |', '|---|---|---|---|---|---|---|---|---|',
  ...r.delivery.map((d) => `| ${d.conn} | ${d.commitment} | ${d.subs} | ${d.acked} | ${d.expected} | ${d.got} | ${d.pct ?? '—'} | ${d.coinsWithAll}/${d.coinsActive} | ${d.coinsWithNone} |`),
  `- الاتصالات: ${r.conns.map((c) => `${c.name}:${c.opened ? 'مفتوح' : 'فشل'} ${c.acked}/${c.sent} ack(med ${c.ackMedMs}ms, max ${c.ackMaxMs}ms) notes ${c.notes} ${c.kb}KB${c.closes.length ? ' أُغلق ' + c.closes.map((x) => x.code + '@' + x.atSec).join(',') : ''}`).join(' · ')}`,
  '```', ...r.log, '```',
].join('\n');
await writeFile('verify/pc-probe.json', JSON.stringify(r, null, 2));
await writeFile('verify/pc-probe.md', md + '\n');
console.log(md);
process.exit(0);
