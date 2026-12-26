import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PASSWORD = 'correct-horse-battery';
const EVIL = '<img src=x onerror=alert(1)>';
const dialog = (page) => page.locator('dialog[open]').last();
const closed = (page) => expect(page.locator('dialog[open]')).toHaveCount(0);
const save = async (page) => { await dialog(page).locator('button[type=submit]').click(); await closed(page); };
const nav = async (page, id, heading) => { await page.goto(`/#/${id}`); await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible(); };
const pick = (page, name, label) => dialog(page).locator(`[name=${name}]`).selectOption({ label });
const named = (page, name) => dialog(page).locator(`[name=${name}]`);
async function signIn(page, email) {
  await page.goto('/');
  await page.locator('[name=email]').fill(email);
  await page.locator('[name=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
const signOut = async (page) => { await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible(); };
const openFirst = async (page) => { await page.getByRole('button', { name: 'Open' }).first().click(); await expect(dialog(page)).toBeVisible(); };
const act = (page, name) => dialog(page).getByRole('button', { name, exact: true }).click();

async function newDoc(page, party, warehouse, qty, price) {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  if (party) await pick(page, 'partnerId', party);
  if (warehouse) await pick(page, 'warehouseId', 'Main Warehouse');
  await dialog(page).getByRole('combobox', { name: 'Product' }).selectOption({ label: 'W-1 · Widget' });
  await dialog(page).getByRole('spinbutton', { name: 'Quantity' }).fill(String(qty));
  await dialog(page).getByRole('spinbutton', { name: 'Unit price' }).fill(String(price));
  await save(page);
}

test('business journey through the browser', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Refused requests (401, 403) are expected parts of this journey.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403)/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'STMT-7' : undefined));

  await page.goto('/');
  await page.getByRole('button', { name: 'Create organization' }).click();
  await page.locator('[name=organization]').fill('E2E Org');
  await page.locator('[name=company]').fill('E2E Company');
  await page.locator('[name=currency]').selectOption('PKR');
  await page.locator('[name=name]').fill('Owner');
  await page.locator('[name=email]').fill('owner@e2e.example');
  await page.locator('[name=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

  await nav(page, 'users', 'Users & roles');
  await page.getByRole('button', { name: 'New user' }).click();
  await named(page, 'name').fill('Approver');
  await named(page, 'email').fill('approver@e2e.example');
  await named(page, 'password').fill(PASSWORD);
  await pick(page, 'role', 'Owner');
  await save(page);

  for (const [id, heading, button, name] of [['customers', 'Customers', 'New customer', EVIL], ['suppliers', 'Suppliers', 'New supplier', 'Parts Supplier']]) {
    await nav(page, id, heading);
    await page.getByRole('button', { name: button }).click();
    await named(page, 'name').fill(name);
    await save(page);
    await expect(page.getByRole('cell', { name })).toBeVisible();
  }
  await expect(page.locator('main img')).toHaveCount(0);

  await nav(page, 'products', 'Products');
  await page.getByRole('button', { name: 'New product' }).click();
  await named(page, 'sku').fill('W-1');
  await named(page, 'name').fill('Widget');
  await named(page, 'salePrice').fill('20');
  await named(page, 'purchasePrice').fill('10');
  await save(page);

  await nav(page, 'purchase_order', 'Purchase orders');
  await newDoc(page, 'Parts Supplier', true, 10, 10);
  await openFirst(page);
  await act(page, 'Approve'); // the creator must be refused
  await expect(page.locator('.toast.bad')).toContainText('Segregation');
  await act(page, 'Close');
  await signOut(page);
  await signIn(page, 'approver@e2e.example');
  await nav(page, 'purchase_order', 'Purchase orders');
  await openFirst(page);
  await act(page, 'Approve');
  await closed(page);
  await openFirst(page);
  await act(page, 'Receive goods');
  await save(page);
  await openFirst(page);
  await act(page, 'Record bill');
  await named(page, 'supplierRef').fill('SUP-77');
  await save(page);

  await nav(page, 'sales_order', 'Sales orders');
  await newDoc(page, EVIL, true, 4, 20);
  await openFirst(page);
  await act(page, 'Deliver');
  await save(page);
  await openFirst(page);
  await act(page, 'Create invoice');
  await closed(page);

  await nav(page, 'quotation', 'Quotations');
  await newDoc(page, EVIL, false, 1, 20);
  await openFirst(page);
  await act(page, 'Convert to order');
  await pick(page, 'warehouseId', 'Main Warehouse');
  await save(page);

  await nav(page, 'payments', 'Payments');
  for (const [button, party] of [['New receipt', EVIL], ['New supplier payment', 'Parts Supplier']]) {
    await page.getByRole('button', { name: button }).click();
    await pick(page, 'partnerId', party);
    await pick(page, 'accountId', '1010 Bank');
    await act(page, 'Pay in full');
    await save(page);
  }

  await nav(page, 'expenses', 'Expenses');
  await page.getByRole('button', { name: 'New expense' }).click();
  await pick(page, 'accountId', '6100 Rent');
  await named(page, 'amount').fill('15');
  await named(page, 'description').fill('Shop rent');
  await save(page);

  await nav(page, 'stock-requests', 'Transfers & adjustments');
  await page.getByRole('button', { name: 'New adjustment' }).click();
  await pick(page, 'productId', 'W-1 · Widget');
  await pick(page, 'warehouseId', 'Main Warehouse');
  await named(page, 'qty').fill('-1');
  await named(page, 'reason').fill('Damaged');
  await save(page);

  await signOut(page);
  await signIn(page, 'owner@e2e.example');
  await nav(page, 'expenses', 'Expenses');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await pick(page, 'accountId', '1000 Cash');
  await save(page);
  await nav(page, 'stock-requests', 'Transfers & adjustments');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('cell', { name: 'approved' })).toBeVisible();

  await nav(page, 'journals', 'Journals');
  await page.getByRole('button', { name: 'New journal' }).click();
  await named(page, 'memo').fill('Owner capital');
  await dialog(page).getByRole('combobox', { name: 'Account' }).nth(0).selectOption({ label: '1010 Bank' });
  await dialog(page).getByRole('spinbutton', { name: 'Debit' }).nth(0).fill('500');
  await dialog(page).getByRole('combobox', { name: 'Account' }).nth(1).selectOption({ label: '3000 Owner equity' });
  await dialog(page).getByRole('spinbutton', { name: 'Credit' }).nth(1).fill('500');
  await save(page);

  await nav(page, 'reconciliation', 'Bank reconciliation');
  await page.getByRole('button', { name: 'Match', exact: true }).first().click();
  await expect(page.getByRole('cell', { name: 'STMT-7' })).toBeVisible();

  await nav(page, 'reports', 'Reports');
  for (const value of ['profit-loss', 'balance-sheet', 'trial-balance', 'cash-flow', 'general-ledger', 'aging:receivable', 'aging:payable', 'inventory-valuation', 'integrity']) {
    const answered = page.waitForResponse((r) => r.url().includes(`/reports/${value.split(':')[0]}`));
    await page.getByRole('combobox', { name: 'Report' }).selectOption(value);
    if (value !== 'profit-loss') expect((await answered).status()).toBe(200); else answered.catch(() => {});
    await expect(page.locator('main .error')).toHaveCount(0);
  }
  await expect(page.getByText('All subledgers agree with the general ledger.')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toBe('integrity.csv');

  // Every screen loads in both themes, with automated accessibility checks.
  const violations = [];
  await page.goto('/#/dashboard');
  const links = await page.locator('nav[aria-label=Main] a').evaluateAll((a) => a.map((x) => x.getAttribute('href')));
  for (const theme of ['dark', 'light']) {
    for (const href of links) {
      await page.goto(`/${href}`);
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      await expect(page.locator('main .error')).toHaveCount(0);
      const result = await new AxeBuilder({ page }).analyze();
      violations.push(...result.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${theme} ${href} ${v.id}: ${v.nodes[0].html.slice(0, 120)}`));
    }
    await page.getByRole('button', { name: 'Theme' }).click();
  }
  expect(violations).toEqual([]);

  await page.keyboard.press('Control+k');
  await dialog(page).getByRole('searchbox').fill('Widg');
  await expect(dialog(page).getByText('W-1 · Widget (product)')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape'); // first Escape only clears the search box
  await closed(page);

  await nav(page, 'dashboard', 'Dashboard');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/dashboard-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const href of links) {
    await page.goto(`/${href}`);
    await expect(page.locator('main h1')).toBeVisible();
    // The chart redraws just after a resize, so wait for layout to settle.
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { message: `${href} overflows on mobile` }).toBeLessThanOrEqual(1);
  }
  await page.goto('/#/dashboard');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/dashboard-mobile.png' });
  expect(errors).toEqual([]);
});

test('the HTML file opened from disk says it needs the server', async ({ page }) => {
  await page.goto(pathToFileURL(resolve('dist/web/novex.html')).href);
  await expect(page.getByRole('heading', { name: 'This file needs the NOVEX server' })).toBeVisible();
});
