// عنوان منحنى الربط لكل عملة يُشتق من عنوان العملة نفسه (PDA): seeds = ["bonding-curve", mint] على برنامج pump.fun.
// اشتقاقه محلياً يجعله صحيحاً دائماً مهما أرسلت المصادر الخارجية (بعضها قد يرسل عنواناً خاطئاً).
// يتطلب SHA-256 وفحص "ليس على منحنى ed25519" كما في findProgramAddress في Solana.

import { b58encode, b58decode } from '../util/bytes.js';
import { PUMP } from './programs.js';

// ---------- SHA-256 (متزامن) ----------
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(msg) {
  const len = msg.length, bitLen = len * 8;
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(msg); buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / 2 ** 32)); dv.setUint32(total - 4, bitLen >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i]);
  return out;
}

// ---------- ed25519: هل النقطة على المنحنى؟ ----------
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const mod = (a) => { const r = a % P; return r >= 0n ? r : r + P; };
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }

/** نفس منطق فك النقطة في ed25519 (noble-curves fromHex): صالحة إذا وُجد جذر للإحداثي x. */
export function isOnCurve(bytes) {
  const yb = Uint8Array.from(bytes);
  const sign = (yb[31] & 0x80) !== 0;
  yb[31] &= 0x7f;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(yb[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  const v3 = (v * v % P) * v % P, v7 = (v3 * v3 % P) * v % P;
  let x = (u * v3 % P) * pow(u * v7, (P - 5n) / 8n) % P;
  const vx2 = (v * x % P) * x % P;
  if (vx2 === u) { /* الجذر الأول */ } else if (vx2 === mod(-u)) x = (x * SQRT_M1) % P; else return false;
  if (x === 0n && sign) return false;
  return true;
}

const PDA_MARK = new TextEncoder().encode('ProgramDerivedAddress');

/** findProgramAddress: أول bump (من 255 نزولاً) يعطي عنواناً ليس على المنحنى. */
export function findProgramAddress(seeds, programId) {
  const prog = typeof programId === 'string' ? b58decode(programId) : programId;
  const parts = seeds.map((s) => (typeof s === 'string' ? new TextEncoder().encode(s) : s));
  const len = parts.reduce((n, s) => n + s.length, 0) + 1 + 32 + PDA_MARK.length;
  for (let bump = 255; bump >= 0; bump--) {
    const buf = new Uint8Array(len);
    let o = 0;
    for (const s of parts) { buf.set(s, o); o += s.length; }
    buf[o++] = bump; buf.set(prog, o); o += 32; buf.set(PDA_MARK, o);
    const h = sha256(buf);
    if (!isOnCurve(h)) return [b58encode(h), bump];
  }
  return [null, null];
}

const cache = new Map();
/** عنوان منحنى الربط لعملة pump.fun (أو null إن لم يكن العنوان صالحاً). */
export function bondingCurveOf(mint) {
  if (cache.has(mint)) return cache.get(mint);
  let out = null;
  try {
    const m = b58decode(mint);
    if (m && m.length === 32) out = findProgramAddress(['bonding-curve', m], PUMP)[0];
  } catch { out = null; }
  if (cache.size > 50000) cache.clear();
  cache.set(mint, out);
  return out;
}
