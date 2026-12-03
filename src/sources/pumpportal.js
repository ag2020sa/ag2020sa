// بث PumpPortal المجاني: كل عملة تُطلق (subscribeNewToken) وكل تخرّج (subscribeMigration).
// اتصال واحد فقط كما تطلب PumpPortal، مع إعادة اتصال تلقائية.

const URL_DATA = 'wss://pumpportal.fun/api/data';

/** توحيد الوحدات: بعض المزودين يرسلون lamports والبعض SOL. */
export function normalizeCreate(m) {
  let vSol = Number(m.vSolInBondingCurve), vTok = Number(m.vTokensInBondingCurve);
  if (vSol > 1e5) vSol /= 1e9;
  if (vTok > 1e12) vTok /= 1e6;
  return {
    mint: m.mint, name: String(m.name ?? ''), symbol: String(m.symbol ?? ''), uri: String(m.uri ?? ''),
    dev: m.traderPublicKey || null, curve: m.bondingCurveKey || null, sig: m.signature || null,
    initSol: Number(m.solAmount) || 0, initTok: Number(m.initialBuy) || 0,
    vSol: vSol > 0 ? vSol : null, vTok: vTok > 0 ? vTok : null,
    mayhem: !!(m.is_mayhem_mode ?? m.isMayhemMode),
    pool: m.pool || 'pump',
  };
}

export class PumpPortalFeed {
  constructor({ onCreate, onMigrate, log = () => {}, WebSocketImpl = globalThis.WebSocket }) {
    this.onCreate = onCreate; this.onMigrate = onMigrate; this.log = log;
    this.WS = WebSocketImpl;
    this.status = 'idle'; this.lastMsgAt = null; this.connectedAt = null; this.retries = 0;
    this.ws = null; this.stopped = false;
    this.pools = {}; this.otherSample = []; // تشخيص: توزيع قيم pool في رسائل الإنشاء
  }

  start() {
    if (!this.WS) { this.status = 'no-websocket'; this.log('WebSocket غير متوفر: يلزم Node 22 أو أحدث'); return; }
    this.stopped = false;
    this.connect();
  }

  stop() { this.stopped = true; try { this.ws?.close(); } catch {} }

  connect() {
    this.status = 'connecting';
    let ws;
    try { ws = new this.WS(URL_DATA); } catch (e) { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.status = 'live'; this.connectedAt = Date.now(); this.retries = 0;
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      this.log('PumpPortal متصل');
    };
    ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      let m; try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.txType === 'create' && m.mint) {
        const c = normalizeCreate(m);
        this.pools[c.pool] = (this.pools[c.pool] || 0) + 1;
        if (c.pool !== 'pump' && this.otherSample.length < 3) this.otherSample.push(String(ev.data).slice(0, 600));
        if (c.pool === 'pump') this.onCreate(c); // العملات من منصات أخرى (bonk ...) خارج نطاق المستند
        return;
      }
      if (m.mint && (m.txType === 'migrate' || m.txType === 'migration' || m.txType === 'complete')) {
        this.onMigrate({ mint: m.mint, pool: m.pool && m.pool.length > 30 ? m.pool : null, sig: m.signature || null });
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => { if (this.ws === ws) { this.status = 'reconnecting'; this.scheduleReconnect(); } };
  }

  scheduleReconnect() {
    if (this.stopped) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retries++, 5));
    setTimeout(() => { if (!this.stopped) this.connect(); }, delay);
  }
}
