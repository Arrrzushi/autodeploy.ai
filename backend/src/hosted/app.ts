import express, { type Request } from 'express';
import { REPORT_LIMITS } from '../../../shared/hosted.ts';
import { verifyRecord } from '../../../shared/record.ts';
import type { SignedRecord } from '../../../shared/types.ts';
import { checkPolicy, checkRunRequest } from '../../../shared/validate.ts';
import { answerError } from '../app.ts';
import { RequestError } from '../errors.ts';
import type { Signer } from '../signing.ts';
import { RUN_ID } from '../store.ts';
import type { HostedConfig } from './config.ts';
import { sameText, visitorId } from './identity.ts';
import type { Caller, Hosted } from './service.ts';

const bearer = (req: Request): string => req.headers.authorization?.match(/^Bearer (\S{1,8192})$/)?.[1] ?? '';
const textField = (value: unknown): string => (typeof value === 'string' ? value : '');
const wholeField = (value: unknown, fallback: number): number => (typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : fallback);

/** The API of the hosted mode. Visitors can read and start samples. The owner's token does the rest. */
export function createHostedApp({ config, hosted, signer }: { config: HostedConfig; hosted: Hosted; signer: Signer }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);

  app.use((req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    const origin = req.headers.origin;
    const own = !origin || origin === config.publicUrl || origin.replace(/^https?:\/\//, '') === req.headers.host;
    next(own ? undefined : new RequestError(403, 'This address may not use the API.'));
  });

  app.param('id', (_req, _res, next, id: string) => {
    next(RUN_ID.test(id) ? undefined : new RequestError(404, 'There is no run with that id.'));
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // For the job only. Neither route accepts the owner's token, and neither token works anywhere else.
  app.post('/api/runner/runs/:id/claim', async (req, res) => {
    const token = bearer(req);
    if (!token) throw new RequestError(401, 'The job has to identify itself.');
    res.json(await hosted.claim(req.params.id, token));
  });
  app.post(
    '/api/runner/runs/:id/report',
    async (req, _res, next) => {
      await hosted.mayReport(req.params.id!, bearer(req));
      next();
    },
    express.json({ limit: REPORT_LIMITS.bodyBytes }),
    async (req: Request<{ id: string }>, res) => {
      res.json(await hosted.report(req.params.id, bearer(req), req.body));
    },
  );

  app.use('/api', (req, res, next) => {
    const owner = sameText(bearer(req), config.ownerToken);
    // A wrong token is an error, not a visitor: the page has to be able to say so.
    if (req.headers.authorization && !owner) throw new RequestError(401, 'That is not the access token of this site.');
    const forwarded = config.trustVercelHeaders ? String(req.headers['x-vercel-forwarded-for'] ?? '').split(',')[0] : req.socket.remoteAddress;
    res.locals.caller = { owner, visitor: visitorId(forwarded || 'unknown', config.visitorKey) } satisfies Caller;
    next();
  });
  // Before the small limit below, because a record lists every finding.
  app.post('/api/records/verify', express.json({ limit: '2mb' }), async (req, res) => {
    const signed = req.body as Partial<SignedRecord> | undefined;
    if (!signed || typeof signed.payload !== 'string' || !Array.isArray(signed.signatures)) throw new RequestError(400, 'Send the signed record as JSON.');
    res.json(await verifyRecord(signed as SignedRecord, signer.publicKey));
  });

  app.use(express.json({ limit: '64kb' }));
  const caller = (res: express.Response) => res.locals.caller as Caller;
  const ownerOnly: express.RequestHandler = (_req, res, next) => {
    next(caller(res).owner ? undefined : new RequestError(403, 'Only the owner of this site can do that.'));
  };
  /** Lets the host answer repeats for a moment, so a crowd costs about as much as one visitor. */
  const share = (res: express.Response, seconds: number) => {
    if (!caller(res).owner) res.set('cache-control', `public, max-age=0, s-maxage=${seconds}`);
  };

  app.get('/api/status', async (_req, res) => {
    res.json({
      tools: null,
      database: 'postgresql',
      tokenRequired: false,
      key: { id: signer.keyid, publicKey: signer.publicKey },
      hosted: await hosted.status(caller(res).owner),
    });
  });

  app.get('/api/policy', async (_req, res) => {
    res.json(await hosted.policy());
  });
  app.put('/api/policy', ownerOnly, async (req, res) => {
    const policy = checkPolicy(req.body);
    if (!policy.ok) throw new RequestError(400, policy.error);
    await hosted.savePolicy(policy.value);
    res.json(policy.value);
  });

  app.get('/api/runs', async (req, res) => {
    await hosted.sweep();
    const runs = await hosted.list(textField(req.query.q));
    share(res, 5);
    res.json(runs);
  });
  app.get('/api/runs/for-policy', async (_req, res) => {
    const runs = await hosted.forPolicy();
    share(res, 60);
    res.json(runs);
  });
  app.post('/api/runs', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const started = async () => {
      if (typeof body.sample === 'string') return hosted.startSample(body.sample, caller(res));
      if (!caller(res).owner) throw new RequestError(403, 'Only the owner of this site can start a repository that is not on the list.');
      const request = checkRunRequest(body);
      if (!request.ok) throw new RequestError(400, 'Check the highlighted fields.', request.errors);
      return hosted.startAny(request.value, caller(res));
    };
    const { run, reused } = await started();
    res.status(reused ? 200 : 202).json(run);
  });

  app.get('/api/runs/:id', async (req, res) => {
    const run = await hosted.get(req.params.id);
    share(res, run.finishedAt ? 30 : 2);
    res.json(run);
  });
  app.get('/api/runs/:id/changes', async (req, res) => {
    const changes = await hosted.changes(req.params.id, wholeField(req.query.version, -1), wholeField(req.query.after, 0));
    share(res, 2);
    res.json(changes);
  });
  app.get('/api/runs/:id/record', async (req, res) => {
    res.json(await hosted.record(req.params.id));
  });
  app.get('/api/runs/:id/screenshot', async (req, res) => {
    const png = await hosted.screenshot(req.params.id);
    res.set({ 'content-type': 'image/png', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': 'inline; filename="preview.png"' });
    share(res, 86_400);
    res.end(png);
  });

  app.post('/api/runs/:id/exceptions', ownerOnly, async (req: Request<{ id: string }>, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      await hosted.addException(req.params.id, {
        vulnerability: textField(body.vulnerability),
        package: textField(body.package),
        reason: textField(body.reason),
        approvedBy: textField(body.approvedBy),
        expiresOn: textField(body.expiresOn),
      }),
    );
  });
  app.post('/api/runs/:id/recheck', ownerOnly, async (req: Request<{ id: string }>, res) => {
    res.json(await hosted.recheck(req.params.id));
  });
  app.post('/api/runs/:id/stop', ownerOnly, async (req: Request<{ id: string }>, res) => {
    res.json(await hosted.stop(req.params.id));
  });

  app.use((_req, _res, next) => next(new RequestError(404, 'There is nothing at this address.')));
  app.use(answerError);
  return app;
}
