import type { Component, Finding, Severity } from './types.ts';

/*
 * Readers for the two scanner formats: SPDX 2.3 JSON from Syft and schema 2
 * JSON from Trivy. Both throw when the file is not what it claims to be. A
 * reader that answers "zero problems" to a broken file is worse than none.
 */

export class ScanFormatError extends Error {
  override name = 'ScanFormatError';
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function parse(raw: string | unknown, tool: string): Json {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ScanFormatError(`${tool} did not write valid JSON.`);
    }
  }
  if (!isObject(value)) throw new ScanFormatError(`${tool} wrote an empty result.`);
  return value;
}

function typeFromPurl(purl: string | null): string {
  const type = purl?.match(/^pkg:([a-z0-9.+-]+)\//i)?.[1]?.toLowerCase();
  return type ?? 'other';
}

function licenceOf(pkg: Json): string | null {
  for (const key of ['licenseConcluded', 'licenseDeclared']) {
    const value = text(pkg[key]);
    if (value && value !== 'NOASSERTION' && value !== 'NONE') return value.replace(/LicenseRef-/g, '');
  }
  return null;
}

export function parseSpdx(raw: string | unknown): Component[] {
  const doc = parse(raw, 'Syft');
  if (!text(doc.spdxVersion)?.startsWith('SPDX-2')) {
    throw new ScanFormatError('The inventory is not an SPDX 2 document.');
  }
  if (!Array.isArray(doc.packages)) throw new ScanFormatError('The inventory has no package list.');
  // The image itself is listed as a package too. Leave it out.
  const described = new Set<unknown>(Array.isArray(doc.documentDescribes) ? doc.documentDescribes : []);
  for (const rel of Array.isArray(doc.relationships) ? doc.relationships : []) {
    if (isObject(rel) && rel.relationshipType === 'DESCRIBES') described.add(rel.relatedSpdxElement);
  }
  const seen = new Map<string, Component>();
  for (const pkg of doc.packages) {
    if (!isObject(pkg) || described.has(pkg.SPDXID)) continue;
    const name = text(pkg.name);
    if (!name) continue;
    const refs = Array.isArray(pkg.externalRefs) ? pkg.externalRefs : [];
    const purlRef = refs.find((r) => isObject(r) && r.referenceType === 'purl');
    const purl = isObject(purlRef) ? text(purlRef.referenceLocator) : null;
    const component: Component = {
      name,
      version: text(pkg.versionInfo) ?? 'unknown',
      type: typeFromPurl(purl),
      licence: licenceOf(pkg),
      purl,
    };
    seen.set(`${component.type}/${name}@${component.version}`, component);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

const LEVELS: Record<string, Severity> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
};

export function parseTrivy(
  raw: string | unknown,
  exploited: ReadonlySet<string> | null = null,
): { findings: Finding[]; targets: number } {
  const doc = parse(raw, 'Trivy');
  if (doc.SchemaVersion !== 2) throw new ScanFormatError('The scan is not Trivy schema version 2.');
  if (doc.Results !== undefined && doc.Results !== null && !Array.isArray(doc.Results)) {
    throw new ScanFormatError('The scan has an unreadable result list.');
  }
  // Trivy leaves Results out when it recognised nothing. That is zero targets, not zero problems.
  const results = (doc.Results ?? []) as unknown[];
  const findings = new Map<string, Finding>();
  let targets = 0;
  for (const result of results) {
    if (!isObject(result)) throw new ScanFormatError('The scan has an unreadable result.');
    targets += 1;
    const list = result.Vulnerabilities ?? [];
    if (!Array.isArray(list)) throw new ScanFormatError('The scan has an unreadable vulnerability list.');
    for (const v of list) {
      const id = isObject(v) ? text(v.VulnerabilityID) : null;
      const pkg = isObject(v) ? text(v.PkgName) : null;
      if (!isObject(v) || !id || !pkg) throw new ScanFormatError('The scan has a vulnerability without an id or package.');
      const installed = text(v.InstalledVersion) ?? 'unknown';
      findings.set(`${id}|${pkg}|${installed}`, {
        id,
        package: pkg,
        installed,
        fixed: text(v.FixedVersion),
        severity: LEVELS[String(v.Severity).toUpperCase()] ?? 'unknown',
        title: text(v.Title) ?? id,
        url: text(v.PrimaryURL),
        exploited: exploited ? exploited.has(id) : null,
      });
    }
  }
  return { findings: [...findings.values()], targets };
}
