import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createSigner } from '../signing.ts';
import { createHostedApp } from './app.ts';
import type { HostedConfig } from './config.ts';
import { GitHub } from './github.ts';
import { Hosted } from './service.ts';

/** Puts the hosted API together. Connections are opened when the first query needs one. */
export async function startHosted(config: HostedConfig) {
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.databaseUrl, max: 5, idleTimeoutMillis: 5000, connectionTimeoutMillis: 10_000 }),
    // A sleeping free database takes a few seconds to wake up.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
  });
  const signer = await createSigner(config.signingKey);
  const hosted = new Hosted({ db, config, signer, github: new GitHub(config.github) });
  return { app: createHostedApp({ config, hosted, signer }), db, hosted, signer };
}
