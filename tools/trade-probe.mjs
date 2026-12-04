// v2
// فحص جدوى "الفوليوم الحقيقي": هل يمكن الحصول على كل صفقة (بمحفظتها) لكل عملة جديدة لحظياً ومجاناً من المتصفح؟
// - بث الإطلاقات + اشتراك سجلات لكل عملة جديدة على حساب منحناها (publicnode)
// - نقارن في النهاية بالبلوكتشين: كل صفقة ناجحة لعينة من العملات، هل وصلت؟ وإن وصلت، هل فيها حدث TradeEvent في السجلات
//   أم أن الحدث موجود فقط في التعليمات الداخلية (emit_cpi) أو أن السجلات مقطوعة؟

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';
import { decodeLogs, decodeCpiEvent } from '../src/solana/decode.js';
import { b58decode } from '../src/util/bytes.js';
import { PUMP } from '../src/solana/programs.js';

const SECONDS = Number(process.env.TEST_SECONDS || 180);
const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/next/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageProbe({ seconds, decodeUrl, maxCoins }) {
  const { decodeLogs } = await import(decodeUrl);
  const URL_ = 'wss://solana-rpc.publicnode.com';
  const MINT_AUTH = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
  const T0 = Date.now();
  const coins = new Map(); // mint -> {curve, at, ackAt, notes, ok, withEvent, noEvent, truncated}
  const tradeSigs = {};    // sig -> {mint, at, slot, hasEvent, truncated, ix}
  const samplesNoEvent = [];
  const conns = [];
  function conn(name) {
    const c = { name, id: 1, reqs: new Map(), subs: new Map(), bytes: 0, opened: false, closes: [] };
    c.ws = new WebSocket(URL_);
    c.ready = new Promise((r) => { c.ws.onopen = () => { c.opened = true; r(); }; setTimeout(r, 8000); });
    c.ws.onclose = (e) => c.closes.push({ at: (Date.now() - T0) / 1000, code: e.code });
    c.ws.onmessage = (ev) => {
      c.bytes += ev.data.length;
      const m = JSON.parse(ev.data);
      if (m.id != null && c.reqs.has(m.id)) { const r = c.reqs.get(m.id); c.reqs.delete(m.id); if (!m.error) { c.subs.set(m.result, r); r.ackAt = Date.now(); } else r.err = m.error.message; return; }
      const r = m.params && c.subs.get(m.params.subscription);
      if (r && r.onNote) r.onNote(m.params.result);
    };
    c.sub = (method, params, r) => { const id = c.id++; c.reqs.set(id, r); c.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); return r; };
    conns.push(c);
    return c;
  }
  const A = conn('creates'); await A.ready;
  const S = [conn('t0'), conn('t1')]; await Promise.all(S.map((c) => c.ready));
  let next = 0;
  A.sub('logsSubscribe', [{ mentions: [MINT_AUTH] }, { commitment: 'confirmed' }], {
    onNote: (res) => {
      const v = res.value; if (v.err) return;
      const ce = decodeLogs(v.logs).find((e) => e.type === 'CreateEvent');
      if (!ce || coins.has(ce.mint) || coins.size >= maxCoins) return;
      const coin = { mint: ce.mint, curve: ce.curve, createSig: v.signature, at: Date.now(), ackAt: null, ok: 0, withEvent: 0, noEvent: 0, truncated: 0, failed: 0 };
      coins.set(ce.mint, coin);
      const sh = S[next++ % S.length];
      const r = sh.sub('logsSubscribe', [{ mentions: [ce.curve] }, { commitment: 'processed' }], {
        onNote: (res2) => {
          const w = res2.value;
          if (w.err) { coin.failed++; return; }
          coin.ok++;
          const evs = decodeLogs(w.logs);
          const te = evs.filter((e) => e.type === 'TradeEvent' && e.mint === ce.mint);
          const trunc = w.logs.includes('Log truncated');
          if (trunc) coin.truncated++;
          if (te.length) coin.withEvent++; else { coin.noEvent++; if (samplesNoEvent.length < 6) samplesNoEvent.push({ sig: w.signature, logs: w.logs.slice(0, 40) }); }
          tradeSigs[w.signature] = { mint: ce.mint, at: Date.now(), slot: res2.context.slot, n: te.length, truncated: trunc,
            ix: w.logs.filter((l) => l.startsWith('Program log: Instruction: ')).map((l) => l.slice(26)).slice(0, 4).join(',') };
        },
      });
      coin.req = r;
    },
  });
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const T = Date.now();
  for (const c of conns) try { c.ws.close(); } catch {}
  return {
    T0, T,
    conns: conns.map((c) => ({ name: c.name, opened: c.opened, closes: c.closes, kb: Math.round(c.bytes / 1024) })),
    coins: [...coins.values()].map(({ req, ...c }) => ({ ...c, ackAt: req?.ackAt ?? null, subErr: req?.err ?? null })),
    tradeSigs, samplesNoEvent,
  };
}

async function rpc(method, params) {
  for (let a = 0; a < 3; a++) {
    for (const url of ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (j.result !== undefined && j.result !== null) return j.result;
      } catch {}
    }
    await sleep(700);
  }
  return null;
}

/** أحداث الصفقة من معاملة كاملة: من السجلات، ومن التعليمات الداخلية (emit_cpi). */
function txEvents(tx, mint) {
  const fromLogs = decodeLogs(tx?.meta?.logMessages).filter((e) => e.type === 'TradeEvent' && e.mint === mint).length;
  let fromCpi = 0;
  const keys = [...(tx?.transaction?.message?.accountKeys || []), ...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
  for (const inner of tx?.meta?.innerInstructions || []) for (const ix of inner.instructions || []) {
    if (keys[ix.programIdIndex] !== PUMP) continue;
    try { const e = decodeCpiEvent(b58decode(ix.data), PUMP); if (e && e.type === 'TradeEvent' && e.mint === mint) fromCpi++; } catch {}
  }
  return { fromLogs, fromCpi };
}

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(TARGET + '?tp=' + Date.now(), { waitUntil: 'load' });
const raw = await page.evaluate(pageProbe, { seconds: SECONDS, decodeUrl: new URL('src/solana/decode.js', TARGET).href, maxCoins: 150 });
await browser.close();

const coins = raw.coins;
const acked = coins.filter((c) => c.ackAt);
const ackDelay = acked.map((c) => (c.ackAt - c.at) / 1000).sort((a, b) => a - b);
const tot = coins.reduce((a, c) => ({ ok: a.ok + c.ok, withEvent: a.withEvent + c.withEvent, noEvent: a.noEvent + c.noEvent, truncated: a.truncated + c.truncated, failed: a.failed + c.failed }), { ok: 0, withEvent: 0, noEvent: 0, truncated: 0, failed: 0 });

// الحقيقة من البلوكتشين لعينة: أكثر العملات صفقات (حتى 12 عملة، حتى 120 معاملة لكل عملة)
const sample = acked.filter((c) => c.ok >= 3 && c.ackAt <= raw.T - 60_000).sort((a, b) => b.ok - a.ok).slice(0, 12);
const gt = { coins: 0, chainTrades: 0, gotWithEvent: 0, gotNoEventCpiOnly: 0, gotNoEventOther: 0, notNotified: 0, notifiedNotTrade: 0, notNotifiedCpiOnly: 0, details: [] };
for (const c of sample) {
  const sigs = ((await rpc('getSignaturesForAddress', [c.curve, { limit: 1000 }])) || [])
    .filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= c.ackAt + 3000 && s.blockTime * 1000 <= raw.T - 10_000).slice(0, 120);
  gt.coins++;
  let d = { coin: c.mint.slice(0, 6), sigs: sigs.length, missing: 0, cpiOnly: 0 };
  for (const s of sigs) {
    const seen = raw.tradeSigs[s.signature];
    if (seen && seen.n > 0) { gt.chainTrades++; gt.gotWithEvent++; continue; }
    const tx = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    const ev = txEvents(tx, c.mint);
    const isTrade = ev.fromLogs + ev.fromCpi > 0;
    if (!isTrade) { if (seen) gt.notifiedNotTrade++; continue; }
    gt.chainTrades++;
    if (seen) { if (ev.fromLogs === 0 && ev.fromCpi > 0) { gt.gotNoEventCpiOnly++; d.cpiOnly++; } else gt.gotNoEventOther++; }
    else { gt.notNotified++; d.missing++; if (ev.fromLogs === 0 && ev.fromCpi > 0) gt.notNotifiedCpiOnly++; }
    await sleep(120);
  }
  gt.details.push(d);
  await sleep(200);
}

const kb = raw.conns.reduce((a, c) => a + c.kb, 0);
const r = {
  ranAt: new Date(raw.T0).toISOString(), seconds: SECONDS,
  coins: coins.length, acked: acked.length, subErrors: coins.filter((c) => c.subErr).length, noAck: coins.length - acked.length,
  ackDelaySec: ackDelay.length ? { median: ackDelay[ackDelay.length >> 1], max: ackDelay[ackDelay.length - 1] } : null,
  notifications: tot, kbPerSec: +(kb / SECONDS).toFixed(1), conns: raw.conns,
  groundTruth: { ...gt, completenessPct: gt.chainTrades ? +((100 * gt.gotWithEvent) / gt.chainTrades).toFixed(2) : null },
  noEventIx: Object.entries(Object.values(raw.tradeSigs).filter((x) => !x.n).reduce((a, x) => ((a[x.ix || '(none)'] = (a[x.ix || '(none)'] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 10),
  samplesNoEvent: raw.samplesNoEvent,
};
const md = [
  `# جدوى الفوليوم الحقيقي: صفقات كل عملة لحظياً — ${r.ranAt}`,
  `مدة ${SECONDS}ث · عملات جديدة ${r.coins} · اشتراكات مؤكدة ${r.acked} (بلا تأكيد ${r.noAck}، مرفوضة ${r.subErrors}) · تأكيد الاشتراك: وسيط ${r.ackDelaySec?.median}ث، أقصى ${r.ackDelaySec?.max}ث`,
  `- إشعارات ناجحة ${tot.ok} (فيها حدث صفقة ${tot.withEvent}، بدون حدث ${tot.noEvent}، سجلات مقطوعة ${tot.truncated}) · فاشلة ${tot.failed} · ${r.kbPerSec} KB/ث`,
  `- مقارنة بالبلوكتشين (${gt.coins} عملة): صفقات ناجحة ${gt.chainTrades} · وصلت بحدثها ${gt.gotWithEvent} (${r.groundTruth.completenessPct}%) · وصلت بدون حدث في السجلات (الحدث في التعليمات الداخلية فقط) ${gt.gotNoEventCpiOnly} · وصلت بدون حدث لسبب آخر ${gt.gotNoEventOther} · لم تصل ${gt.notNotified} (منها بحدث داخلي فقط ${gt.notNotifiedCpiOnly})`,
  `- تعليمات الإشعارات التي بلا حدث: ${JSON.stringify(r.noEventIx)}`,
  `- تفاصيل العينة: ${JSON.stringify(gt.details)}`,
].join('\n');
await writeFile('verify/trade-probe.json', JSON.stringify(r, null, 2));
await writeFile('verify/trade-probe.md', md + '\n');
console.log(md);
process.exit(0);
