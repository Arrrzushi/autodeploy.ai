import { timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { verifyRecord } from '../../shared/record.ts';
import type { SignedRecord } from '../../shared/types.ts';
import { checkPolicy, checkRunRequest } from '../../shared/validate.ts';
import type { Config } from './config.ts';
import { checkTools } from './exec.ts';
import { RequestError } from './errors.ts';
import type { Pipeline } from './pipeline.ts';
import type { Signer } from './signing.ts';
import { RUN_ID, type Store } from './store.ts';

export interface AppDeps {
  config: Config;
  store: Store;
  signer: Signer;
  pipeline: Pipeline;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createApp({ config, store, signer, pipeline }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // A browser on another site must not be able to start a build, so unknown origins stop here.
  app.use((req, _res, next) => {
    const origin = req.headers.origin;
    next(origin && !config.allowedOrigins.includes(origin) ? new RequestError(403, 'This address may not use the API. Add it to FRONTEND_URLS.') : undefined);
  });
  app.use(cors({ origin: config.allowedOrigins }));
  app.use(express.json({ limit: '2mb' }));

  // Open on purpose: the page needs to know whether to ask for a token.
  app.get('/api/status', async (_req, res) => {
    res.json({
      tools: await checkTools(),
      database: config.databaseUrl ? 'postgresql' : 'files',
      tokenRequired: config.token !== null,
      key: { id: signer.keyid, publicKey: signer.publicKey },
    });
  });

  app.use('/api', (req, _res, next) => {
    const given = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    next(config.token && !same(given, config.token) ? new RequestError(401, 'Enter the access token of this server.') : undefined);
  });

  app.param('id', (_req, _res, next, id: string) => {
    next(RUN_ID.test(id) ? undefined : new RequestError(404, 'There is no run with that id.'));
  });

  app.get('/api/policy', async (_req, res) => {
    res.json(await store.getPolicy());
  });

  app.put('/api/policy', async (req, res) => {
    const policy = checkPolicy(req.body);
    if (!policy.ok) throw new RequestError(400, policy.error);
    await store.savePolicy(policy.value);
    res.json(policy.value);
  });

  app.get('/api/runs', async (_req, res) => {
    // Logs are large and the list does not show them.
    res.json((await pipeline.list()).map((run) => ({ ...run, logs: [] })));
  });

  app.post('/api/runs', async (req, res) => {
    const request = checkRunRequest(req.body);
    if (!request.ok) throw new RequestError(400, 'Check the highlighted fields.', request.errors);
    res.status(202).json(await pipeline.start(request.value));
  });

  app.get('/api/runs/:id', async (req, res) => {
    const run = await pipeline.get(req.params.id);
    if (!run) throw new RequestError(404, 'There is no run with that id.');
    res.json(run);
  });

  app.post('/api/runs/:id/exceptions', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const field = (name: string) => (typeof body[name] === 'string' ? body[name] : '');
    res.json(
      await pipeline.addException(req.params.id, {
        vulnerability: field('vulnerability'),
        package: field('package'),
        reason: field('reason'),
        approvedBy: field('approvedBy'),
        expiresOn: field('expiresOn'),
      }),
    );
  });

  app.post('/api/runs/:id/recheck', async (req, res) => {
    res.json(await pipeline.recheck(req.params.id));
  });

  app.post('/api/runs/:id/stop', async (req, res) => {
    res.json(await pipeline.stop(req.params.id));
  });

  app.get('/api/runs/:id/sbom', async (req, res) => {
    const text = await fs.readFile(pipeline.evidenceFile(req.params.id, 'sbom.spdx.json'), 'utf8').catch(() => null);
    if (text === null) throw new RequestError(404, 'This run has no inventory file.');
    res.type('application/spdx+json').attachment(`${req.params.id}.spdx.json`).send(text);
  });

  app.get('/api/runs/:id/record', async (req, res) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new RequestError(404, 'This run has no release record. Only a run that passed every gate gets one.');
    res.json(record);
  });

  app.post('/api/records/verify', async (req, res) => {
    const signed = req.body as Partial<SignedRecord> | undefined;
    if (!signed || typeof signed.payload !== 'string' || !Array.isArray(signed.signatures)) {
      throw new RequestError(400, 'Send the signed record as JSON.');
    }
    res.json(await verifyRecord(signed as SignedRecord, signer.publicKey));
  });

  app.use((_req, _res, next) => next(new RequestError(404, 'There is nothing at this address.')));

  app.use(answerError);
  return app;
}

export function answerError(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof RequestError) {
    res.status(error.status).json({ error: error.message, fields: error.fields });
    return;
  }
  const status = (error as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: 'The request could not be read.' });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'The server could not finish that. Its log has the details.' });
}
