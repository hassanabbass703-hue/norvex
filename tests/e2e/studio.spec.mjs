import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PASSWORD = 'correct-horse-battery';
const dialog = (page) => page.locator('dialog[open]').last();
const serious = async (page) => (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes[0].html.slice(0, 140)}`);
const settled = (page) => page.waitForResponse((r) => r.url().endsWith('/api/v1/preferences') && r.request().method() === 'PUT');

test('appearance, dashboard layout, columns and approvals are saved and work', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // measure final colours, not mid-fade frames
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(m.text()); });

  await page.goto('/');
  await page.screenshot({ path: 'docs/screenshots/sign-in.png' });
  await page.getByRole('button', { name: 'Create organization' }).click();
  for (const [name, value] of [['organization', 'Studio Org'], ['company', 'Studio Co'], ['name', 'Sana'], ['email', 'studio@e2e.example'], ['password', PASSWORD]]) await page.locator(`[name=${name}]`).fill(value);
  await page.locator('[name=currency]').selectOption('USD');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

  // Dashboard: hide, widen, reorder.
  await page.getByRole('button', { name: 'Customize' }).click();
  await page.getByRole('button', { name: 'Hide: Revenue', exact: true }).click();
  await page.getByRole('button', { name: 'Change width: Net profit' }).click();
  let saved = settled(page);
  await page.getByRole('button', { name: 'Move earlier: Cash position' }).click();
  await saved;
  await page.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(page.locator('[data-widget=net]')).toHaveClass(/span-4/);
  await expect(page.locator('[data-widget=revenue]')).toHaveCount(0);

  // Appearance, including an awkward custom colour: text on it must stay readable.
  await page.goto('/#/appearance');
  await page.getByRole('button', { name: 'Light' }).click();
  await page.getByRole('button', { name: 'Compact' }).click();
  saved = settled(page);
  await page.getByRole('button', { name: 'Emerald' }).click();
  await saved;
  for (const colour of ['#777777', '#ffee00', '#101060']) {
    await page.getByLabel('Custom accent colour').fill(colour);
    expect(await serious(page), colour).toEqual([]);
  }
  saved = settled(page);
  await page.getByRole('button', { name: 'Ocean' }).click();
  await saved;
  // A different device has no local cache: the look must come from the account.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--accent'))).toBe('#2f9bff');

  // Columns.
  await page.goto('/#/customers');
  await page.getByRole('button', { name: 'New customer' }).click();
  await dialog(page).locator('[name=name]').fill('Bright Traders');
  await dialog(page).locator('button[type=submit]').click();
  await expect(page.getByRole('cell', { name: 'Bright Traders' })).toBeVisible();
  await page.locator('summary', { hasText: 'Columns' }).click();
  saved = settled(page);
  await page.getByRole('checkbox', { name: 'Email' }).uncheck();
  await saved;
  await expect(page.getByRole('columnheader', { name: 'Email' })).toHaveCount(0);

  // Icon-only sidebar keeps accessible link names.
  saved = settled(page);
  await page.getByRole('button', { name: 'Toggle menu' }).click();
  await saved;
  await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'icons');
  await expect(page.getByRole('link', { name: 'Customers' })).toBeVisible();
  expect(await serious(page)).toEqual([]);

  // Keyboard-driven command palette.
  await page.keyboard.press('Control+k');
  await dialog(page).getByRole('searchbox').fill('Go to Products');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible();

  for (const hash of ['approvals', 'appearance', 'dashboard']) {
    await page.goto(`/#/${hash}`);
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.locator('.skeleton')).toHaveCount(0);
    expect(await serious(page), hash).toEqual([]);
    await page.screenshot({ path: `docs/screenshots/${hash}-light.png` });
  }
  expect(errors).toEqual([]);
});
