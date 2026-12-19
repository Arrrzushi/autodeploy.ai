import { readHostedConfig } from './config.ts';
import { startHosted } from './start.ts';

/** The hosted API on this machine, for trying it out. On Vercel, vercel.ts is used instead. */
const { app } = await startHosted(readHostedConfig());
const port = Number(process.env.PORT || 8207);
app.listen(port, '127.0.0.1', () => console.log(`Hosted API on http://127.0.0.1:${port}`));
