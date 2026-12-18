import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { checkTools } from './exec.ts';
import { Pipeline } from './pipeline.ts';
import { loadSigner } from './signing.ts';
import { fileStore, prismaStore } from './store.ts';

const config = readConfig();
const store = config.databaseUrl ? await prismaStore(config.databaseUrl) : await fileStore(config.dataDir);
const signer = await loadSigner(config.signingKey, config.dataDir);
const pipeline = new Pipeline({ store, signer, config });
await pipeline.recover();

const reaper = setInterval(() => {
  pipeline.reap().catch((error: unknown) => console.error('Preview cleanup failed:', error));
}, 60_000);
reaper.unref();

const server = createApp({ config, store, signer, pipeline }).listen(config.port, config.host, () => {
  console.log(`Autodeploy API on http://${config.host}:${config.port}, signing key ${signer.keyid}`);
});

const missing = Object.entries(await checkTools()).filter(([, version]) => !version).map(([tool]) => tool);
if (missing.length > 0) console.warn(`Not available: ${missing.join(', ')}. Runs stop at the first gate that needs them.`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void store.close().then(() => process.exit(0)));
    server.closeIdleConnections();
  });
}
