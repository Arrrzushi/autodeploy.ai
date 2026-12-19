import { REPORT_LIMITS, type Report } from '../../../shared/hosted.ts';
import { inventoryHash } from '../../../shared/record.ts';
import {
  GATES,
  SEVERITIES,
  type Component,
  type DockerfileLine,
  type Evidence,
  type Finding,
  type GateId,
  type PlanEvidence,
  type SmokeCheck,
} from '../../../shared/types.ts';
import { checkPath, checkPort } from '../../../shared/validate.ts';
import { RequestError } from '../errors.ts';
import type { ExploitedList } from '../scan.ts';

/*
 * Reads what a job reports. The job ran a stranger's code, so every value is
 * treated as if that code had written it: shapes and sizes are checked, text is
 * cleaned, unknown keys are dropped, and whatever can be worked out here is
 * worked out here instead of being copied.
 */

type Json = Record<string, unknown>;

const refuse = (what: string) => new RequestError(422, `The report was refused: ${what}.`);

function object(value: unknown, what: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw refuse(`${what} is not an object`);
  return value as Json;
}

function list(value: unknown, most: number, what: string): unknown[] {
  if (!Array.isArray(value)) throw refuse(`${what} is not a list`);
  if (value.length > most) throw refuse(`${what} has more than ${most} entries`);
  return value;
}

/** Control characters, text direction tricks and half characters go. PostgreSQL would refuse some of them too. */
const clean = (value: string): string =>
  value
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]|\p{Surrogate}/gu, '');

function text(value: unknown, most: number, what: string): string {
  if (typeof value !== 'string') throw refuse(`${what} is not text`);
  return clean(value.slice(0, most));
}
const textOrNull = (value: unknown, most: number, what: string): string | null => (value === null || value === undefined ? null : text(value, most, what) || null);

function needed(value: unknown, most: number, what: string): string {
  const out = text(value, most, what).trim();
  if (out === '') throw refuse(`${what} is empty`);
  return out;
}

function whole(value: unknown, most: number, what: string): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > most) throw refuse(`${what} is not a whole number in range`);
  return value as number;
}

function choice<T extends string>(value: unknown, choices: readonly T[], what: string): T {
  const found = choices.find((c) => c === value);
  if (!found) throw refuse(`${what} is unknown`);
  return found;
}

/** Only web links. A "javascript:" address must never become something to click. */
function link(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export interface ReadReport extends Omit<Report, 'evidence' | 'logs' | 'screenshot' | 'progress' | 'last'> {
  last: boolean;
  progress: number;
  logs: string[];
}

/** The envelope. Evidence is read separately, once we know which run and gate it belongs to. */
export function readReport(body: unknown): ReadReport & { evidence: unknown; screenshot: unknown } {
  const raw = object(body, 'the report');
  const state = choice(raw.state, ['running', 'finished', 'failed'] as const, 'the state');
  const progress = raw.progress ?? 0;
  if (typeof progress !== 'number' || !(progress >= 0 && progress <= 1)) throw refuse('the progress is not from 0 to 1');
  return {
    seq: whole(raw.seq, 100_000, 'the number'),
    gate: choice(raw.gate, GATES, 'the gate'),
    state,
    last: raw.last === true || state === 'failed',
    progress,
    logs: list(raw.logs ?? [], REPORT_LIMITS.logLines, 'the log').map((l) => text(l, REPORT_LIMITS.logChars, 'a log line')),
    reason: raw.reason === undefined ? undefined : needed(raw.reason, 600, 'the reason'),
    commit: raw.commit === undefined ? undefined : text(raw.commit, 64, 'the commit'),
    subject: raw.subject === undefined ? undefined : text(raw.subject, 200, 'the commit message'),
    evidence: raw.evidence,
    screenshot: raw.screenshot,
  };
}

function readPlan(raw: Json, asked: { port: number | null; healthPath: string | null }): PlanEvidence {
  const port = checkPort(raw.port);
  const healthPath = checkPath(raw.healthPath);
  if (!port.ok || !healthPath.ok) throw refuse('the plan has no valid port or health path');
  if ((asked.port ?? port.value) !== port.value || (asked.healthPath ?? healthPath.value) !== healthPath.value) throw refuse('the plan is not the one that was asked for');
  const dockerfile = list(raw.dockerfile, 400, 'the Dockerfile').map((l): DockerfileLine => {
    const line = object(l, 'a Dockerfile line');
    return { code: text(line.code, 2000, 'a Dockerfile line'), reason: text(line.reason, 300, 'a reason') };
  });
  return {
    stack: needed(raw.stack, 40, 'the stack'),
    source: choice(raw.source, ['repository', 'template'] as const, 'the source of the Dockerfile'),
    facts: list(raw.facts, 12, 'the facts').map((f) => {
      const fact = object(f, 'a fact');
      return { label: needed(fact.label, 40, 'a label'), value: text(fact.value, 200, 'a value') };
    }),
    port: port.value,
    healthPath: healthPath.value,
    dockerfile,
  };
}

/** The job says what came back. Whether that is good enough is decided from the answer, not from its word. */
function readSmoke(raw: Json, healthPath: string): { checks: SmokeCheck[] } {
  const names = [`GET ${healthPath}`, ...(healthPath === '/' ? [] : ['GET /']), 'Container stays up'];
  const given = list(raw.checks, 3, 'the smoke test').map((c) => object(c, 'a check'));
  if (given.length !== names.length) throw refuse('the smoke test is not complete');
  return {
    checks: names.map((name, i) => {
      const check = given[i]!;
      if (check.name !== name) throw refuse('the smoke test has the wrong checks');
      const actual = needed(check.actual, 40, 'a result');
      const status = /^\d{3}$/.test(actual) ? Number(actual) : null;
      const [expected, ok] =
        i === 0
          ? ['200 to 299', status !== null && status >= 200 && status < 300]
          : name === 'GET /'
            ? ['below 500', status !== null && status < 500]
            : ['running', actual === 'running'];
      return { name, expected, actual, ok, ms: check.ms === null || check.ms === undefined ? null : whole(check.ms, 600_000, 'a duration') };
    }),
  };
}

async function readInventory(raw: Json): Promise<NonNullable<Evidence['inventory']>> {
  const components = list(raw.components, REPORT_LIMITS.components, 'the inventory').map((c): Component => {
    const item = object(c, 'a component');
    return {
      name: needed(item.name, 300, 'a component name'),
      version: needed(item.version, 200, 'a component version'),
      type: needed(item.type, 40, 'a component type'),
      licence: textOrNull(item.licence, 500, 'a licence'),
      purl: textOrNull(item.purl, 500, 'a package address'),
    };
  });
  return { components, tool: needed(raw.tool, 40, 'the tool'), hash: await inventoryHash(components) };
}

function readFindings(raw: Json, exploited: ExploitedList | null, now: Date): NonNullable<Evidence['vulnerabilities']> {
  const findings = list(raw.findings, REPORT_LIMITS.findings, 'the scan').map((f): Finding => {
    const item = object(f, 'a finding');
    const id = needed(item.id, 80, 'a vulnerability id');
    return {
      id,
      package: needed(item.package, 300, 'a package name'),
      installed: needed(item.installed, 200, 'an installed version'),
      fixed: textOrNull(item.fixed, 300, 'a fixed version'),
      severity: choice(item.severity, SEVERITIES, 'a severity'),
      title: text(item.title, 300, 'a title') || id,
      url: link(item.url),
      exploited: exploited ? exploited.ids.has(id) : null,
    };
  });
  return {
    findings,
    tool: needed(raw.tool, 40, 'the tool'),
    targets: whole(raw.targets, 100_000, 'the number of targets'),
    scannedAt: now.toISOString(),
    exploitedListDate: exploited?.date ?? null,
  };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Accepts a whole PNG of a normal size. It is only ever served as an image. */
export function readScreenshot(value: unknown): Buffer | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > Math.ceil(REPORT_LIMITS.screenshotBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw refuse('the screenshot is not a small base64 image');
  }
  const bytes = Buffer.from(value, 'base64');
  const end = bytes.subarray(-8, -4).toString('latin1');
  if (bytes.length < 60 || !bytes.subarray(0, 8).equals(PNG) || bytes.subarray(12, 16).toString('latin1') !== 'IHDR' || end !== 'IEND') throw refuse('the screenshot is not a PNG');
  if (bytes.readUInt32BE(16) > 2000 || bytes.readUInt32BE(20) > 2000) throw refuse('the screenshot is too large');
  return bytes;
}

export interface EvidenceContext {
  runId: string;
  asked: { port: number | null; healthPath: string | null };
  /** From the plan that was accepted earlier. */
  healthPath: string;
  exploited: ExploitedList | null;
  hasScreenshot: boolean;
  now: Date;
}

export async function readEvidence(gate: GateId, value: unknown, context: EvidenceContext): Promise<Partial<Evidence>> {
  const raw = object(value, 'the evidence');
  switch (gate) {
    case 'plan':
      return { plan: readPlan(raw, context.asked) };
    case 'build': {
      const digest = text(raw.imageDigest, 80, 'the image digest');
      if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw refuse('the image digest is not valid');
      const sizeBytes = raw.sizeBytes === null ? null : whole(raw.sizeBytes, 1e12, 'the image size');
      return { build: { imageDigest: digest, imageRef: `autodeploy/${context.runId}:run`, sizeBytes } };
    }
    case 'smoke':
      return { smoke: readSmoke(raw, context.healthPath) };
    case 'inventory':
      return { inventory: await readInventory(raw) };
    case 'vulnerabilities':
      return { vulnerabilities: readFindings(raw, context.exploited, context.now) };
    case 'preview': {
      const proof = object(raw.proof, 'the preview');
      const takenAt = context.now.toISOString();
      return {
        preview: {
          url: null,
          expiresAt: takenAt,
          stoppedAt: takenAt,
          proof: {
            path: '/',
            status: whole(proof.status, 599, 'the status'),
            contentType: textOrNull(proof.contentType, 100, 'the content type'),
            ms: whole(proof.ms, 600_000, 'a duration'),
            text: textOrNull(proof.text, 1000, 'the answer'),
            screenshot: context.hasScreenshot,
            takenAt,
          },
        },
      };
    }
  }
}
