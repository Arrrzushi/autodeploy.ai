import { encodeRecord, keyId, PAYLOAD_TYPE, signingBytes, toBase64 } from '../../../shared/record.ts';
import type { ReleaseRecord, SignedRecord } from '../../../shared/types.ts';

/*
 * Sample records are signed for real, with a key made in this tab and forgotten
 * when it closes. A server signs with its own lasting key instead.
 */

let pair: Promise<{ key: CryptoKey; publicKey: string; id: string }> | null = null;

function tabKey() {
  pair ??= (async () => {
    const made = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', made.publicKey));
    return { key: made.privateKey, publicKey: toBase64(spki), id: await keyId(spki) };
  })();
  return pair;
}

export interface Issued {
  signed: SignedRecord;
  publicKey: string;
}

export async function signSample(record: ReleaseRecord): Promise<Issued> {
  const { key, publicKey, id } = await tabKey();
  const payload = encodeRecord(record);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, signingBytes(PAYLOAD_TYPE, payload)));
  return {
    signed: { payloadType: PAYLOAD_TYPE, payload: toBase64(payload), signatures: [{ keyid: id, sig: toBase64(sig) }] },
    publicKey,
  };
}
