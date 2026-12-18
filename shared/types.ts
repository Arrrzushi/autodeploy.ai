/** Types used by the API server and the web app. */

export const GATES = ['plan', 'build', 'smoke', 'inventory', 'vulnerabilities', 'preview'] as const;
export type GateId = (typeof GATES)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * hold: never passes. exception: passes only with a written, dated exception.
 * record: passes, and goes on the release record.
 */
export type SeverityRule = 'hold' | 'exception' | 'record';

export interface Policy {
  version: 1;
  severities: Record<Severity, SeverityRule>;
  /** What to do with findings on the known exploited list. */
  exploited: 'hold' | 'follow';
  /** What to do when no fixed version has been published. */
  unfixed: 'follow' | 'record';
  /** SPDX licence identifiers that hold the inventory gate. */
  deniedLicences: string[];
  /** Longest life of an exception, in days. */
  maxExceptionDays: number;
}

export interface Exception {
  id: string;
  /** Vulnerability id the exception covers, for example CVE-2026-4800. */
  vulnerability: string;
  /** Package name, so one advisory in two packages needs two decisions. */
  package: string;
  reason: string;
  approvedBy: string;
  approvedAt: string;
  expiresAt: string;
}

export interface Component {
  name: string;
  version: string;
  /** npm, apk, deb, pypi, go-module and so on. */
  type: string;
  licence: string | null;
  purl: string | null;
}

export interface Finding {
  id: string;
  package: string;
  installed: string;
  fixed: string | null;
  severity: Severity;
  title: string;
  url: string | null;
  /** null means the known exploited list was not available when we checked. */
  exploited: boolean | null;
}

export interface DockerfileLine {
  code: string;
  reason: string;
}

export interface PlanEvidence {
  stack: string;
  source: 'repository' | 'template' | 'model';
  facts: { label: string; value: string }[];
  port: number;
  healthPath: string;
  dockerfile: DockerfileLine[];
}

export interface BuildEvidence {
  imageDigest: string;
  imageRef: string;
  sizeBytes: number | null;
}

export interface SmokeCheck {
  name: string;
  expected: string;
  actual: string;
  ok: boolean;
  ms: number | null;
}

export interface InventoryEvidence {
  components: Component[];
  tool: string;
  /** SHA-256 over the sorted component list. See record.ts. */
  hash: string;
}

export interface VulnerabilityEvidence {
  findings: Finding[];
  tool: string;
  /** Number of things the scanner looked at. Zero means no evidence. */
  targets: number;
  scannedAt: string;
  exploitedListDate: string | null;
}

export interface PreviewEvidence {
  url: string | null;
  expiresAt: string;
  stoppedAt?: string;
}

export interface Evidence {
  plan?: PlanEvidence;
  build?: BuildEvidence;
  smoke?: { checks: SmokeCheck[] };
  inventory?: InventoryEvidence;
  vulnerabilities?: VulnerabilityEvidence;
  preview?: PreviewEvidence;
}

export type GateStatus = 'waiting' | 'running' | 'passed' | 'held' | 'failed';

export interface GateState {
  status: GateStatus;
  /** 0 to 1. Measured where the tool reports it, otherwise only 0 and 1. */
  progress: number;
  startedAt?: string;
  endedAt?: string;
  /** Short plain sentences: why the gate is shut. */
  reasons: string[];
}

export interface LogLine {
  gate: GateId;
  at: string;
  text: string;
}

export type RunStatus = 'queued' | 'running' | 'held' | 'failed' | 'released' | 'stopped';

export interface Run {
  id: string;
  sample: boolean;
  repoUrl: string;
  repoName: string;
  ref: string;
  commit: string | null;
  subject: string | null;
  previewHours: number;
  database: boolean;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  gates: Record<GateId, GateState>;
  evidence: Evidence;
  exceptions: Exception[];
  /** The policy a released run was judged by. Later policies do not change what happened. */
  policy?: Policy;
  logs: LogLine[];
}

export interface RecordFinding extends Finding {
  decision: 'recorded' | 'exception';
}

export interface ReleaseRecord {
  schema: 'autodeploy.release/1';
  runId: string;
  sample: boolean;
  repoUrl: string;
  ref: string;
  commit: string;
  releasedAt: string;
  image: { ref: string; digest: string };
  inventory: { tool: string; components: number; hash: string };
  gates: { id: GateId; startedAt: string; endedAt: string }[];
  scan: { tool: string; scannedAt: string; exploitedListDate: string | null };
  findings: RecordFinding[];
  exceptions: Exception[];
  policy: Policy;
}

/** DSSE envelope: the signature covers the payload type and the payload bytes. */
export interface SignedRecord {
  payloadType: string;
  payload: string;
  signatures: { keyid: string; sig: string }[];
}
