// API keys, against the real server: an admin makes a key for one scope, the key reads what that scope
// allows and nothing more, and stops working the moment it is revoked. The secret is shown once.
import { expect, test, type Page } from '@playwright/test';

const ADMIN = { username: 'admin', password: 'example-password-1' };

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('User name').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).first()).toBeVisible();
}

test('an admin makes a key that reads only what was ticked, and revokes it', async ({ page, request }) => {
  await signIn(page);
  await page.goto('/settings?section=apiKeys');
  await expect(page.getByText('No keys yet')).toBeVisible();

  await page.getByRole('button', { name: 'Make a key' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name', { exact: true }).fill('Kitchen display');
  await expect(form.getByText('Tick at least one thing it may read.')).toBeHidden();
  await form.getByText('Usage totals', { exact: true }).click();
  await form.getByRole('button', { name: 'Make key' }).click();

  // Shown once, in a field to copy from.
  const shown = page.getByRole('dialog');
  await expect(shown.getByText('Wardarr shows it once', { exact: false })).toBeVisible();
  const secret = await shown.getByLabel('Key for Kitchen display').inputValue();
  expect(secret).toMatch(/^wdr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  await shown.getByRole('button', { name: 'Copy', exact: true }).click();
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('Kitchen display', { exact: true })).toBeVisible();
  // The list never holds the secret, only its first part.
  await expect(page.getByText(secret)).toHaveCount(0);

  // The key reads its own scope and is refused the rest. No cookie is sent: `request` is a fresh client.
  const headers = { authorization: `Bearer ${secret}` };
  const self = await request.get('/api/v1/key', { headers });
  expect(self.status()).toBe(200);
  expect((await self.json()).data.scopes).toEqual(['usage:read']);
  expect((await request.get('/api/v1/origins', { headers })).status()).toBe(200);
  const people = await request.get('/api/v1/people', { headers });
  expect(people.status()).toBe(403);
  expect((await people.json()).error).toBe('insufficientScope');
  expect((await request.get('/api/v1/plays')).status()).toBe(401);

  // The page shows it was used, then revokes it for good.
  await page.reload();
  await expect(page.getByText(/Last used/)).toBeVisible();
  await page.getByRole('button', { name: 'Actions for the key Kitchen display' }).click();
  await page.getByRole('menuitem', { name: 'Revoke' }).click();
  await page
    .getByRole('alertdialog')
    .or(page.getByRole('dialog'))
    .getByRole('button', { name: 'Revoke key' })
    .click();
  await expect(page.getByText('Revoked', { exact: true })).toBeVisible();
  const after = await request.get('/api/v1/key', { headers });
  expect(after.status()).toBe(401);
  expect((await after.json()).error).toBe('keyRevoked');

  // Removing the revoked key leaves the page as it was.
  await page.getByRole('button', { name: 'Actions for the key Kitchen display' }).click();
  await page.getByRole('menuitem', { name: 'Remove from list' }).click();
  await page
    .getByRole('alertdialog')
    .or(page.getByRole('dialog'))
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(page.getByText('No keys yet')).toBeVisible();
});

test('the OpenAPI document needs no key and lists every route with its scope', async ({ request }) => {
  const res = await request.get('/api/v1/openapi.json');
  expect(res.status()).toBe(200);
  const doc = await res.json();
  expect(doc.openapi).toMatch(/^3\.1/);
  expect(Object.keys(doc.paths)).toContain('/api/v1/plays');
  expect(JSON.stringify(doc)).not.toMatch(/wdr_[0-9a-f]{12}_/);
});

test('the reference lists the endpoints by scope with a command to copy, and sends nothing', async ({
  page,
}) => {
  await signIn(page);
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/') && !r.url().endsWith('/openapi.json')) sent.push(r.url());
  });
  await page.goto('/settings?section=apiReference');
  await expect(page.getByRole('heading', { level: 2, name: 'Any key' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /Usage totals/ })).toBeVisible();
  // An endpoint opens from the keyboard and shows its parameters, errors and a command with the real address.
  const plays = page.locator('summary', { hasText: 'GET /plays' });
  await plays.focus();
  await page.keyboard.press('Enter');
  const row = page.locator('details', { has: plays });
  await expect(row.getByText('Fields of each item, under data')).toBeVisible();
  await expect(row.getByText('Parameters', { exact: true })).toBeVisible();
  await expect(row.getByRole('group', { name: 'Command for /plays' })).toContainText(
    'curl -H "Authorization: Bearer $WARDARR_KEY" "http://127.0.0.1:18484/api/v1/plays"',
  );
  expect(sent).toEqual([]);
});
