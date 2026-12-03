import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeviceKeys, seal, open, encryptFile, decryptFile, safetyCode } from '../public/kcrypto.js';

test('a sealed message opens only for its device, signed by its sender', async () => {
  const alice = await newDeviceKeys(), bob = await newDeviceKeys(), eve = await newDeviceKeys();
  const msg = { t: 'text', text: 'سلام — hello '.repeat(40), id: 'm1' };
  const s = await seal(msg, { toEcdhPub: bob.ecdhPub, signKey: alice.sign.privateKey, from: 'dA', to: 'dB' });
  assert.deepEqual(await open(s, { ecdhKey: bob.ecdh.privateKey, fromSignPub: alice.signPub, from: 'dA', to: 'dB' }), msg);
  // Compressed: the repeated text is much smaller than the JSON.
  assert.ok(s.length < JSON.stringify(msg).length);
  await assert.rejects(open(s, { ecdhKey: eve.ecdh.privateKey, fromSignPub: alice.signPub, from: 'dA', to: 'dB' }));
  await assert.rejects(open(s, { ecdhKey: bob.ecdh.privateKey, fromSignPub: eve.signPub, from: 'dA', to: 'dB' }), /bad_signature/);
  await assert.rejects(open(s, { ecdhKey: bob.ecdh.privateKey, fromSignPub: alice.signPub, from: 'dX', to: 'dB' }));
  const tampered = s.slice(0, -4) + (s.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  await assert.rejects(open(tampered, { ecdhKey: bob.ecdh.privateKey, fromSignPub: alice.signPub, from: 'dA', to: 'dB' }));
});

test('files round-trip with their own key', async () => {
  const bytes = new Uint8Array(5000).map((_, i) => i % 251);
  const { data, key } = await encryptFile(bytes);
  assert.deepEqual(await decryptFile(data, key), bytes);
});

test('safety code is the same on both sides', async () => {
  const a = await safetyCode(['k1', 'k2'], ['k3']), b = await safetyCode(['k3'], ['k2', 'k1']);
  assert.deepEqual(a, b);
  assert.equal(a.length, 12);
});
