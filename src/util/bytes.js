// أدوات البايتات: Base58 وقارئ Borsh مع فحص الحدود.

const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPH.length; i++) MAP[ALPH.charCodeAt(i)] = i;

/** ترميز Base58 (عناوين سولانا 32 بايت). */
export function b58encode(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPH[digits[i]];
  return out;
}

/** فك Base58 إلى Uint8Array (يرجع null إذا كان النص غير صالح). */
export function b58decode(str) {
  if (typeof str !== 'string' || !str.length) return null;
  const bytes = [];
  for (const ch of str) {
    const c = ch.charCodeAt(0);
    const v = c < 128 ? MAP[c] : -1;
    if (v < 0) return null;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  return out;
}

/** قارئ Borsh (little-endian). أي تجاوز للحدود يرمي خطأ يلتقطه المستدعي. */
export class Reader {
  constructor(buf, offset = 0) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.o = offset;
  }
  get remaining() { return this.buf.length - this.o; }
  need(n) { if (this.o + n > this.buf.length) throw new RangeError('out of bounds'); }
  u8() { this.need(1); return this.buf[this.o++]; }
  bool() { return this.u8() !== 0; }
  u16() { this.need(2); const v = this.view.getUint16(this.o, true); this.o += 2; return v; }
  u32() { this.need(4); const v = this.view.getUint32(this.o, true); this.o += 4; return v; }
  /** u64 كرقم JS (دقيق حتى 2^53؛ كميات pump.fun ضمن ذلك). */
  u64() { this.need(8); const v = this.view.getBigUint64(this.o, true); this.o += 8; return Number(v); }
  i64() { this.need(8); const v = this.view.getBigInt64(this.o, true); this.o += 8; return Number(v); }
  pubkey() { this.need(32); const s = b58encode(this.buf.subarray(this.o, this.o + 32)); this.o += 32; return s; }
  string(max = 1024) {
    const n = this.u32();
    if (n > max) throw new RangeError('string too long');
    this.need(n);
    const s = new TextDecoder('utf-8', { fatal: false }).decode(this.buf.subarray(this.o, this.o + n));
    this.o += n;
    return s;
  }
}

export function fromBase64(s) {
  if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(s, 'base64'));
  const bin = atob(s); // يعمل في المتصفح؛ يرمي خطأ عند نص غير صالح ويلتقطه المستدعي
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
