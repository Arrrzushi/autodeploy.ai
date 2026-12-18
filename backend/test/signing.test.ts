import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_POLICY } from '../../shared/policy.ts';
import { fromBase64, inventoryHash, readRecord, signingBytes, toBase64, verifyRecord } from '../../shared/record.ts';
import type { Component, ReleaseRecord } from '../../shared/types.ts';
import { createSigner, loadSigner, newSigningKey } from '../src/signing.ts';

const record: ReleaseRecord = {
  schema: 'autodeploy.release/1',
  runId: 'abcdef123456',
  sample: false,
  repoUrl: 'https://github.com/owner/repo',
  ref: 'main',
  commit: 'a'.repeat(40),
  releasedAt: '2026-12-18T12:00:00.000Z',
  image: { ref: 'autodeploy/abcdef123456:run', digest: `sha256:${'b'.repeat(64)}` },
  inventory: { tool: 'Syft 1.38.0', components: 3, hash: `sha256:${'c'.repeat(64)}` },
  gates: [],
  scan: { tool: 'Trivy 0.68.1', scannedAt: '2026-12-18T11:59:00.000Z', exploitedListDate: null },
  findings: [],
  exceptions: [{ id: 'e', vulnerability: 'CVE-1', package: 'p', reason: 'Zoë décided', approvedBy: 'Zoë', approvedAt: '', expiresAt: '' }],
  policy: DEFAULT_POLICY,
};

describe('release record signature', () => {
  it('is accepted by node crypto and by WebCrypto', async () => {
    const signer = await createSigner(newSigningKey());
    const signed = signer.sign(record);
    assert.equal(signer.verify(signed), true);
    assert.deepEqual(await verifyRecord(signed, signer.publicKey), { ok: true });
    assert.deepEqual(readRecord(signed), record);
  });

  it('fails when one character of the record changes', async () => {
    const signer = await createSigner(newSigningKey());
    const signed = signer.sign(record);
    const bytes = fromBase64(signed.payload);
    for (const at of [0, 60, bytes.length - 2]) {
      const copy = Uint8Array.from(bytes);
      copy[at] = copy[at]! ^ 1;
      const altered = { ...signed, payload: toBase64(copy) };
      assert.equal(signer.verify(altered), false);
      assert.equal((await verifyRecord(altered, signer.publicKey)).ok, false);
    }
  });

  it('fails for another key, another payload type, a missing signature and junk', async () => {
    const signer = await createSigner(newSigningKey());
    const other = await createSigner(newSigningKey());
    const signed = signer.sign(record);
    assert.equal((await verifyRecord(signed, other.publicKey)).ok, false);
    assert.equal((await verifyRecord({ ...signed, payloadType: 'text/plain' }, signer.publicKey)).ok, false);
    assert.equal((await verifyRecord({ ...signed, signatures: [] }, signer.publicKey)).ok, false);
    assert.equal((await verifyRecord({ ...signed, payload: '%%%' }, signer.publicKey)).ok, false);
    // A signature from one key relabelled with the id of another.
    const relabelled = { ...signed, signatures: [{ ...signed.signatures[0]!, keyid: other.keyid }] };
    assert.equal((await verifyRecord(relabelled, other.publicKey)).ok, false);
  });

  it('follows the DSSE encoding', () => {
    const bytes = signingBytes('http://example.com/HelloWorld', new TextEncoder().encode('hello world'));
    assert.equal(new TextDecoder().decode(bytes), 'DSSEv1 29 http://example.com/HelloWorld 11 hello world');
  });

  it('creates one private key file and keeps using it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'autodeploy-test-'));
    const first = await loadSigner(null, dir);
    const second = await loadSigner(null, dir);
    assert.equal(first.keyid, second.keyid);
    assert.equal(statSync(path.join(dir, 'signing-key.pem')).mode & 0o777, 0o600);
  });
});

describe('inventory hash', () => {
  const a: Component = { name: 'a', version: '1', type: 'npm', licence: 'MIT', purl: null };
  const b: Component = { name: 'b', version: '2', type: 'npm', licence: null, purl: null };
  it('ignores order and notices any change', async () => {
    assert.equal(await inventoryHash([a, b]), await inventoryHash([b, a]));
    assert.notEqual(await inventoryHash([a, b]), await inventoryHash([a, { ...b, version: '2.0' }]));
    assert.notEqual(await inventoryHash([a, b]), await inventoryHash([a]));
  });
});
