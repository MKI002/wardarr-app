// End-to-end flow for stage 3: a request goes from Discover through Seerr
// into Radarr, library statistics appear, and indexers show who depends on
// them. Runs after stages 1 and 2. All services and titles are invented.
import { expect, test, type Browser, type Page } from '@playwright/test';

const MOCK = 'http://127.0.0.1:19000';
const KEY = '00000000000000000000000000000001';
const ADMIN = { username: 'admin', password: 'example-password-1' };
const VIEWER = { username: 'viewer', password: 'viewer-password-1' };

test.describe.configure({ mode: 'serial' });

interface Call {
  service: string;
  method: string;
  path: string;
  user?: number;
  body: Record<string, unknown> | null;
}

const calls = async (page: Page) =>
  (await (await page.request.get(`${MOCK}/__control/calls`)).json()) as Call[];

async function login(browser: Browser, who: { username: string; password: string }) {
  const page = await browser.newPage();
  await page.goto('/');
  await page.getByLabel('User name').fill(who.username);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).first()).toBeVisible();
  return page;
}

async function csrf(page: Page) {
  return ((await (await page.request.get('/api/auth/me')).json()) as { csrfToken: string }).csrfToken;
}

let admin: Page;
const ids: Record<string, string> = {};

test.beforeAll(async ({ browser }) => {
  admin = await login(browser, ADMIN);
  const token = await csrf(admin);
  for (const [adapter, name, path] of [
    ['seerr', 'Seerr', 'seerr'],
    ['jellyfin', 'Jellyfin', 'jellyfin'],
  ] as const) {
    const res = await admin.request.post('/api/instances', {
      headers: { 'x-csrf-token': token },
      data: { adapter, name, baseUrl: `${MOCK}/${path}`, fields: { apiKey: KEY } },
    });
    expect(res.status(), name).toBe(201);
    ids[adapter] = ((await res.json()) as { id: string }).id;
    await admin.request.post(`/api/instances/${ids[adapter]}/poll`, { headers: { 'x-csrf-token': token } });
  }
  const created = await admin.request.post('/api/users', {
    headers: { 'x-csrf-token': token },
    data: { ...VIEWER, role: 'user' },
  });
  expect(created.ok()).toBe(true);
});
test.afterAll(async () => admin.close());

test('Discover shows what is in the library or already requested', async () => {
  await admin.goto('/discover');
  const harbor = admin.getByRole('button', { name: /Example Harbor/ });
  await expect(harbor).toContainText('Available');
  await expect(admin.getByRole('button', { name: /Example Chronicles/ })).toContainText(
    'Waiting for approval',
  );
  await expect(admin.getByRole('button', { name: /Example Voyage/ })).not.toContainText(
    'Waiting for approval',
  );
});

test('a 4K request from Discover reaches the 4K Radarr', async () => {
  await admin.getByRole('button', { name: /Example Voyage/ }).click();
  const dialog = admin.getByRole('dialog', { name: /Example Voyage/ });
  await dialog.getByText('4K', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Request in 4K' }).click();
  await expect(dialog.getByText('Request sent')).toBeVisible();
  const all = await calls(admin);
  const sent = all.find((c) => c.service === 'seerr' && c.path === '/request');
  expect(sent?.body).toMatchObject({ mediaType: 'movie', mediaId: 9001, is4k: true, serverId: 1 });
  expect(sent?.user).toBe(1);
  const added = all.filter((c) => c.service === 'radarr-4k' && c.path === '/movie');
  expect(added).toHaveLength(1);
  expect(added[0]?.body).toMatchObject({ tmdbId: 9001, title: 'Example Voyage' });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(admin.getByRole('button', { name: /Example Voyage/ })).toContainText('On its way');
});

test('a user requests as their own Seerr user and an admin approves it', async ({ browser }) => {
  const viewer = await login(browser, VIEWER);
  await expect(viewer).toHaveURL(/\/discover/);
  await viewer.getByRole('button', { name: /Example Voyage/ }).click();
  const dialog = viewer.getByRole('dialog', { name: /Example Voyage/ });
  await expect(dialog.getByText('Advanced')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Request', exact: true }).click();
  await expect(dialog.getByText('Request sent')).toBeVisible();
  const sent = (await calls(viewer)).filter((c) => c.service === 'seerr' && c.path === '/request');
  expect(sent.at(-1)).toMatchObject({ user: 2, body: { is4k: false, serverId: 0 } });

  await viewer.goto('/requests');
  const mine = viewer.locator('main li', { hasText: 'Example Voyage' });
  await expect(mine).toContainText('Waiting for approval');
  await expect(mine.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await viewer.close();

  await admin.goto('/requests');
  const pending = admin.locator('main li', { hasText: 'Example Voyage' });
  await expect(pending).toContainText('by Example Viewer');
  await pending.getByRole('button', { name: 'Approve' }).click();
  await expect(admin.getByText('Nothing is waiting for approval')).toBeVisible();
  const added = (await calls(admin)).filter((c) => c.service === 'radarr' && c.path === '/movie');
  expect(added).toHaveLength(1);
});

test('the library shows statistics of the test setup', async () => {
  await admin.goto('/library');
  const server = admin.locator('section', { hasText: 'Libraries in' });
  await server.getByRole('button', { name: 'Check now' }).click();
  const films = server.locator('li', { hasText: 'Films' }).first();
  await expect(films).toContainText('3 movies');
  await expect(films).toContainText('4K');
  await expect(server.locator('li', { hasText: 'Series' }).first()).toContainText('2 series');
  await expect(admin.getByText('Example Harbor').first()).toBeVisible();
  await expect(admin.locator('section', { hasText: 'Last plays' })).toContainText('Example Viewer');
});

// The same count fills the catalog: titles, a film held twice, and a play history too short to judge.
test('the catalog lists the titles, finds the duplicate and says what it cannot judge', async () => {
  await admin.goto('/catalog');
  await expect(admin.getByRole('heading', { name: 'What could be freed', level: 2 })).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'Extra copies', level: 2 })).toBeVisible();
  await expect(admin.getByText(/sit in extra copies of titles held twice in one library/)).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Check now' })).toBeVisible();
  // The group of extra copies sits one step down.
  await admin.getByText(/^Show the (\d+ )?titles?$/).click();
  await expect(admin.getByText('Example Harbor (2019)').first()).toBeVisible();
  // Nothing was watched for 90 days, and the page says so instead of reporting a zero.
  await expect(admin.getByText(/No server has seen 90 days of history yet/)).toBeVisible();
  await expect(admin.getByText('Example Valley')).toBeVisible();
  await expect(admin.getByText('1 season, 2 episodes')).toBeVisible();
  // The legend under the treemap names every part and does what its tile does; it sits one step down.
  await admin.getByText('Where the space goes', { exact: true }).click();
  const legend = admin.locator('li > button[aria-pressed]', { hasText: '4K' });
  await legend.click();
  await expect(admin).toHaveURL(/resolution=4K/);
  await expect(legend).toHaveAttribute('aria-pressed', 'true');
  await legend.click();
  await expect(admin).not.toHaveURL(/resolution=4K/);
  await admin.getByLabel('Search by title').fill('meadow');
  await expect(admin.getByText('Example Valley')).toHaveCount(0);
  await expect(admin.getByText('Example Meadow')).toBeVisible();
});

test('indexers show statistics and the apps that use them', async () => {
  await admin.goto('/indexers');
  // Read the numbers now instead of waiting for the next collection run.
  await admin.getByRole('button', { name: 'Check now' }).click();
  const row = admin.getByRole('button', { name: 'Details for ExampleIndexer' });
  await expect(row).toContainText('Used by');
  // The mock answers every daily window with the same numbers, so only the
  // label is stable here; the range sums are covered by the server tests.
  await expect(row).toContainText(/searches/);
  // The details open beside the list; the test runs from there.
  await row.click();
  const panel = admin.getByRole('dialog', { name: 'ExampleIndexer' });
  await panel.getByRole('button', { name: 'Test' }).click();
  await expect(panel.getByText('Test passed.')).toBeVisible();
});
