// فك أحداث pump.fun وPumpSwap من سجلات المعاملة (logMessages).
// كل حدث يُنسب للبرنامج الذي أطلقه عبر مكدس الاستدعاء، لأن مميز Anchor يعتمد على اسم الحدث فقط
// وقد تطلق برامج أخرى حدثاً بنفس الاسم.

import { Reader, fromBase64 } from '../util/bytes.js';
import { PUMP, PUMP_AMM, DISC_BY_KEY, EVENT_PROGRAM, discKey } from './programs.js';

const TOK = 1e6; // pump.fun: 6 خانات عشرية
const LAM = 1e9; // SOL: 9 خانات عشرية

function decCreate(r) {
  const e = {
    name: r.string(64), symbol: r.string(32), uri: r.string(256),
    mint: r.pubkey(), curve: r.pubkey(), user: r.pubkey(), creator: r.pubkey(),
    ts: r.i64(), vTok: r.u64() / TOK, vSol: r.u64() / LAM, realTok: r.u64() / TOK, supply: r.u64() / TOK,
    tokenProgram: null, mayhem: false,
  };
  if (r.remaining >= 32) e.tokenProgram = r.pubkey();
  if (r.remaining >= 1) e.mayhem = r.bool();
  return e;
}

function decTrade(r) {
  const e = {
    mint: r.pubkey(), sol: r.u64() / LAM, tok: r.u64() / TOK, isBuy: r.bool(), user: r.pubkey(), ts: r.i64(),
    vSol: r.u64() / LAM, vTok: r.u64() / TOK, realSol: r.u64() / LAM, realTok: r.u64() / TOK,
    feeRecipient: r.pubkey(), feeBps: r.u64(), fee: r.u64() / LAM,
    creator: r.pubkey(), creatorFeeBps: r.u64(), creatorFee: r.u64() / LAM,
    ix: null,
  };
  // حقول أحدث (اختيارية): track_volume, total_unclaimed, total_claimed, current_sol_volume, last_update_ts, ix_name
  try {
    r.bool(); r.u64(); r.u64(); r.u64(); r.i64();
    e.ix = r.string(48);
  } catch { /* نسخة أقدم من الحدث */ }
  return e;
}

function decComplete(r) {
  return { user: r.pubkey(), mint: r.pubkey(), curve: r.pubkey(), ts: r.i64() };
}

function decMigrate(r) {
  return {
    user: r.pubkey(), mint: r.pubkey(), mintAmount: r.u64() / TOK, solAmount: r.u64() / LAM,
    migrationFee: r.u64() / LAM, curve: r.pubkey(), ts: r.i64(), pool: r.pubkey(),
  };
}

function decAmm(r, isBuy) {
  // الكميات خام هنا؛ تحويل الخانات العشرية يتم بعد معرفة عملة المجمع.
  const e = { isBuy, ts: r.i64() };
  if (isBuy) { e.baseRaw = r.u64(); e.limitQuoteRaw = r.u64(); }
  else { e.baseRaw = r.u64(); e.limitQuoteRaw = r.u64(); }
  e.userBaseRaw = r.u64(); e.userQuoteRaw = r.u64();
  e.poolBaseRaw = r.u64(); e.poolQuoteRaw = r.u64();
  e.quoteRaw = r.u64(); // quote_amount_in (شراء) أو quote_amount_out (بيع)
  e.lpFeeBps = r.u64(); e.lpFeeRaw = r.u64(); e.protocolFeeBps = r.u64(); e.protocolFeeRaw = r.u64();
  e.quoteWithFeesRaw = r.u64(); // شراء: مع رسوم المزود؛ بيع: بدون رسوم المزود
  e.userQuoteRaw2 = r.u64();    // المبلغ الفعلي من/إلى المستخدم
  e.pool = r.pubkey(); e.user = r.pubkey();
  return e;
}

function decCreatePool(r) {
  const e = { ts: r.i64(), index: r.u16(), creator: r.pubkey(), baseMint: r.pubkey(), quoteMint: r.pubkey(),
    baseDecimals: r.u8(), quoteDecimals: r.u8() };
  e.baseInRaw = r.u64(); e.quoteInRaw = r.u64(); e.poolBaseRaw = r.u64(); e.poolQuoteRaw = r.u64();
  r.u64(); r.u64(); r.u64(); r.u8(); // minimum_liquidity, initial_liquidity, lp_token_amount_out, pool_bump
  e.pool = r.pubkey();
  return e;
}

const DECODERS = {
  CreateEvent: decCreate,
  TradeEvent: decTrade,
  CompleteEvent: decComplete,
  CompletePumpAmmMigrationEvent: decMigrate,
  BuyEvent: (r) => decAmm(r, true),
  SellEvent: (r) => decAmm(r, false),
  CreatePoolEvent: decCreatePool,
};

/** يفك حدثاً واحداً من بايتات (تبدأ بالمميز). يرجع {type, ...} أو null. */
export function decodeEventBytes(bytes, programId) {
  if (!bytes || bytes.length < 8) return null;
  const name = DISC_BY_KEY.get(discKey(bytes, 0));
  if (!name) return null;
  if (programId && EVENT_PROGRAM[name] !== programId) return null;
  try {
    const r = new Reader(bytes, 8);
    const ev = DECODERS[name](r);
    ev.type = name; // نوع الحدث (حقل name محجوز لاسم العملة في CreateEvent)
    return ev;
  } catch {
    return null;
  }
}

const INVOKE_RE = /^Program (\w+) invoke \[\d+\]$/;
const END_RE = /^Program (\w+) (success|failed)/;

/**
 * يستخرج أحداث pump.fun وPumpSwap من سجلات معاملة واحدة.
 * يرجع مصفوفة أحداث بترتيب ظهورها (order = موضع الحدث داخل المعاملة).
 */
export function decodeLogs(logs) {
  const out = [];
  if (!Array.isArray(logs)) return out;
  const stack = [];
  let truncated = false;
  for (const line of logs) {
    if (typeof line !== 'string') continue;
    let m = INVOKE_RE.exec(line);
    if (m) { stack.push(m[1]); continue; }
    m = END_RE.exec(line);
    if (m) { if (stack.length && stack[stack.length - 1] === m[1]) stack.pop(); continue; }
    if (line === 'Log truncated') { truncated = true; continue; }
    if (!line.startsWith('Program data: ')) continue;
    const prog = stack[stack.length - 1];
    if (prog !== PUMP && prog !== PUMP_AMM) continue;
    for (const chunk of line.slice(14).split(' ')) {
      if (!chunk) continue;
      let bytes;
      try { bytes = fromBase64(chunk); } catch { continue; }
      const ev = decodeEventBytes(bytes, prog);
      if (ev) { ev.order = out.length; out.push(ev); }
    }
  }
  if (truncated) for (const e of out) e.truncated = true;
  return out;
}

/** أحداث emit_cpi! من التعليمات الداخلية (بيانات تبدأ بوسم الحدث ثم المميز). */
export function decodeCpiEvent(bytes, programId) {
  if (!bytes || bytes.length < 16) return null;
  const TAG = [228, 69, 165, 46, 81, 203, 154, 29];
  for (let i = 0; i < 8; i++) if (bytes[i] !== TAG[i]) return null;
  return decodeEventBytes(bytes.subarray(8), programId);
}
