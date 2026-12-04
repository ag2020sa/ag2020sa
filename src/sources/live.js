// بث لحظي مجاني من عقدة سولانا عامة (WebSocket) يعمل من المتصفح مباشرة.
//  - قناة "الإطلاقات": اشتراك سجلات على "سلطة السك" في pump.fun (تظهر في معاملات الإنشاء فقط)، فيصل كل إطلاق
//    خلال ~1 ثانية مع حدث الإنشاء وصفقة المطور من السجلات نفسها (بدون أي طلب إضافي).
//  - قناة "المنحنيات": اشتراك برنامج pump.fun بفلتر حسابات منحنى الربط، فيصل احتياطي كل منحنى بعد كل تغيير
//    (السيولة الحقيقية، السعر، اكتمال المنحنى) لكل العملات باشتراك واحد.
//  - قناة "الصفقات": اشتراك سجلات واحد على برنامج pump.fun كله → كل معاملة لكل العملات (إطلاق، صفقة، تخرّج)
//    بحدثها الكامل، بدون اشتراك لكل عملة (فلا سقف لعدد العملات ولا اشتراكات تُرفض أو تسكت).
//    على اتصالين متطابقين، والتكرار يُحذف بالتوقيع: إذا انقطع أو تأخر أحدهما يغطي الآخر.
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
    const was = this.upSince;
    this.upSince = null; this.status = reason;
    if (was != null) { this.reconnects++; this.onDown?.(was, Date.now()); }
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
  constructor({ urls = ['wss://solana-rpc.publicnode.com'], tradeUrls = null, onCreate, onCurve, onTx, onTradeUp, onTradeGap, onUp, onGap, log = () => {},
    WS = globalThis.WebSocket, ackMs = 5000, trades = true, tradeConns = 2, tradeIdleMs = 12_000, tradeAckMs = 30_000, lagRatio = 0.85, now = () => Date.now() }) {
    Object.assign(this, { urls, tradeUrls: tradeUrls || urls, onCreate, onCurve, onTx, onTradeUp, onTradeGap, onUp, onGap, log, WS, ackMs, trades, tradeConns, tradeIdleMs, tradeAckMs, lagRatio, now });
    this.seenSigs = new Set();
    this.creates = 0; this.curveNotes = 0;
    // قناتا إطلاقات متطابقتان على اتصالين مستقلين: إذا أغلق المزود أحدهما لا تفوت أي عملة أثناء إعادة الاتصال
    this.ch = { creates: this.mk('creates', 60_000), creates2: this.mk('creates2', 60_000), curves: this.mk('curves', 20_000, 20_000) };
    // بث الصفقات: اشتراك واحد على البرنامج كله، على عدة اتصالات متطابقة (pump.fun لا يسكت طويلاً: السكوت = اتصال معطوب).
    // تأكيد اشتراك بهذا الحجم قد يتأخر عشرات الثواني عند العقدة العامة (قيس 14.6ث لاشتراك المنحنيات)، فلا نقطعه مبكراً.
    this.tch = [];
    if (trades) for (let i = 0; i < tradeConns; i++) this.tch.push(this.mk(i ? 'trades' + (i + 1) : 'trades', tradeIdleMs, tradeAckMs, this.tradeUrls));
    this.maxSlot = null; // أعلى بلوك وصل من بث البرنامج: لمعرفة هل تجاوز البث بلوكاً معيناً (فحص الفائت لا يتأثر بتأخر البث)
    this.txSeen = new Set(); this.txSeenOld = new Set(); // توقيعات وصلت (من أي اتصال) لحذف التكرار
    this.tx = 0; this.dupes = 0; this.lagRestarts = 0; this.missRestarts = 0; this.misses = [];
    this.tradeUp = false; this.tradeUpSince = null;
    this.win = { at: now(), uniq: 0 };
    this.started = false;
  }

  mk(name, idleMs, ackMs = this.ackMs, urls = this.urls) {
    const isTrade = name.startsWith('trades');
    return new Channel({ name, urls, WS: this.WS, log: this.log, ackMs, idleMs,
      onUp: (t) => { this.onUp?.(name, t); if (isTrade) this.tradeState(); },
      onDown: (from, to) => { this.onGap?.(name, from, to); if (isTrade) this.tradeState(); },
    });
  }

  /**
   * حالة بث الصفقات ككل: حي إذا كان أي اتصال حياً. الانتقال بين الحالتين يُبلّغ: بداية التغطية، أو فجوة
   * تبدأ من آخر رسالة وصلت من أي اتصال (الاتصال قد يكون سكت ثوانٍ قبل اكتشاف انقطاعه).
   */
  tradeState() {
    const live = this.tch.some((c) => c.upSince != null);
    if (live && !this.tradeUp) { this.tradeUp = true; this.tradeUpSince = this.now(); this.onTradeUp?.(this.tradeUpSince); }
    else if (!live && this.tradeUp) {
      const from = this.tradeUpSince, last = Math.max(0, ...this.tch.map((c) => c.lastTxAt || 0));
      this.tradeUp = false; this.tradeUpSince = null;
      this.onTradeGap?.(from, last || this.now());
    }
  }

  start() {
    this.started = true;
    const creates = (res) => this.handleCreate(res);
    // confirmed فقط: اكتمل 100% مقابل 97% لـ processed في القياس، والفرق ~0.1ث، ونصف استهلاك البيانات
    for (const k of ['creates', 'creates2']) this.ch[k].add('logs:creates:confirmed', 'logsSubscribe', [{ mentions: [PUMP_MINT_AUTHORITY] }, { commitment: 'confirmed' }], creates, 'logsUnsubscribe');
    this.ch.curves.add('program:curves', 'programSubscribe',
      [PUMP, { encoding: 'base64', commitment: 'processed', filters: [{ memcmp: { offset: 0, bytes: CURVE_DISC_B58 } }] }],
      (res) => this.handleCurve(res), 'programUnsubscribe');
    for (const c of this.tch) c.add('logs:pump:confirmed', 'logsSubscribe', [{ mentions: [PUMP] }, { commitment: 'confirmed' }], (res) => this.handleTx(res, c), 'logsUnsubscribe');
    this.ch.creates.start(); this.ch.curves.start();
    this.timers = [setTimeout(() => this.ch.creates2.start(), 1500)]; // بفارق زمني حتى لا يُغلقا معاً
    // اتصالات الصفقات بفارق زمني أيضاً، وفحص دوري: أي اتصال يوصل أقل بوضوح من غيره يُعاد (عقدة متأخرة أو تسقط رسائل)
    this.tch.forEach((c, i) => this.timers.push(setTimeout(() => c.start(), i * 2000)));
    this.lagTimer = setInterval(() => this.checkLag(), 5000);
  }

  stop() { (this.timers || []).forEach(clearTimeout); clearInterval(this.lagTimer); for (const c of [...Object.values(this.ch), ...this.tch]) c.stop(); }

  /** كل 30 ثانية: نسبة ما أوصله كل اتصال من مجموع المعاملات الفريدة؛ الأقل من الحد يُعاد اتصاله. */
  checkLag() {
    const now = this.now(), w = this.win;
    if (now - w.at < 30_000) return;
    if (w.uniq >= 200 && this.tch.filter((c) => c.upSince != null).length > 1) {
      for (const c of this.tch) {
        if (c.upSince == null || c.upSince > w.at) continue; // اتصال لم يكمل النافذة كلها
        if ((c.wgot || 0) / w.uniq < this.lagRatio) { this.lagRestarts++; c.restart('lag'); }
      }
    }
    for (const c of this.tch) c.wgot = 0;
    this.win = { at: now, uniq: 0 };
  }

  /**
   * صفقة فاتت البث (فجوة في تسلسل الاحتياطي): كثرتها خلال دقيقة = عقدة تسقط رسائل → نعيد أضعف اتصال،
   * بشرط وجود اتصال حي آخر يغطي أثناء إعادته (لا نصنع انقطاعاً بأيدينا).
   */
  noteMiss() {
    const now = this.now();
    this.misses = this.misses.filter((t) => now - t < 60_000);
    this.misses.push(now);
    if (this.misses.length < 15 || now - (this.lastMissRestart || 0) < 60_000) return;
    const live = this.tch.filter((c) => c.upSince != null).sort((a, b) => (a.wgot || 0) - (b.wgot || 0));
    if (live.length < 2) return;
    this.lastMissRestart = now; this.misses = []; this.missRestarts++;
    live[0].restart('missed');
  }

  handleCreate(res) {
    const v = res?.value;
    if (!v || v.err || !v.signature) return;
    this.createFrom(decodeLogs(v.logs), v.signature, res.context?.slot ?? null);
  }

  /** إطلاق من سجلات معاملته (من قناة الإطلاقات أو من بث البرنامج كله؛ الأول يفوز). */
  createFrom(evs, sig, slot) {
    if (this.seenSigs.has(sig)) return;
    const c = evs.find((e) => e.type === 'CreateEvent');
    if (!c) return;
    this.seenSigs.add(sig);
    if (this.seenSigs.size > 5000) this.seenSigs = new Set([...this.seenSigs].slice(-2000));
    const t = evs.find((e) => e.type === 'TradeEvent' && e.mint === c.mint && e.isBuy);
    this.creates++;
    this.onCreate?.({
      mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, dev: c.user, curve: c.curve, sig,
      t: Date.now(), mayhem: c.mayhem, slot, supply: c.supply,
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

  /** معاملة من بث البرنامج كله: تُحذف المكررة (وصلت من الاتصال الآخر)، ثم الإطلاق أولاً، ثم كل أحداثها للمتتبع. */
  handleTx(res, c) {
    const v = res?.value;
    if (!v?.signature) return;
    c.wgot = (c.wgot || 0) + 1; c.got = (c.got || 0) + 1; c.lastTxAt = this.now();
    const sl = res.context?.slot;
    if (sl != null && (this.maxSlot == null || sl > this.maxSlot)) this.maxSlot = sl;
    if (this.txSeen.has(v.signature) || this.txSeenOld.has(v.signature)) { this.dupes++; return; }
    this.txSeen.add(v.signature);
    if (this.txSeen.size > 40_000) { this.txSeenOld = this.txSeen; this.txSeen = new Set(); }
    this.win.uniq++;
    if (v.err) return; // معاملة فاشلة: لا تغيّر شيئاً
    const evs = decodeLogs(v.logs);
    if (!evs.length) return;
    this.tx++;
    const slot = res.context?.slot ?? null;
    if (evs.some((e) => e.type === 'CreateEvent')) this.createFrom(evs, v.signature, slot);
    this.onTx?.(evs, v.signature, slot);
  }

  status() {
    const out = Object.fromEntries(Object.entries(this.ch).map(([k, c]) => [k, c.info()]));
    const tc = this.tch.map((c) => c.info());
    out.trades = {
      conns: tc.length, live: tc.filter((x) => x.status === 'live').length, upSince: this.tradeUpSince,
      kb: tc.reduce((a, x) => a + x.kb, 0), notes: tc.reduce((a, x) => a + x.notes, 0), tx: this.tx, dupes: this.dupes,
      reconnects: tc.reduce((a, x) => a + x.reconnects, 0), noAck: tc.reduce((a, x) => a + x.noAck, 0), rejected: tc.reduce((a, x) => a + x.rejected, 0),
      lagRestarts: this.lagRestarts, missRestarts: this.missRestarts, maxSlot: this.maxSlot,
      each: this.tch.map((c) => ({ status: c.status, got: c.got || 0, reconnects: c.reconnects })),
    };
    return out;
  }
}
