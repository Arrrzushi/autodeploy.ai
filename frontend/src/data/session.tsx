import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HostedStatus } from '../../../shared/hosted.ts';
import { DEFAULT_POLICY, makeException, type ExceptionDraft } from '../../../shared/policy.ts';
import type { Exception, Policy, Run } from '../../../shared/types.ts';
import { checkPolicy } from '../../../shared/validate.ts';
import { deriveRun } from '../sample/derive.ts';
import { RECORDINGS } from '../sample/recordings.ts';
import { Api, ApiError, HostedApi, type ServerStatus } from './api.ts';

/*
 * The page works in one of two ways. With a server it shows real runs. Without
 * one it shows the sample runs, with a policy and exceptions kept in this
 * browser. Nothing here mixes the two.
 */

export interface ServerAddress {
  url: string;
  token: string;
}

type Link =
  | { state: 'none' }
  | { state: 'connecting'; address: ServerAddress }
  | { state: 'connected'; address: ServerAddress; api: Api; status: ServerStatus }
  | { state: 'failed'; address: ServerAddress; error: string };

export interface Session {
  link: Link;
  /** Null in sample mode. */
  api: Api | null;
  /** Set when the server is a hosted site, where visitors may look but only the owner decides. */
  hosted: { api: HostedApi; status: HostedStatus } | null;
  /** False on a hosted site without the owner's token. */
  mayDecide: boolean;
  policy: Policy;
  savePolicy: (policy: Policy) => Promise<void>;
  sampleExceptions: Readonly<Record<string, Exception[]>>;
  addSampleException: (runId: string, draft: ExceptionDraft) => void;
  resetSample: () => void;
  connect: (address: ServerAddress) => Promise<string | null>;
  disconnect: () => void;
}

const Context = createContext<Session | null>(null);

export function useSession(): Session {
  const session = use(Context);
  if (!session) throw new Error('useSession needs a SessionProvider.');
  return session;
}

/** Storage can be switched off or hold old data. Either way the page starts clean. */
function load<T>(store: Storage, key: string, read: (value: unknown) => T | null, fallback: T): T {
  try {
    const raw = store.getItem(key);
    return raw === null ? fallback : (read(JSON.parse(raw)) ?? fallback);
  } catch {
    return fallback;
  }
}
function save(store: Storage, key: string, value: unknown): void {
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows may refuse. The change still applies until the tab closes.
  }
}

const readPolicy = (value: unknown): Policy | null => {
  const result = checkPolicy(value);
  return result.ok ? result.value : null;
};
const readExceptions = (value: unknown): Record<string, Exception[]> | null =>
  typeof value === 'object' && value !== null && Object.values(value).every(Array.isArray) ? (value as Record<string, Exception[]>) : null;

/** The server this page was built for. Empty when it was built to stand alone. */
export const BUILT_IN = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

function firstAddress(): ServerAddress | null {
  const url = load(localStorage, 'autodeploy.server', (v) => (typeof v === 'string' ? v : null), BUILT_IN);
  // The token is kept for this tab only.
  const token = load(sessionStorage, 'autodeploy.token', (v) => (typeof v === 'string' ? v : null), '');
  return url ? { url, token } : null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');

export function SessionProvider({ children }: { children: ReactNode }) {
  const [link, setLink] = useState<Link>(() => {
    const address = firstAddress();
    return address ? { state: 'connecting', address } : { state: 'none' };
  });
  const [samplePolicy, setSamplePolicy] = useState(() => load(localStorage, 'autodeploy.policy', readPolicy, DEFAULT_POLICY));
  const [serverPolicy, setServerPolicy] = useState<Policy | null>(null);
  const [sampleExceptions, setSampleExceptions] = useState(() => load(localStorage, 'autodeploy.exceptions', readExceptions, {}));

  const open = useCallback(async (address: ServerAddress): Promise<string | null> => {
    try {
      const plain = new Api(address.url, address.token);
      const status = await plain.status();
      const api = status.hosted ? new HostedApi(address.url, address.token) : plain;
      // Reading the policy also proves that the token is accepted.
      const policy = await api.policy();
      setServerPolicy(policy);
      setLink({ state: 'connected', address, api, status });
      save(localStorage, 'autodeploy.server', address.url);
      save(sessionStorage, 'autodeploy.token', address.token || null);
      return null;
    } catch (error) {
      const text = error instanceof ApiError && error.status === 401 && !address.token ? 'This server needs an access token.' : message(error);
      setLink({ state: 'failed', address, error: text });
      return text;
    }
  }, []);

  useEffect(() => {
    const address = firstAddress();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes only after the server has answered
    if (address) void open(address);
  }, [open]);

  const api = link.state === 'connected' ? link.api : null;
  const hosted = useMemo(
    () => (link.state === 'connected' && link.status.hosted && link.api instanceof HostedApi ? { api: link.api, status: link.status.hosted } : null),
    [link],
  );

  const value = useMemo<Session>(
    () => ({
      link,
      api,
      hosted,
      mayDecide: !hosted || hosted.status.owner,
      policy: api ? (serverPolicy ?? DEFAULT_POLICY) : samplePolicy,
      async savePolicy(policy) {
        if (api) {
          setServerPolicy(await api.savePolicy(policy));
          return;
        }
        setSamplePolicy(policy);
        save(localStorage, 'autodeploy.policy', policy);
      },
      sampleExceptions,
      addSampleException(runId, draft) {
        const added = makeException(draft, `${runId}-${Date.now().toString(36)}`, new Date());
        const others = (sampleExceptions[runId] ?? []).filter((e) => e.vulnerability !== added.vulnerability || e.package !== added.package);
        const next = { ...sampleExceptions, [runId]: [...others, added] };
        setSampleExceptions(next);
        save(localStorage, 'autodeploy.exceptions', next);
      },
      resetSample() {
        setSamplePolicy(DEFAULT_POLICY);
        setSampleExceptions({});
        save(localStorage, 'autodeploy.policy', null);
        save(localStorage, 'autodeploy.exceptions', null);
      },
      async connect(address) {
        setLink({ state: 'connecting', address });
        return open(address);
      },
      disconnect() {
        save(localStorage, 'autodeploy.server', BUILT_IN ? '' : null);
        save(sessionStorage, 'autodeploy.token', null);
        setLink({ state: 'none' });
      },
    }),
    [link, api, hosted, serverPolicy, samplePolicy, sampleExceptions, open],
  );
  return <Context value={value}>{children}</Context>;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

/** Asks again on a timer while `every` is not null. Keeps the last good answer on an error. */
function usePolled<T>(load: (() => Promise<T>) | null, every: (data: T | null) => number | null): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const [round, setRound] = useState(0);
  const wait = every(state.data);
  useEffect(() => {
    if (!load) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const data = await load();
        if (live) setState({ data, error: null });
      } catch (error) {
        if (live) setState((s) => ({ ...s, error: message(error) }));
      }
      if (live && wait !== null) timer = setTimeout(() => void ask(), wait);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [load, wait, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return { ...state, reload };
}

const moving = (run: Run) => run.status === 'running' || run.status === 'queued';

export function useSampleRuns(policy: Policy): Run[] {
  const { sampleExceptions } = useSession();
  return useMemo(() => {
    const now = new Date();
    return RECORDINGS.map((rec) => deriveRun(rec, policy, sampleExceptions[rec.id] ?? [], now));
  }, [policy, sampleExceptions]);
}

/** The query only matters on a hosted site, which searches in its database. Elsewhere the page has every run. */
export function useRuns(query = '', wanted = true): Loaded<Run[]> {
  const { api, hosted, policy } = useSession();
  const sample = useSampleRuns(policy);
  const asked = useSettled(hosted ? query : '');
  const load = useMemo(() => (api && wanted ? () => api.runs(asked) : null), [api, asked, wanted]);
  // A hosted site sleeps when nothing moves. A page left open must not keep its database awake.
  const server = usePolled(load, (runs) => (hosted ? (runs?.some(moving) ? 6000 : null) : runs?.some(moving) ? 1500 : 10_000));
  return api ? server : { data: sample, error: null, reload: () => undefined };
}

/** The value once typing has paused. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** Asked again on each visit: which samples ran a moment ago, and how many runs are left, changes all the time. */
export function useHostedStatus(known: HostedStatus): HostedStatus {
  const { hosted } = useSession();
  const load = useMemo(() => (hosted ? async () => (await hosted.api.status()).hosted ?? null : null), [hosted]);
  return usePolled(load, () => null).data ?? known;
}

/** Recent runs with the evidence that a policy looks at. */
export function usePolicyRuns(): Loaded<Run[]> {
  const { api, hosted } = useSession();
  const all = useRuns('', !hosted);
  const own = usePolled(hosted ? hosted.api.runsForPolicy : null, () => null);
  return api && hosted ? own : all;
}

export function useServerRun(id: string): Loaded<Run> {
  const { api, hosted } = useSession();
  const load = useMemo(() => (api ? () => api.run(id) : null), [api, id]);
  return usePolled(load, (run) => (run === null || moving(run) ? (hosted ? 3000 : 700) : null));
}
