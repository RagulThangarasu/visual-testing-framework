/**
 * Signs in to GitHub with a one-time code, through the GitHub CLI (gh). It runs in a private temporary folder
 * that is removed afterwards, so the account gh already uses in the terminal is neither used nor changed.
 */
import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { InputError } from '../lib/errors.ts';

export type SignIn = {
  /** Whether this computer can sign in with a code. */
  available(): boolean;
  /** Resolves once there is a code to show. `token` follows when the person has entered it on GitHub. */
  start(): Promise<{ code: string; url: string; token: Promise<string>; cancel(): void }>;
};

const FOLDERS = [...(process.env.PATH ?? '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean);
function findGh() {
  for (const folder of FOLDERS) {
    const file = path.join(folder, process.platform === 'win32' ? 'gh.exe' : 'gh');
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not in this folder
    }
  }
}

export function ghSignIn(find: () => string | undefined = findGh): SignIn {
  return {
    available: () => Boolean(find()),
    start() {
      const gh = find();
      if (!gh) return Promise.reject(new InputError('The GitHub CLI (gh) is not installed on this computer. Use a token instead', 409));
      const folder = mkdtempSync(path.join(tmpdir(), 'visual-compare-gh-'));
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[name];
      // The screen shows the link, so gh must not open a browser. Git's own settings are kept out of reach too.
      Object.assign(env, { GH_CONFIG_DIR: folder, GH_BROWSER: 'true', GIT_CONFIG_GLOBAL: path.join(folder, 'gitconfig') });
      const child = spawn(gh, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--skip-ssh-key', '--insecure-storage'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const tidy = () => rmSync(folder, { recursive: true, force: true });
      let said = '';
      const token = new Promise<string>((resolve, reject) => {
        child.on('error', () => {
          tidy();
          reject(new InputError('The GitHub CLI (gh) could not be started. Use a token instead', 502));
        });
        child.on('close', async (status) => {
          try {
            if (status !== 0) {
              const why = said.split('\n').filter((line) => /error|expired|denied|failed/i.test(line)).pop()?.replace(/^\s*error:\s*/i, '').trim();
              throw new InputError(why ? `GitHub sign-in did not finish: ${why.slice(0, 200)}` : 'GitHub sign-in did not finish. Try again', 502);
            }
            const { stdout } = await promisify(execFile)(gh, ['auth', 'token', '--hostname', 'github.com'], { env, timeout: 20_000 });
            resolve(stdout.trim());
          } catch (error) {
            reject(error instanceof InputError ? error : new InputError('GitHub sign-in did not finish. Try again', 502));
          } finally {
            tidy();
          }
        });
      });
      token.catch(() => {}); // also reported by whoever waits for it
      return new Promise((resolve, reject) => {
        token.catch(reject);
        const read = (data: Buffer) => {
          said += data;
          const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(said)?.[0];
          const url = /https:\/\/github\.com\/login\/device\b/.exec(said)?.[0];
          if (code && url) resolve({ code, url, token, cancel: () => void child.kill() });
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
      });
    },
  };
}
