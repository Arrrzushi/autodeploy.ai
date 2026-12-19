import type { IncomingMessage, ServerResponse } from 'node:http';
import { readHostedConfig } from './config.ts';
import { startHosted } from './start.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A site with a setting missing says which one, instead of answering with a blank error. */
async function load(): Promise<Handler> {
  try {
    return (await startHosted(readHostedConfig())).app as unknown as Handler;
  } catch (error) {
    const message = error instanceof Error && /^(These settings|AUTODEPLOY_TOKEN has|HOSTED_)/.test(error.message) ? error.message : 'The API could not start. The function log has the details.';
    console.error(error instanceof Error ? error.message : error);
    return (_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ error: message }));
    };
  }
}

const handler = load();
export default async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  (await handler)(req, res);
};
