import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_POLICY } from '../../shared/policy.ts';
import type { Policy, Run, SignedRecord } from '../../shared/types.ts';
import { checkPolicy } from '../../shared/validate.ts';

export interface Store {
  saveRun(run: Run): Promise<void>;
  getRun(id: string): Promise<Run | null>;
  listRuns(limit?: number): Promise<Run[]>;
  getPolicy(): Promise<Policy>;
  savePolicy(policy: Policy): Promise<void>;
  saveRecord(runId: string, record: SignedRecord): Promise<void>;
  getRecord(runId: string): Promise<SignedRecord | null>;
  close(): Promise<void>;
}

export const RUN_ID = /^[a-z0-9]{12}$/;
export const newRunId = (): string => randomUUID().replaceAll('-', '').slice(0, 12);

/** Plain JSON files. Enough for one machine, and needs no database. */
export async function fileStore(dir: string): Promise<Store> {
  const runs = path.join(dir, 'runs');
  const records = path.join(dir, 'records');
  await Promise.all([runs, records].map((d) => fs.mkdir(d, { recursive: true })));
  const read = async <T>(file: string): Promise<T | null> => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  // Write beside the target and rename, so a crash never leaves half a file.
  const write = async (file: string, value: unknown) => {
    const temp = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value));
    await fs.rename(temp, file);
  };
  const at = (folder: string, id: string) => {
    if (!RUN_ID.test(id)) throw new Error('That is not a run id.');
    return path.join(folder, `${id}.json`);
  };
  return {
    saveRun: (run) => write(at(runs, run.id), run),
    getRun: async (id) => (RUN_ID.test(id) ? read<Run>(at(runs, id)) : null),
    async listRuns(limit = 100) {
      const names = (await fs.readdir(runs)).filter((f) => f.endsWith('.json'));
      const all = await Promise.all(names.map((f) => read<Run>(path.join(runs, f))));
      return all
        .filter((r): r is Run => r !== null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },
    getPolicy: async () => (await read<Policy>(path.join(dir, 'policy.json'))) ?? DEFAULT_POLICY,
    savePolicy: (policy) => write(path.join(dir, 'policy.json'), policy),
    saveRecord: (runId, record) => write(at(records, runId), record),
    getRecord: async (runId) => (RUN_ID.test(runId) ? read<SignedRecord>(at(records, runId)) : null),
    close: async () => {},
  };
}

/** PostgreSQL does not keep the order of keys, and the page compares policies as text. */
export const storedPolicy = (data: unknown): Policy => {
  const policy = checkPolicy(data);
  if (!policy.ok) throw new Error(`The stored policy is not valid. ${policy.error}`);
  return policy.value;
};

export const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as object;

/** PostgreSQL through Prisma. Loaded only when DATABASE_URL is set. */
export async function prismaStore(url: string): Promise<Store> {
  const [{ PrismaClient }, { PrismaPg }] = await Promise.all([
    import('./generated/prisma/client.ts'),
    import('@prisma/adapter-pg'),
  ]);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  await db.$connect();
  return {
    async saveRun(run) {
      const row = { repoName: run.repoName, status: run.status, createdAt: new Date(run.createdAt), data: json(run) };
      await db.run.upsert({ where: { id: run.id }, create: { id: run.id, ...row }, update: row });
    },
    async getRun(id) {
      const row = await db.run.findUnique({ where: { id } });
      return row ? (row.data as unknown as Run) : null;
    },
    async listRuns(limit = 100) {
      const rows = await db.run.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
      return rows.map((r) => r.data as unknown as Run);
    },
    async getPolicy() {
      const row = await db.policyVersion.findFirst({ orderBy: { id: 'desc' } });
      return row ? storedPolicy(row.data) : DEFAULT_POLICY;
    },
    async savePolicy(policy) {
      await db.policyVersion.create({ data: { data: json(policy) } });
    },
    async saveRecord(runId, record) {
      await db.record.create({ data: { runId, envelope: json(record) } });
    },
    async getRecord(runId) {
      const row = await db.record.findUnique({ where: { runId } });
      return row ? (row.envelope as unknown as SignedRecord) : null;
    },
    close: () => db.$disconnect(),
  };
}
