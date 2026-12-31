/** Starts the web app: npm run ui */
import { createApp } from './app.ts';
import { macKeychain } from '../lib/keychain.ts';
import { ghSignIn } from './github-sign-in.ts';

const port = Number(process.env.PORT ?? 4400);
const app = createApp({ figmaToken: process.env.FIGMA_TOKEN || undefined, keychain: macKeychain(), githubKeychain: macKeychain('github'), githubSignIn: ghSignIn(), githubToken: process.env.GITHUB_TOKEN || undefined, githubRepo: process.env.GITHUB_REPOSITORY || undefined });

try {
  console.log(`Visual Compare is running at ${await app.listen(port, process.env.HOST || undefined)}`);
} catch (error) {
  const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
  console.error(busy ? `Port ${port} is in use. Try PORT=${port + 1} npm run ui` : error);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().finally(() => process.exit(0)));
}
