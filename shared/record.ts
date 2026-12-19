import { checkVulnerabilities } from './policy.ts';
import { GATES, type Component, type Policy, type ReleaseRecord, type Run, type SignedRecord } from './types.ts';

/*
 * The release record and its signature.
 *
 * Records are wrapped in a DSSE envelope, the format used by in-toto and
 * Sigstore. The signature covers the exact bytes of the payload, so there is no
 * need to agree on how to order JSON keys. Checking uses WebCrypto, which both
 * Node and current browsers have, so a reader can check a record on their own
 * machine without trusting this server.
 */

export const PAYLOAD_TYPE = 'application/vnd.autodeploy.release+json';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One line per component, sorted by code unit, so the hash does not depend on scan order. */
export function inventoryText(components: readonly Component[]): string {
  return components
    .map((c) => [c.type, c.name, c.version, c.licence ?? ''].join('\t'))
    .sort()
    .join('\n');
}

export const inventoryHash = async (components: readonly Component[]): Promise<string> =>
  `sha256:${await sha256Hex(inventoryText(components))}`;

export const REPORTED_STATEMENT =
  'A GitHub Actions job ran the gates and reported this evidence. The signer checked which job sent it and applied the policy to it. The signer did not build, start or scan the image itself. Nothing was deployed.';

/** DSSE pre-authentication encoding: the bytes that are actually signed. */
export function signingBytes(payloadType: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const type = encoder.encode(payloadType);
  const head = encoder.encode(`DSSEv1 ${type.length} ${payloadType} ${payload.length} `);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
}

export function encodeRecord(record: ReleaseRecord): Uint8Array {
  return encoder.encode(JSON.stringify(record));
}

export function readRecord(signed: SignedRecord): ReleaseRecord {
  const record = JSON.parse(decoder.decode(fromBase64(signed.payload))) as ReleaseRecord;
  if (record.schema !== 'autodeploy.release/1') throw new Error('This is not a release record.');
  return record;
}

/** Short name for a public key: the start of the SHA-256 of its SPKI bytes. */
export const keyId = async (spki: Uint8Array<ArrayBuffer>): Promise<string> => (await sha256Hex(spki)).slice(0, 16);

export type Check = { ok: true } | { ok: false; reason: string };

/** Checks a signed record against a public key given as base64 SPKI. Never throws. */
export async function verifyRecord(signed: SignedRecord, publicKey: string): Promise<Check> {
  try {
    if (signed.payloadType !== PAYLOAD_TYPE) return { ok: false, reason: 'The payload is not a release record.' };
    const spki = fromBase64(publicKey);
    const id = await keyId(spki);
    const signature = signed.signatures.find((s) => s.keyid === id);
    if (!signature) return { ok: false, reason: 'The record was signed with a different key.' };
    const key = await crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
    const good = await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      fromBase64(signature.sig),
      signingBytes(signed.payloadType, fromBase64(signed.payload)),
    );
    if (!good) return { ok: false, reason: 'The record was changed after it was signed.' };
    readRecord(signed);
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.name === 'NotSupportedError') {
      return { ok: false, reason: 'This browser cannot check Ed25519 signatures.' };
    }
    return { ok: false, reason: 'The record could not be read.' };
  }
}

/**
 * Builds the record of a run whose gates have all passed. Throws when anything
 * is missing: a release record with gaps must not exist.
 */
export function buildRecord(run: Run, policy: Policy, now: Date): ReleaseRecord {
  const { build, inventory, vulnerabilities } = run.evidence;
  const shut = GATES.find((id) => run.gates[id].status !== 'passed');
  if (shut) throw new Error(`The ${shut} gate has not passed.`);
  if (!run.commit || !build || !inventory || !vulnerabilities) throw new Error('The run has missing evidence.');
  const verdict = checkVulnerabilities(vulnerabilities, policy, run.exceptions, now);
  if (!verdict.pass) throw new Error('The findings do not meet the policy.');
  const used = new Set(verdict.decisions.map((d) => d.exception?.id).filter(Boolean));
  return {
    schema: 'autodeploy.release/1',
    runId: run.id,
    sample: run.sample,
    repoUrl: run.repoUrl,
    ref: run.ref,
    commit: run.commit,
    releasedAt: now.toISOString(),
    image: { ref: build.imageRef, digest: build.imageDigest },
    inventory: { tool: inventory.tool, components: inventory.components.length, hash: inventory.hash },
    gates: GATES.map((id) => ({
      id,
      startedAt: run.gates[id].startedAt ?? now.toISOString(),
      endedAt: run.gates[id].endedAt ?? now.toISOString(),
    })),
    scan: {
      tool: vulnerabilities.tool,
      scannedAt: vulnerabilities.scannedAt,
      exploitedListDate: vulnerabilities.exploitedListDate,
    },
    findings: verdict.decisions.map((d) => ({
      ...d.finding,
      decision: d.decision === 'exception' ? 'exception' : 'recorded',
    })),
    exceptions: run.exceptions.filter((e) => used.has(e.id)),
    policy,
    ...(run.runner ? { reportedBy: { ...run.runner, statement: REPORTED_STATEMENT } } : {}),
  };
}
