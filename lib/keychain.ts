/**
 * The Figma sign-in kept in the macOS Keychain, so it survives a restart. It is never
 * written to a file of this app, and never appears in a command line.
 */
import { spawnSync } from 'node:child_process';

export type Keychain = { read(): string | undefined; save(token: string): void; forget(): void };

/** `account` keeps each sign-in apart: the Figma one, and the GitHub one. */
export function macKeychain(account = 'figma'): Keychain | undefined {
  const ITEM = ['-a', account, '-s', 'visual-compare'];
  if (process.platform !== 'darwin') return undefined;
  const run = (args: string[], input?: string) => spawnSync('security', args, { input, encoding: 'utf8', timeout: 30_000 });
  return {
    read() {
      const found = run(['find-generic-password', ...ITEM, '-w']);
      return found.status === 0 ? found.stdout.trim() || undefined : undefined;
    },
    save(token) {
      // Given on standard input; the token has no spaces or quotes (checked before).
      if (/["'\\\s]/.test(token)) return;
      run(['-i'], `add-generic-password -U ${ITEM.join(' ')} -w ${token}\n`);
    },
    forget() {
      run(['delete-generic-password', ...ITEM]);
    },
  };
}
