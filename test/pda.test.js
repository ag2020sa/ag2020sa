// عنوان منحنى الربط مشتق من عنوان العملة: يطابق 40 عملة حقيقية فُكّت من أحداث الإنشاء على البلوكتشين،
// ويصحح أي مصدر يرسل عنواناً آخر.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { sha256, bondingCurveOf, isOnCurve } from '../src/solana/pda.js';
import { Tracker } from '../src/core/tracker.js';
import { b58decode } from '../src/util/bytes.js';

test('SHA-256 يطابق مكتبة Node لكل الأطوال الحدّية', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 200]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    assert.equal(Buffer.from(sha256(b)).toString('hex'), createHash('sha256').update(b).digest('hex'));
  }
});

test('مفاتيح ed25519 حقيقية على المنحنى، وعنوان PDA ليس عليه', () => {
  for (let i = 0; i < 20; i++) {
    const { publicKey } = generateKeyPairSync('ed25519');
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    assert.equal(isOnCurve(raw), true);
  }
  assert.equal(isOnCurve(b58decode('DQtGSHhjssMNEMXJXycFrBqDxsQJxH5VSPsxjHStSJuq')), false); // منحنى ربط (PDA)
});

test('منحنى الربط المشتق يطابق 40 عملة حقيقية (منها Mayhem وعناوين بدون pump)', () => {
  const pairs = JSON.parse(readFileSync(new URL('./fixtures/curves.json', import.meta.url)));
  for (const [mint, curve] of pairs) assert.equal(bondingCurveOf(mint), curve, mint);
  assert.equal(bondingCurveOf('not-a-mint'), null);
});

test('المتتبع يصحح منحنى خاطئاً من أي مصدر (محفظة بدل المنحنى)', () => {
  const [mint, curve] = JSON.parse(readFileSync(new URL('./fixtures/curves.json', import.meta.url)))[0];
  const tr = new Tracker();
  const coin = tr.addCreate({ mint, name: 'X', curve: 'BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s', t: 1 }, 'pp'); // عنوان خاطئ من المصدر
  assert.equal(coin.curve, curve);
  assert.equal(coin.pair, curve);
  assert.equal(tr.coinByCurve(curve)?.mint, mint);
  assert.equal(tr.stats.curveFixed, 1);
});
