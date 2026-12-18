import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { encodeRecord, keyId, PAYLOAD_TYPE, signingBytes, toBase64 } from '../../shared/record.ts';
import type { ReleaseRecord, SignedRecord } from '../../shared/types.ts';

export interface Signer {
  keyid: string;
  /** Base64 SPKI. Safe to share: it can only check signatures. */
  publicKey: string;
  sign(record: ReleaseRecord): SignedRecord;
  verify(signed: SignedRecord): boolean;
}

export const newSigningKey = (): string =>
  generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

export async function createSigner(pem: string): Promise<Signer> {
  const privateKey: KeyObject = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The signing key has to be an Ed25519 key.');
  const publicKey = createPublicKey(privateKey);
  const spki = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }));
  const keyid = await keyId(spki);
  return {
    keyid,
    publicKey: toBase64(spki),
    sign(record) {
      const payload = encodeRecord(record);
      const sig = sign(null, signingBytes(PAYLOAD_TYPE, payload), privateKey);
      return {
        payloadType: PAYLOAD_TYPE,
        payload: toBase64(payload),
        signatures: [{ keyid, sig: sig.toString('base64') }],
      };
    },
    verify(signed) {
      const signature = signed.signatures.find((s) => s.keyid === keyid);
      if (!signature || signed.payloadType !== PAYLOAD_TYPE) return false;
      const bytes = signingBytes(signed.payloadType, Buffer.from(signed.payload, 'base64'));
      return verify(null, bytes, publicKey, Buffer.from(signature.sig, 'base64'));
    },
  };
}

/** Uses the configured key, or creates one that only this user can read. */
export async function loadSigner(configured: string | null, dataDir: string): Promise<Signer> {
  if (configured) return createSigner(configured);
  const file = path.join(dataDir, 'signing-key.pem');
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  try {
    // "wx" fails when the file exists, so a key is never overwritten.
    await fs.writeFile(file, newSigningKey(), { mode: 0o600, flag: 'wx' });
    console.log(`Created a signing key at ${file}. Back it up: old records can only be checked against its public half.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return createSigner(await fs.readFile(file, 'utf8'));
}
