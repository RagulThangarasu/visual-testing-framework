import { chromium, firefox, webkit, type Browser } from '@playwright/test';
import type { Engine } from '../../lib/devices.ts';

/**
 * Starts browsers without windows even when the app asks for them, and records
 * what it asked for.
 */
export function headlessLauncher(asked: [Engine, boolean][] = []) {
  return (engine: Engine, headless: boolean): Promise<Browser> => {
    asked.push([engine, headless]);
    return { chromium, firefox, webkit }[engine].launch();
  };
}
