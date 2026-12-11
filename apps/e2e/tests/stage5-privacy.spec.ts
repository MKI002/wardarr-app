// Privacy: an admin sees what Wardarr keeps of player addresses, previews a
// shorter, coarser setting before saving it, confirms what a shorter time
// removes, and tries an address without a
// location database. The settings go back to the defaults at the end.
import { expect, test, type Page } from '@playwright/test';

const ADMIN = { username: 'admin', password: 'example-password-1' };

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('User name').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).first()).toBeVisible();
}

test('an admin decides what is kept of player addresses', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings?section=privacy');
  await expect(page.getByRole('heading', { name: 'What Wardarr keeps' })).toBeVisible();
  await expect(page.getByText('Player addresses are kept as a fingerprint for 90 days')).toBeVisible();
  // No database (the suite turns the download off): Wardarr says so instead of guessing.
  await expect(page.getByText(/^Off\. Plays get no country/)).toBeVisible();

  // The picture follows the change before it is saved.
  await page.getByText('Network only', { exact: true }).click();
  await page.getByLabel('Keep the address for').fill('14');
  await expect(
    page.getByText('Not saved yet: Player addresses are kept as the network part only for 14 days'),
  ).toBeVisible();
  // A shorter time removes details for good, so Wardarr asks first and says how much.
  await page.getByRole('button', { name: 'Save' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(confirm.getByText(/The address is removed from plays older than 14 days/)).toBeVisible();
  await confirm.getByRole('button', { name: 'Save and remove' }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeHidden();
  await page.reload();
  await expect(
    page.getByText('Player addresses are kept as the network part only for 14 days'),
  ).toBeVisible();

  // Carrier-grade NAT is named as such, not placed on a map.
  await page.getByText('Try an address').click();
  await page.getByLabel('Address', { exact: true }).fill('100.64.3.9'); // privacy-allow
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText(/carrier-grade NAT/)).toBeVisible();

  // Back to the defaults for later specs.
  await page.getByText('Fingerprint (default)', { exact: true }).click();
  await page.getByLabel('Keep the address for').fill('90');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toBeHidden();
});
