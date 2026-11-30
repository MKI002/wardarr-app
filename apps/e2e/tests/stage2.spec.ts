// End-to-end flow for stage 2: Queue Cleaner and Hunting against invented
// mock services. Runs after stage 1, which created the admin and instances.
import { expect, test, type Page } from '@playwright/test';

const MOCK = 'http://127.0.0.1:19000';
const ADMIN = { username: 'admin', password: 'example-password-1' };

test.describe.configure({ mode: 'serial' });

let page: Page;
let instanceId = '';

interface Call {
  service: string;
  method: string;
  path: string;
  body: { name?: string; guid?: string } | null;
}

async function calls(page: Page): Promise<Call[]> {
  return (await (await page.request.get(`${MOCK}/__control/calls`)).json()) as Call[];
}
const changes = async (page: Page) =>
  (await calls(page)).filter((c) => c.method === 'DELETE' || c.body?.name === 'ManualImport');

test.beforeAll(async ({ browser, request }) => {
  await request.post(`${MOCK}/__control/stage2`);
  page = await browser.newPage();
  await page.goto('/');
  await page.getByLabel('User name').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Downloads' }).first()).toBeVisible();
  const list = (await (await page.request.get('/api/instances')).json()) as Array<{
    id: string;
    name: string;
  }>;
  instanceId = list.find((i) => i.name === 'Radarr 4K')!.id;
  const me = (await (await page.request.get('/api/auth/me')).json()) as { csrfToken: string };
  await page.request.post(`/api/instances/${instanceId}/poll`, { headers: { 'x-csrf-token': me.csrfToken } });
});
test.afterAll(async () => page.close());

test('the Queue Cleaner starts with preview only and changes nothing', async () => {
  await page.goto(`/cleaner?instance=${instanceId}`);
  await expect(page.getByRole('radio', { name: 'Preview only' })).toBeChecked();
  await page.getByRole('button', { name: 'Check now' }).click();
  const failed = page.locator('main li', { hasText: 'Example.Film.2021.2160p' });
  await expect(failed).toContainText('Failed');
  await expect(failed).toContainText('Strike 1 of 4');
  expect(await changes(page)).toEqual([]);
});

test('the history explains each decision', async () => {
  await page.getByRole('tab', { name: 'History' }).click();
  const entry = page.locator('main li', { hasText: 'Example Film · 2021' }).first();
  // A strike names its rule and which strike it was.
  await expect(entry).toContainText('Failed');
  // Preview only is said once above the list, not on every row.
  await expect(page.getByText('Preview only: removals here were only noted')).toBeVisible();
  await expect(entry).toContainText('Strike 1 of 4');
});

test('a clean import waits for "Review import" and imports only after confirmation', async () => {
  await page.goto('/issues?view=notes');
  const issue = page.locator('main li', { hasText: 'ready to import' });
  await expect(issue).toContainText('1 download in Radarr 4K is ready to import');
  const toggle = issue.locator('button[aria-expanded]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await issue.getByRole('link', { name: 'Review import' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review import' });
  await expect(dialog).toContainText('Second Example (2022)');
  expect(await changes(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'Import 1 file' }).click();
  await expect(dialog).toContainText('The import has started');
  const imports = (await changes(page)).filter((c) => c.body?.name === 'ManualImport');
  expect(imports).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Close' }).first().click();
});

test('arming is a deliberate step, then the cleaner removes and grabs the next release', async () => {
  await page.goto(`/cleaner?instance=${instanceId}&tab=settings`);
  await page.getByLabel('Strikes before removal').fill('1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Settings for Radarr 4K saved.')).toBeVisible();
  await page.getByRole('tab', { name: /Queue/ }).click();
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.locator('main li', { hasText: 'Example.Film.2021.2160p' })).toContainText(
    'Would be removed at the next check',
  );
  expect((await changes(page)).filter((c) => c.method === 'DELETE')).toEqual([]);

  await page.getByText('Remove stuck ones', { exact: true }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('Switch off other cleanup tools');
  await confirm.getByRole('button', { name: 'Start removing' }).click();
  await expect(page.getByRole('radio', { name: 'Remove stuck ones' })).toBeChecked();
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect
    .poll(async () => (await changes(page)).filter((c) => c.method === 'DELETE').map((c) => c.path))
    .toEqual(['/queue/21']);
  // The blocklisted release is skipped and the next one grabbed.
  await expect
    .poll(async () =>
      (await calls(page))
        .filter((c) => c.method === 'POST' && c.path === '/release')
        .map((c) => c.body?.guid),
    )
    .toEqual(['e2e-next']);
  await page.getByText('Preview only', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Preview only' })).toBeChecked();
});

test('Hunting shows what comes next, searches and excludes', async () => {
  // The pace is a setting: it lives in the Settings view with the other ones.
  await page.goto(`/hunting?instance=${instanceId}&tab=settings`);
  await expect(page.getByRole('radio', { name: 'Normal' })).toBeChecked();
  await page.getByRole('tab', { name: 'Searches' }).click();
  // The run for the whole instance: "Search Radarr 4K now".
  await page.getByRole('button', { name: /^Search .+ now$/ }).click();
  await expect(page.locator('section', { hasText: 'Results' }).locator('li').first()).toBeVisible();
  const upNext = page.locator('section', { hasText: 'Up next' });
  const first = upNext.locator('li').first();
  await expect(first).toContainText('never searched');
  const title = (await first.locator('span.font-medium').first().textContent()) ?? '';
  await first.getByRole('button', { name: /^Actions for / }).click();
  await page.getByRole('menuitem', { name: 'Exclude' }).click();
  await expect(page.locator('section', { hasText: 'Excluded titles' })).toContainText(title);
});
