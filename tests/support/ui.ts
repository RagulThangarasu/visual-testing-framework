/** The moves a person makes in the app, shared by the browser tests. */
import { expect, type Page } from '@playwright/test';

export async function view(page: Page, name: string) {
  if (name !== 'Components') return page.getByRole('navigation').getByRole('button', { name: new RegExp(`^${name}`) }).click();
  // Not in the menu, so it is opened by its address.
  await expect(page.getByRole('navigation').getByRole('button', { name })).toHaveCount(0);
  await page.goto(new URL('/#components', page.url()).href);
  await page.reload();
}

export async function openImport(page: Page) {
  await page.getByRole('button', { name: '+ Import from Figma' }).click();
  await expect(page.getByRole('dialog', { name: 'Import from Figma' })).toBeVisible();
}

/** Opens the panel with a page's three design slots. */
export async function openDesigns(page: Page, url: string, name: string) {
  await page.goto(url);
  await page.getByRole('button', { name: new RegExp(`^(Open|Add) Desktop design of ${name}$`) }).click();
  await expect(page.getByRole('dialog', { name: `Designs: ${name}` })).toBeVisible();
}

export const closePanel = (page: Page) => page.getByRole('button', { name: 'Close' }).click();

/** Switches to screens picked by hand, with nothing picked. */
export async function chooseScreens(page: Page) {
  await view(page, 'Devices');
  await page.getByLabel(/^Screens and browsers I choose/).check();
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
}

/** Checks pages in Chrome at one exact size. */
export async function useChromeSize(page: Page, width: number, height: number) {
  await chooseScreens(page);
  await page.getByText('+ Add your own screen size').click();
  await page.getByRole('textbox', { name: 'Width', exact: true }).fill(String(width));
  await page.getByRole('textbox', { name: 'Height', exact: true }).fill(String(height));
  await page.getByRole('combobox', { name: 'Kind' }).selectOption('Desktop');
  await page.getByRole('button', { name: 'Add screen' }).click();
  await view(page, 'Pages');
}

export async function checkPage(page: Page, name: string, address: string) {
  await page.getByLabel(`Address for ${name}`).fill(address);
  await page.getByRole('button', { name: `Check ${name}`, exact: true }).click();
}
