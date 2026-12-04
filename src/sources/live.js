// بث لحظي مجاني من عقدة سولانا عامة (WebSocket) يعمل من المتصفح مباشرة.
//  - قناة "الإطلاقات": اشتراك سجلات على "سلطة السك" في pump.fun (تظهر في معاملات الإنشاء فقط)، فيصل كل إطلاق
//    خلال ~1 ثانية مع حدث الإنشاء وصفقة المطور من السجلات نفسها (بدون أي طلب إضافي).
//  - قناة "المنحنيات": اشتراك برنامج pump.fun بفلتر حسابات منحنى الربط، فيصل احتياطي كل منحنى بعد كل تغيير
//    (السيولة الحقيقية، السعر، اكتمال المنحنى) لكل العملات باشتراك واحد.
//  - قناة "الصفقات" (اختيارية): اشتراك سجلات لكل عملة على حساب منحناها → كل صفقة بحدث TradeEvent كامل.
//
// المزود العام يربط كل اتصال بعقدة خلفية، وبعض العقد لا ترد على الاشتراكات. لذلك كل قناة تنتظر تأكيد
// الاشتراك، وإن لم يصل خلال ثوانٍ تغلق الاتصال وتفتح غيره. أي انقطاع يُسجَّل كفجوة حتى لا تُحسب مؤشرات ناقصة.

import { PUMP, PUMP_MINT_AUTHORITY } from '../solana/programs.js';
import { decodeLogs } from '../solana/decode.js';
import { parseCurveAccount } from './curves.js';
import { b58encode } from '../util/bytes.js';

const CURVE_DISC_B58 = b58encode(Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]));

/** اتصال واحد بمزود WebSocket مع اشتراكاته، وإعادة الاتصال والتحقق من التأكيد. */
class Channel {
  constructor({ name, urls, WS, log, ackMs, idleMs, onUp, onDown, onAck, onStuck }) {
    Object.assign(this, { name, urls, WS, log, ackMs, idleMs, onUp, onDown, onAck, onStuck });
    this.want = new Map();   // key -> {method, params, onNote, unsub}
    this.active = new Map(); // key -> subscription id (على الاتصال الحالي)
    this.bySub = new Map();  // subscription id -> key
    this.pending = new Map(); // request id -> {key, at}
    this.tries = new Map();   // key -> محاولات إعادة الإرسال بلا تأكيد
    this.nextId = 1; this.ws = null; this.status = 'idle'; this.attempts = 0; this.urlIdx = 0;
    this.upSince = null; this.lastMsgAt = 0; this.notes = 0; this.bytes = 0; this.reconnects = 0; this.noAck = 0; this.rejected = 0; this.stale = 0;
    this.timers = [];
  }

  start() { this.connect(); this.timers.push(setInterval(() => this.watchdog(), 1000)); }
  stop() { this.timers.forEach(clearInterval); this.stopped = true; try { this.ws?.close(); } catch {} }

  add(key, method, params, onNote, unsub, meta = null) {
    if (this.want.has(key)) return;
    this.want.set(key, { method, params, onNote, unsub, meta });
    if (this.ws?.readyState === 1) this.send(key);
  }

  remove(key) {
    const w = this.want.get(key);
    this.want.delete(key);
    const sid = this.active.get(key);
    this.active.delete(key);
    if (sid != null) { this.bySub.delete(sid); if (w && this.ws?.readyState === 1) this.raw(w.unsub, [sid]); }
  }

  keys() { return [...this.want.keys()]; }
  meta(key) { return this.want.get(key)?.meta ?? null; }

  raw(method, params) {
    const id = this.nextId++;
    try { this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); } catch {}
    return id;
  }

  send(key) {
    const w = this.want.get(key);
    if (!w) return;
    const id = this.raw(w.method, w.params);
    this.pending.set(id, { key, at: Date.now() });
    if (!this.firstSendAt) this.firstSendAt = Date.now();
  }

  connect() {
    if (this.stopped) return;
    const url = this.urls[this.urlIdx % this.urls.length];
    this.status = 'connecting'; this.url = url;
    this.active.clear(); this.bySub.clear(); this.pending.clear(); this.firstSendAt = 0; this.openedAt = 0;
    let ws;
    try { ws = new this.WS(url); } catch (e) { this.status = 'error: ' + e.message; this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => { if (ws !== this.ws) return; this.openedAt = Date.now(); this.lastMsgAt = Date.now(); for (const k of this.want.keys()) this.send(k); };
    ws.onmessage = (ev) => { if (ws === this.ws) this.onMessage(ev); };
    ws.onclose = () => { if (ws !== this.ws) return; this.down('closed'); this.retry(); };
    ws.onerror = () => {};
  }

  down(reason) {
    if (this.upSince != null) { this.reconnects++; this.onDown?.(this.upSince, Date.now()); }
    this.upSince = null; this.status = reason;
  }

  retry() {
    if (this.stopped) return;
    this.attempts++;
    this.urlIdx++;
    const wait = Math.min(15_000, 300 * 2 ** Math.min(6, this.attempts - 1));
    setTimeout(() => this.connect(), wait);
  }

  restart(reason) {
    const ws = this.ws;
    this.down(reason);
    this.ws = null;
    try { ws?.close(); } catch {}
    this.retry();
  }

  watchdog() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const now = Date.now();
    // لم يصل تأكيد أي اشتراك: هذه العقدة لا تخدم الاشتراكات → اتصال جديد
    if (this.upSince == null && this.firstSendAt && now - this.firstSendAt > this.ackMs) { this.noAck++; this.restart('no-ack'); return; }
    if (this.upSince != null && this.idleMs && now - this.lastMsgAt > this.idleMs) { this.restart('idle'); return; }
    // اشتراك بلا تأكيد على اتصال حي: نعيد إرساله على نفس الاتصال، وبعد 3 محاولات نبلّغ لنقله لاتصال آخر
    if (this.upSince != null) {
      for (const [id, p] of [...this.pending]) {
        if (now - p.at <= this.ackMs * 2) continue;
        this.pending.delete(id);
        this.stale++;
        const tries = (this.tries.get(p.key) || 0) + 1;
        this.tries.set(p.key, tries);
        if (tries >= 3 && this.onStuck) { this.tries.delete(p.key); this.onStuck(p.key, this.want.get(p.key)?.meta ?? null); }
        else if (this.want.has(p.key)) this.send(p.key);
      }
    }
  }

  onMessage(ev) {
    const s = typeof ev.data === 'string' ? ev.data : '';
    this.lastMsgAt = Date.now(); this.bytes += s.length;
    let m; try { m = JSON.parse(s); } catch { return; }
    if (m.id != null && this.pending.has(m.id)) {
      const { key } = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) { this.rejected++; this.lastError = m.error.message || 'rejected'; return; }
      if (!this.want.has(key)) { this.raw(this.wantUnsub(key), [m.result]); return; } // أُزيل قبل التأكيد
      this.active.set(key, m.result); this.bySub.set(m.result, key); this.tries.delete(key);
      if (this.upSince == null) { this.upSince = Date.now(); this.attempts = 0; this.status = 'live'; this.onUp?.(this.upSince); }
      this.onAck?.(key, this.want.get(key).meta, Date.now());
      return;
    }
    const sid = m.params?.subscription;
    if (sid == null) return;
    const key = this.bySub.get(sid);
    const w = key != null && this.want.get(key);
    if (!w) return;
    this.notes++;
    try { w.onNote(m.params.result, key); } catch (e) { this.log('live: ' + e.message); }
  }

  wantUnsub(key) { return String(key).startsWith('program') ? 'programUnsubscribe' : String(key).startsWith('acct') ? 'accountUnsubscribe' : 'logsUnsubscribe'; }

  info() {
    return { status: this.status, url: this.url, upSince: this.upSince, lastMsgAt: this.lastMsgAt, subs: this.active.size, wanted: this.want.size,
      notes: this.notes, kb: Math.round(this.bytes / 1024), reconnects: this.reconnects, noAck: this.noAck, stale: this.stale, rejected: this.rejected, lastError: this.lastError || null };
  }
}

export class LiveFeed {
  constructor({ urls = ['wss://solana-rpc.publicnode.com'], tradeUrls = null, onCreate, onCurve, onTrade, onTradeAck, onTradeGap, onUp, onGap, log = () => {},
    WS = globalThis.WebSocket, ackMs = 5000, trades = true, perShard = 100, maxShards = 6 }) {
    // tradeUrls: مزود مستقل لبث صفقات كل عملة (مثل Helius بمفتاح المستخدم)؛ الإطلاقات والمنحنيات تبقى على urls
    Object.assign(this, { urls, tradeUrls: tradeUrls || urls, onCreate, onCurve, onTrade, onTradeAck, onTradeGap, onUp, onGap, log, WS, ackMs, trades, perShard, maxShards });
    this.seenSigs = new Set();
    this.creates = 0; this.curveNotes = 0; this.tradeNotes = 0; this.moved = 0;
    // قناتا إطلاقات متطابقتان على اتصالين مستقلين: إذا أغلق المزود أحدهما لا تفوت أي عملة أثناء إعادة الاتصال
    this.ch = { creates: this.mk('creates', 60_000), creates2: this.mk('creates2', 60_000), curves: this.mk('curves', 20_000, 20_000) };
    this.shards = [];
    this.shardOf = new Map(); // curve -> shard
    this.started = false;
  }

  mk(name, idleMs, ackMs = this.ackMs, urls = this.urls) {
    return new Channel({ name, urls, WS: this.WS, log: this.log, ackMs, idleMs,
      onUp: (t) => this.onUp?.(name, t),
      onDown: (from, to) => {
        this.onGap?.(name, from, to);
        if (name.startsWith('trades')) { const sh = this.shards.find((x) => x.name === name); if (sh) this.onTradeGap?.(sh.keys().map((k) => sh.meta(k)).filter(Boolean), from, to); }
      },
      onAck: (key, meta, at) => { if (meta?.curve) this.onTradeAck?.(meta.curve, meta.mint, at); },
      onStuck: name.startsWith('trades') ? (key, meta) => this.moveStuck(name, meta) : null,
    });
  }

  /** اشتراك صفقات لم يُؤكد بعد عدة محاولات على اتصاله: ننقله إلى اتصال آخر (أو اتصال جديد). */
  moveStuck(fromName, meta) {
    if (!meta?.curve) return;
    const from = this.shardOf.get(meta.curve);
    if (!from || from.name !== fromName) return;
    from.remove('logs:' + meta.curve);
    this.shardOf.delete(meta.curve);
    this.moved++;
    this.watchTrades(meta.curve, meta.mint, from);
  }

  /** صفقة فاتت عملة مغطاة (اكتُشفت من تغيّر احتياطيها): 3 خلال دقيقة على نفس الاتصال = اتصال معطوب → إعادة اتصال. */
  noteMiss(curve) {
    const sh = this.shardOf.get(curve);
    if (!sh) return;
    const now = Date.now();
    if (now - sh.lastMsgAt < 30_000) return; // الاتصال يوصل صفقات: الفائت يُستكمل لعملته فقط بدون قطع البقية
    sh.misses = (sh.misses || []).filter((t) => now - t < 60_000);
    sh.misses.push(now);
    if (sh.misses.length >= 3) { sh.misses = []; sh.restart('missed'); }
  }

  start() {
    this.started = true;
    const creates = (res) => this.handleCreate(res);
    // confirmed فقط: اكتمل 100% مقابل 97% لـ processed في القياس، والفرق ~0.1ث، ونصف استهلاك البيانات
    for (const k of ['creates', 'creates2']) this.ch[k].add('logs:creates:confirmed', 'logsSubscribe', [{ mentions: [PUMP_MINT_AUTHORITY] }, { commitment: 'confirmed' }], creates, 'logsUnsubscribe');
    this.ch.curves.add('program:curves', 'programSubscribe',
      [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }],
      (res) => this.handleCurve(res), 'programUnsubscribe');
    this.ch.creates.start(); this.ch.curves.start();
    this.t2 = setTimeout(() => this.ch.creates2.start(), 1500); // بفارق زمني حتى لا يُغلقا معاً
  }

  stop() { clearTimeout(this.t2); for (const c of [...Object.values(this.ch), ...this.shards]) c.stop(); }

  /** بث صفقات عملة: اشتراك سجلات على حساب منحناها. الاشتراكات موزعة على عدة اتصالات (حد لكل اتصال). */
  watchTrades(curve, mint, avoid = null) {
    if (!this.trades || !this.started || this.shardOf.has(curve)) return this.shardOf.has(curve);
    let sh = null;
    for (const x of this.shards) if (x !== avoid && x.want.size < this.perShard && (!sh || x.want.size < sh.want.size)) sh = x;
    if (!sh) {
      if (this.shards.length >= this.maxShards) return false;
      sh = this.mk('trades' + this.shards.length, 0, this.ackMs, this.tradeUrls);
      this.shards.push(sh);
      sh.start();
    }
    this.shardOf.set(curve, sh);
    sh.add('logs:' + curve, 'logsSubscribe', [{ mentions: [curve] }, { commitment: 'processed' }], (res) => this.handleTrade(res, mint), 'logsUnsubscribe', { curve, mint });
    return true;
  }

  unwatchTrades(curve) {
    const sh = this.shardOf.get(curve);
    if (!sh) return;
    sh.remove('logs:' + curve);
    this.shardOf.delete(curve);
  }

  isWatched(curve) { return this.shardOf.has(curve); }
  /** هل اشتراك صفقات هذه العملة مؤكد وحي الآن؟ */
  tradeLive(curve) { const sh = this.shardOf.get(curve); return !!sh && sh.upSince != null && sh.active.has('logs:' + curve); }

  handleCreate(res) {
    const v = res?.value;
    if (!v || v.err || !v.signature) return;
    if (this.seenSigs.has(v.signature)) return;
    const evs = decodeLogs(v.logs);
    const c = evs.find((e) => e.type === 'CreateEvent');
    if (!c) return;
    this.seenSigs.add(v.signature);
    if (this.seenSigs.size > 5000) this.seenSigs = new Set([...this.seenSigs].slice(-2000));
    const t = evs.find((e) => e.type === 'TradeEvent' && e.mint === c.mint && e.isBuy);
    this.creates++;
    this.onCreate?.({
      mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, dev: c.user, curve: c.curve, sig: v.signature,
      t: Date.now(), mayhem: c.mayhem, slot: res.context?.slot ?? null, supply: c.supply,
      initSol: t ? t.sol : 0, initTok: t ? t.tok : 0, vSol: t ? t.vSol : c.vSol, vTok: t ? t.vTok : c.vTok,
      realSol: t ? t.realSol : 0, realTok: t ? t.realTok : c.realTok, devTrade: t || null, ts: c.ts,
    });
  }

  handleCurve(res) {
    const v = res?.value;
    if (!v?.pubkey || !v.account?.data) return;
    const a = parseCurveAccount(v.account.data[0]);
    if (!a) return;
    this.curveNotes++;
    this.onCurve?.(v.pubkey, a, res.context?.slot ?? null);
  }

  handleTrade(res, mint) {
    const v = res?.value;
    if (!v || v.err || !v.signature) return;
    this.tradeNotes++;
    const evs = decodeLogs(v.logs);
    this.onTrade?.(mint, evs, v.signature, res.context?.slot ?? null);
  }

  status() {
    const out = Object.fromEntries(Object.entries(this.ch).map(([k, c]) => [k, c.info()]));
    const sh = this.shards.map((c) => c.info());
    out.trades = { shards: sh.length, live: sh.filter((x) => x.status === 'live').length, subs: sh.reduce((a, x) => a + x.subs, 0), wanted: sh.reduce((a, x) => a + x.wanted, 0),
      kb: sh.reduce((a, x) => a + x.kb, 0), notes: this.tradeNotes, reconnects: sh.reduce((a, x) => a + x.reconnects, 0), noAck: sh.reduce((a, x) => a + x.noAck, 0), stale: sh.reduce((a, x) => a + x.stale, 0), moved: this.moved };
    return out;
  }
}
