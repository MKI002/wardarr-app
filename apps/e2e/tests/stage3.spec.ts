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
  await expect(admin.getByRole('heading', { name: 'Worth a look', level: 2 })).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'Extra copies', level: 2 })).toBeVisible();
  await expect(admin.getByText(/sit in extra copies of titles held twice in one library/)).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Check now' })).toBeVisible();
  // The group of extra copies sits one step down.
  await admin.getByText(/^Show the (\d+ )?titles?$/).click();
  await expect(admin.getByText('Example Harbor (2019)').first()).toBeVisible();
  // Nothing was watched for 90 days, and the page says so instead of reporting a zero.
  await expect(admin.getByText(/No server has seen 90 days of history yet/)).toBeVisible();
  // The rest is a tab away: the list of everything, then the cut of the space.
  await admin.getByRole('tab', { name: /^All titles/ }).click();
  await expect(admin).toHaveURL(/view=list/);
  await expect(admin.getByText('Example Valley')).toBeVisible();
  await expect(admin.getByText('1 season, 2 episodes')).toBeVisible();
  await admin.getByLabel('Search by title').fill('meadow');
  await expect(admin.getByText('Example Valley')).toHaveCount(0);
  await expect(admin.getByText('Example Meadow')).toBeVisible();
  await admin.getByLabel('Search by title').fill('nothing like this');
  await expect(admin.getByText('No title named “nothing like this”')).toBeVisible();
  await admin.getByLabel('Search by title').fill('');
  await expect(admin).not.toHaveURL(/q=/);
  // The legend under the treemap names every part and does what its tile does.
  await admin.getByRole('tab', { name: 'Where the space goes' }).click();
  const legend = admin.locator('li > button[aria-pressed]', { hasText: '4K' });
  await legend.click();
  await expect(admin).toHaveURL(/resolution=4K/);
  await expect(admin).toHaveURL(/view=list/);
  await expect(admin.getByText('Example Harbor').first()).toBeVisible();
});

// The period of the unplayed titles lives in the address, and each of the three offered is kept.
test('the catalog keeps the period it was asked for: 90, 180 and 365 days', async () => {
  for (const days of [90, 180, 365]) {
    await admin.goto(`/catalog?days=${days}`);
    await expect(admin.getByRole('radio', { name: `${days} days`, checked: true })).toBeVisible();
    await expect(
      admin.getByText(new RegExp(`No media server has ${days} days of play history yet`)),
    ).toBeVisible();
  }
  // Picking one writes it to the address, and a reload keeps it.
  await admin.getByText('180 days', { exact: true }).click();
  await expect(admin).toHaveURL(/days=180/);
  await admin.reload();
  await expect(admin.getByRole('radio', { name: '180 days', checked: true })).toBeVisible();
});

// The list can be narrowed by every property the servers tell, and the filters travel in the address.
test('the catalog narrows the list by genre, codec, year, size and age, and keeps them in the address', async () => {
  await admin.goto('/catalog?view=list');
  await admin.getByText('Filters', { exact: true }).click();
  await admin.getByLabel('Genre').selectOption('Comedy');
  await expect(admin).toHaveURL(/genre=Comedy/);
  await expect(admin.getByText('Example Meadow')).toBeVisible();
  await expect(admin.getByText('Example Valley')).toHaveCount(0);
  await expect(admin.getByText('Example Coast')).toBeVisible();
  await admin.getByLabel('Genre').selectOption('');
  await admin.getByLabel('Codec').selectOption('hevc');
  await expect(admin).toHaveURL(/codec=hevc/);
  await expect(admin.getByText('Example Harbor')).toBeVisible();
  await expect(admin.getByText('Example Meadow')).toHaveCount(0);
  await admin.getByLabel('Codec').selectOption('');
  await admin.getByLabel('Year from').fill('2018');
  await admin.getByLabel('Year to').fill('2019');
  await expect(admin).toHaveURL(/yearFrom=2018/);
  await expect(admin.getByText('Example Meadow')).toHaveCount(0);
  await expect(admin.getByText('Example Valley')).toBeVisible();
  await admin.getByLabel('Year from').fill('');
  await admin.getByLabel('Year to').fill('');
  // Everything the mock lists was added in 2020: nothing is newer than 30 days, all of it is older than a year.
  await admin.getByLabel(/^Added/).selectOption('30');
  await expect(admin.getByText('No title matches')).toBeVisible();
  await admin.getByLabel(/^Added/).selectOption('older');
  await expect(admin.getByText('Example Meadow')).toBeVisible();
  // A link with filters in it opens the list already narrowed, and the panel says how many are in use.
  await admin.goto('/catalog?view=list&genre=Drama&minGb=7');
  await expect(admin.getByText('Example Harbor')).toBeVisible();
  await expect(admin.getByText('Example Valley')).toHaveCount(0);
  await expect(admin.getByText('Filters (2 in use)')).toBeVisible();
  await expect(admin.getByLabel('Genre')).toHaveValue('Drama');
  // One link clears every filter at once.
  await admin.getByRole('button', { name: 'Clear all filters' }).click();
  await expect(admin).not.toHaveURL(/genre=/);
  await expect(admin).not.toHaveURL(/minGb=/);
  await expect(admin.getByText('Example Valley')).toBeVisible();
});

// The poster view: the same filters, sorting and paging, with a plain tile where a title has no poster.
test('the catalog shows posters as well as a list, by keyboard, on a phone too', async () => {
  await admin.goto('/catalog?view=list');
  await admin.getByText('Posters', { exact: true }).click();
  await expect(admin).toHaveURL(/layout=poster/);
  const grid = admin.getByRole('list', { name: 'All titles' });
  // The mock media server has no artwork, so each tile falls back to the title written out.
  await expect(grid.getByText('Example Meadow').first()).toBeVisible();
  await expect(grid.locator('li')).toHaveCount(5);
  // The same filters narrow the posters.
  await admin.getByText('Filters', { exact: true }).click();
  await admin.getByLabel('Genre').selectOption('Comedy');
  await expect(grid.locator('li')).toHaveCount(2);
  await admin.getByLabel('Genre').selectOption('');
  // The toggle is a radio group: the arrow key moves between the two and keeps the view in the address.
  await admin.getByRole('radio', { name: 'Posters' }).focus();
  await admin.keyboard.press('ArrowLeft');
  await expect(admin.getByRole('radio', { name: 'List', checked: true })).toBeVisible();
  await expect(admin).not.toHaveURL(/layout=poster/);
  await admin.goto('/catalog?view=list&layout=poster');
  await expect(admin.getByRole('radio', { name: 'Posters', checked: true })).toBeVisible();
  // At 360 px wide the page does not scroll sideways.
  await admin.setViewportSize({ width: 360, height: 780 });
  await expect(grid.locator('li').first()).toBeVisible();
  const overflow = await admin.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await admin.setViewportSize({ width: 1280, height: 720 });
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
