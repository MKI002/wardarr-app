// Switching tabs faster than the view transition must never leave a blank or
// half-faded view, the navigation (sidebar, rail, palette, phone menu) works,
// and the indexer insights tab shows what it found. Runs after stages 1 to 4,
// against the setup they created.
import { expect, test, type Page } from '@playwright/test';

const ADMIN = { username: 'admin', password: 'example-password-1' };

/**
 * Lowest opacity that motion left on anything inside <main>. A view stuck in its
 * exit sits at 0 while its content is still in the DOM, which is exactly the
 * blank tab, so `toBeVisible()` alone would not catch it.
 */
function lowestOpacity(page: Page) {
  return page.evaluate(() => {
    let min = 1;
    for (const el of document.querySelectorAll<HTMLElement>('main#main [style*="opacity"]')) {
      min = Math.min(min, Number(el.style.opacity));
    }
    return min;
  });
}

async function settled(page: Page) {
  await expect.poll(() => lowestOpacity(page), { timeout: 3000 }).toBe(1);
}

// One sign-in for the whole file: the login route is rate limited, and later specs sign in too.
test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await page.getByLabel('User name').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).first()).toBeVisible();
});
test.afterAll(async () => page.close());

// Back and forth to a view whose transition is still running, at several speeds.
const PAUSES = [0, 30, 60, 100];

test('rapid switching between main tabs always ends on a visible page', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  const tab = (name: string) => nav.getByRole('link', { name, exact: true });
  // Each place opens its first page.
  const heading: Record<string, string> = {
    Settings: 'Settings',
    Home: 'Home',
    Library: 'Library',
    Quality: 'Quality',
  };
  const rounds = [
    ['Settings', 'Home', 'Settings'],
    ['Library', 'Settings', 'Library', 'Settings'],
    ['Home', 'Settings', 'Home'],
    ['Settings', 'Library', 'Settings', 'Library', 'Settings'],
    ['Quality', 'Home', 'Quality'],
  ];
  for (const [i, path] of rounds.entries()) {
    for (const name of path) {
      await tab(name).click();
      if (PAUSES[i]) await page.waitForTimeout(PAUSES[i]);
    }
    await expect(page.getByRole('heading', { level: 1, name: heading[path.at(-1)!] })).toBeVisible();
    await settled(page);
  }
});

test('rapid switching between settings sections always shows the section', async () => {
  await page.goto('/settings');
  const sections = page.getByRole('navigation', { name: 'Settings', exact: true });
  const section = (name: string) => sections.getByRole('link', { name, exact: true });
  for (const pause of PAUSES) {
    for (const name of ['Users', 'Connections', 'Users', 'Appearance', 'Users']) {
      await section(name).click();
      if (pause) await page.waitForTimeout(pause);
    }
    await expect(section('Users')).toHaveAttribute('aria-current', 'page');
    await settled(page);
  }
});

test('switching Discover lists brings every list in the same way', async () => {
  await page.goto('/discover');
  const lists = page.getByRole('group', { name: 'Lists' });
  const grid = page.locator('main#main ul.grid').first();
  for (const pause of PAUSES) {
    for (const name of ['Popular movies', 'Trending', 'Popular series', 'Trending', 'Popular movies']) {
      await lists.getByRole('radio', { name }).click({ force: true });
      if (pause) await page.waitForTimeout(pause);
    }
    await expect(lists.getByRole('radio', { name: 'Popular movies' })).toBeChecked();
    await expect(grid.getByRole('button').first()).toBeVisible();
    await settled(page);
  }
  // A switch replaces the grid, so titles that are in both lists animate like the rest.
  const before = await grid.elementHandle();
  await lists.getByRole('radio', { name: 'Trending' }).click({ force: true });
  await expect.poll(() => before!.evaluate((el) => el.isConnected)).toBe(false);
  await settled(page);
});

// Reads where every app gets its indexers from and the numbers Prowlarr
// collected, across the three indexer pages. Lives here to share the one sign-in.
test('the indexer pages show sources, numbers, what needs a look and priorities', async () => {
  await page.goto('/indexers');
  // Read everything now instead of waiting for the next collection run.
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText(/^Checked just now/)).toBeVisible();
  const pages = page.getByRole('navigation', { name: 'Pages in Indexers' });
  await pages.getByRole('link', { name: 'Compare', exact: true }).click();
  await expect(page).toHaveURL(/\/indexer-insights/);
  await expect(page.getByRole('heading', { level: 1, name: 'Indexers' })).toBeVisible();
  const main = page.locator('main');

  // Numbers from Prowlarr reach the comparison table, which sorts both ways.
  const table = page.getByRole('table', { name: 'Indexer comparison' });
  await expect(table.getByText('ExampleIndexer', { exact: true })).toBeVisible();
  // A narrower window drops columns instead of scrolling; "Answered" is one that stays.
  const answered = table.getByRole('columnheader', { name: /^Answered/ });
  await answered.getByRole('button').click();
  await expect(answered).toHaveAttribute('aria-sort', 'descending');
  await answered.getByRole('button').click();
  await expect(answered).toHaveAttribute('aria-sort', 'ascending');

  // Switching the range keeps the page and the address in step.
  await page.getByRole('radio', { name: '7 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=7d/);
  await expect(table).toBeVisible();

  // A row opens the indexer's details beside the table.
  await table.getByRole('button', { name: 'ExampleIndexer', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'ExampleIndexer' });
  await expect(panel.getByRole('heading', { name: 'Score', exact: true })).toBeVisible();
  // Where an indexer comes from, per app, lives in its details: Radarr gets it from Prowlarr.
  await expect(panel.getByRole('listitem').filter({ hasText: 'From Prowlarr' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // The one added by hand in Radarr 4K says so in its details.
  await table.getByRole('button', { name: 'Example Extra', exact: true }).click();
  const extra = page.getByRole('dialog', { name: 'Example Extra' });
  await expect(extra.getByRole('listitem').filter({ hasText: 'Radarr 4K' })).toContainText(
    'Added in the app',
  );
  await page.keyboard.press('Escape');
  await expect(extra).toHaveCount(0);

  // The priority watchdog starts off and plans priorities from the scores.
  await pages.getByRole('link', { name: 'Priorities', exact: true }).click();

  // Where the indexers come from: a mixed setup is explained per app, once.
  await expect(main.getByText(/Gets 1 from Prowlarr and has 1 added in the app/)).toBeVisible();

  // The mode is a radio card with what it does; its name starts with the title.
  const off = page.getByRole('radio', { name: /^Off\b/ });
  await expect(off).toBeChecked();
  await expect(
    main.getByRole('row', { name: /^ExampleIndexer, score \d+: priority 25 becomes 10( \(.*\))?$/ }).first(),
  ).toBeVisible();
  // Prowlarr syncs Radarr fully, so Radarr is left to Prowlarr.
  await expect(
    main.getByText('Prowlarr syncs it with “Full Sync”: every indexer comes with its priority.').first(),
  ).toBeVisible();
  const preview = page.getByRole('radio', { name: 'Preview only' });
  await preview.check({ force: true });
  await expect(preview).toBeChecked();
  // A preview writes nothing and logs what it would change.
  await page.getByRole('button', { name: 'Preview now' }).click();
  await expect(main.getByText('Last preview', { exact: false })).toBeVisible();
  await expect(main.getByText('Nothing yet.', { exact: false })).toHaveCount(0);
  await off.check({ force: true });
  await expect(off).toBeChecked();

  // Nothing may stay half faded after the charts came in.
  await settled(page);
});

// Shares this file's sign-in: the login route allows only a few attempts a minute.
test('the storage page shows each disk once, with the apps that use it, and settles', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  await nav.getByRole('link', { name: 'Library', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Pages in Library' })
    .getByRole('link', { name: 'Storage', exact: true })
    .click();
  await expect(page).toHaveURL(/\/storage/);
  await expect(page.getByRole('heading', { name: 'Library', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Check now' }).click();

  // Every app sees the same disk under /data: it is listed once.
  const media = page.getByRole('button', { name: /^\/data/ });
  await expect(media).toHaveCount(1);
  await expect(media).toContainText('2 TB free of 8 TB');
  await expect(media).toContainText('learning');
  // The container's own disk is listed apart; /etc/hosts is not a disk.
  await expect(page.getByRole('button', { name: /^\/ / })).toHaveCount(1);
  await expect(page.getByText('/etc/hosts')).toHaveCount(0);
  await expect(page.getByText('Used by', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Wardarr is still learning how fast /data fills', { exact: false }),
  ).toBeVisible();
  await settled(page);
});

// Library has a Catalog tab, between the statistics and the storage page.
test('the catalog is a tab of Library, opens, and settles', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  await nav.getByRole('link', { name: 'Library', exact: true }).click();
  const tabs = page.getByRole('navigation', { name: 'Pages in Library' });
  await expect(tabs.getByRole('link')).toHaveText(['Statistics', 'Catalog', 'Storage']);
  await tabs.getByRole('link', { name: 'Catalog', exact: true }).click();
  await expect(page).toHaveURL(/\/catalog/);
  await expect(page.getByRole('heading', { name: 'Library', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Worth a look', level: 2 })).toBeVisible();
  await settled(page);
});

// Before it is switched on the gatekeeper explains itself, suggests the
// download clients and lets the list be edited; switching it on saves.
test('the gatekeeper page offers presets, suggests the download clients and switches on', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  await nav.getByRole('link', { name: 'Downloads', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Pages in Downloads' })
    .getByRole('link', { name: 'Blocked files', exact: true })
    .click();
  await expect(page).toHaveURL(/\/gatekeeper/);
  await expect(page.getByRole('heading', { name: 'Downloads', level: 1 })).toBeVisible();
  await expect(page.getByText('Decide which files never get through')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch file blocking on' })).toBeVisible();

  const images = page.getByRole('switch', { name: 'Disc images' });
  await expect(images).toHaveAttribute('aria-checked', 'false');
  await images.click();
  await expect(images).toHaveAttribute('aria-checked', 'true');
  await page.getByText(/^All \d+ file types on the list$/).click();
  await expect(page.getByRole('button', { name: 'Remove .iso' })).toBeVisible();

  await page.getByLabel('Add file extensions').fill('.XYZ, ?!');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove .xyz' })).toBeVisible();

  // Switching it on saves the list; the page then shows what was blocked.
  await page.getByRole('button', { name: 'Switch file blocking on' }).click();
  await expect(page.getByText('Decide which files never get through')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('Downloads with blocked files', { exact: true })).toBeVisible();
  await settled(page);
});

// A page of Quality for admins with a media server: it reads plays the earlier stages recorded.
test('Converted streams is a tab of Quality and answers without a confident zero', async () => {
  await page.goto('/quality');
  const pages = page.getByRole('navigation', { name: 'Pages in Quality' });
  await pages.getByRole('link', { name: 'Converted streams', exact: true }).click();
  await expect(page).toHaveURL(/\/converted-streams$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Quality' })).toBeVisible();
  await expect(pages.getByRole('link', { name: 'Converted streams', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // The mock server plays one stream directly: nothing was converted, and the page says so in words.
  await expect(page.getByText('Why streams were converted')).toBeVisible();
  await expect(page.getByText('Nothing was converted for playback in this time.')).toBeVisible();
  // The range lives in the address.
  await page.getByRole('radio', { name: '7 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=7/);
  await settled(page);
});

// A page of Watching for admins with a media server, with Pause while streaming as a section of it.
test('Delivery is a tab of Watching, keeps the old pause address working and saves the upload speed', async () => {
  await page.goto('/now');
  const pages = page.getByRole('navigation', { name: 'Pages in Watching' });
  await pages.getByRole('link', { name: 'Delivery', exact: true }).click();
  await expect(page).toHaveURL(/\/delivery$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Watching' })).toBeVisible();
  await expect(pages.getByRole('link', { name: 'Delivery', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('alert')).toHaveCount(0);
  // The three views are one tab stop each, and the range lives in the address.
  await page.getByRole('radio', { name: '7 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=7/);
  // The upload speed is validated and stored: a headline needs it. The fields are open while it is not set.
  const field = page.getByLabel('Upload speed', { exact: true });
  if (!(await field.isVisible()))
    await page
      .getByText(/Set your upload speed|Change upload speed/)
      .first()
      .click();
  await field.fill('0');
  await expect(page.getByText('Enter a speed from 1 to 100000 Mbit/s.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save upload speed' })).toBeDisabled();
  // A decimal is a speed too: 1.5 Mbit/s is kept as 1.5, not rounded to 2.
  await field.fill('1.5');
  await page.getByRole('button', { name: 'Save upload speed' }).click();
  await expect(page.getByText('Upload speed saved.')).toBeVisible();
  await expect(field).toHaveValue('1.5');
  await field.fill('50');
  await page.getByRole('button', { name: 'Save upload speed' }).click();
  await expect(page.getByText('Upload speed saved.')).toBeVisible();
  // The form stays open under the person's hands after a save, with focus in it.
  await expect(field).toHaveValue('50');
  await expect(field).toBeFocused();
  // The data moved per person is its own view.
  await page.getByRole('tab', { name: 'Data moved' }).click();
  await expect(page).toHaveURL(/view=moved/);
  await expect(page.getByRole('alert')).toHaveCount(0);
  // Pause while streaming moved in as a section; the old address leads to it.
  await page.goto('/stream-pause');
  await expect(page).toHaveURL(/\/delivery\?view=pause$/);
  await expect(page.getByRole('tab', { name: 'Pause while streaming', selected: true })).toBeVisible();
  await page.goto('/stream-pause?tab=settings');
  await expect(page).toHaveURL(/\/delivery\?view=pause&tab=settings$/);
  await settled(page);
});

// The rules and the off switch must stay reachable once Pause is on, whatever is held right now.
test('Pause while streaming keeps its rules one button away, and focus goes there and back', async () => {
  const csrfToken = ((await (await page.request.get('/api/auth/me')).json()) as { csrfToken: string })
    .csrfToken;
  const view = (await (await page.request.get('/api/stream-pause')).json()) as {
    targets: Array<{ instanceId: string; rule: Record<string, unknown> }>;
    config: Record<string, unknown>;
  };
  const save = (enabled: boolean) =>
    page.request.put('/api/stream-pause/settings', {
      headers: { 'x-csrf-token': csrfToken },
      data: {
        ...view.config,
        enabled,
        targets: Object.fromEntries(view.targets.map((x) => [x.instanceId, { ...x.rule, enabled }])),
      },
    });
  expect((await save(true)).ok()).toBe(true);
  try {
    await page.goto('/delivery?view=pause');
    const open = page.getByRole('button', { name: 'Pause rules', exact: true });
    await expect(open).toBeVisible();
    await open.click();
    await expect(page).toHaveURL(/tab=settings/);
    const back = page.getByRole('button', { name: 'Back to what is held back' });
    await expect(back).toBeFocused();
    await back.click();
    await expect(page).not.toHaveURL(/tab=settings/);
    await expect(open).toBeFocused();
    // Opening the rules is a step in the history: the browser's Back returns to the overview.
    await open.click();
    await expect(page).toHaveURL(/tab=settings/);
    await page.goBack();
    await expect(page).not.toHaveURL(/tab=settings/);
    await expect(open).toBeVisible();
  } finally {
    // Leave Pause switched off, as the other specs expect it.
    await save(false);
  }
});

// ------------------------------------------------------------- navigation

const sidebar = () => page.getByRole('navigation', { name: 'Main navigation' }).first();

test('the sidebar lists the places, and a place with several pages shows them as tabs', async () => {
  await page.goto('/');
  await sidebar().getByRole('link', { name: 'Downloads', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Downloads' })).toBeVisible();
  await expect(sidebar().getByRole('link', { name: 'Downloads', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const pages = page.getByRole('navigation', { name: 'Pages in Downloads' });
  await expect(pages.getByRole('link', { name: 'Stuck downloads', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await pages.getByRole('link', { name: 'Blocked files', exact: true }).click();
  await expect(page).toHaveURL(/\/gatekeeper/);
  await expect(pages.getByRole('link', { name: 'Blocked files', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // The place stays marked while one of its other pages is open.
  await expect(sidebar().getByRole('link', { name: 'Downloads', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // Calendar is a page of Discover now, reached through its tab row.
  await sidebar().getByRole('link', { name: 'Discover', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Pages in Discover' })
    .getByRole('link', { name: 'Calendar' })
    .click();
  await expect(page).toHaveURL(/\/calendar$/);
});

test('the sidebar folds to an icon rail and back, remembered across reloads', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  // Labels stay as accessible names in the rail.
  await expect(sidebar().getByRole('link', { name: 'Library', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await sidebar().getByRole('link', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});

test('the command palette jumps to pages, settings and services', async () => {
  await page.goto('/');
  // The shortcut listens once the app shell is up.
  await expect(sidebar()).toBeVisible();
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Where to?' });
  await expect(input).toBeFocused();
  await input.fill('hunt');
  // Old names still find the page under its new name.
  await expect(page.getByRole('option').first()).toContainText('Auto search');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/hunting/);
  await expect(page.getByRole('heading', { level: 1, name: 'Quality' })).toBeVisible();

  // "/" opens it too; a German synonym finds the notifications settings.
  await page.locator('body').press('/');
  await input.fill('benachrichtigungen');
  await expect(page.getByRole('option').first()).toContainText('Notifications');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/section=notifications/);

  // Connected services are listed by name and open their settings.
  await page.keyboard.press('Control+k');
  await input.fill('sonarr');
  await expect(page.getByRole('option', { name: /Sonarr/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
});

// People is a place of its own for admins, once a media server is connected
// (stage 3 connects Jellyfin and plays something on it).
test('People is reachable from the sidebar and the palette, and shows who watched', async () => {
  await page.goto('/');
  await sidebar().getByRole('link', { name: 'People', exact: true }).click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  // The stage 3 mock played something on Jellyfin: one person, and Seerr knows them by the same name.
  await expect(page.getByText(/person watched in the last 30 days, on 1 server/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Attach Seerr user to/ })).toBeVisible();
  await settled(page);

  await page.goto('/');
  await expect(sidebar()).toBeVisible();
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Where to?' });
  await input.fill('who watches');
  await expect(page.getByRole('option').first()).toContainText('People');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/people$/);
  // The address changes before the page does, and the palette closes when the page changes: on a slow
  // machine a palette opened now is closed under the typing. Wait until the page is there.
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await settled(page);

  // Signals is the third page of People, and the palette finds it by what it is about. With one person and
  // no detections to raise, the page says what was looked at instead of claiming a clean bill of health.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Where to?' }).fill('impossible travel');
  await expect(page.getByRole('option').first()).toContainText('Signals');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signals$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Signals', exact: true }).first()).toBeVisible();

  // Automations is the fourth. With no rule yet it offers the templates, and nothing is on.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Where to?' }).fill('end a stream automatically');
  await expect(page.getByRole('option').first()).toContainText('Automations');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/automations$/);
  await expect(page.getByText('No rules yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Far apart/ })).toBeVisible();
  await settled(page);
});

test('on a phone the bottom bar opens a menu with the other places and their pages', async () => {
  await page.setViewportSize({ width: 400, height: 860 });
  await page.goto('/');
  const bar = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  // A place with several pages is a heading over its pages in the sheet.
  await menu.getByRole('link', { name: 'Profile sync', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page).toHaveURL(/\/trash/);
  await expect(page.getByRole('heading', { level: 1, name: 'Quality' })).toBeVisible();
  // The page is behind "Menu", so Menu is the highlighted entry.
  await expect(bar.getByRole('button', { name: 'Menu' })).toHaveAttribute('data-active', 'true');
  await page.setViewportSize({ width: 1280, height: 720 });
});

// A media server's running stream appears under Watching → Now with its controls; a confirm
// dialog previews what the viewer sees, and nothing is sent until it is confirmed.
test('the now page lists the running stream and previews a message before anything is sent', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  // Watching holds Now, Origins, Delivery, Live TV and Music, so the place is named Watching and Now is its first page.
  await nav.getByRole('link', { name: 'Watching', exact: true }).click();
  await expect(page).toHaveURL(/\/now/);
  await expect(page.getByRole('heading', { level: 1, name: 'Watching' })).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: 'Pages in Watching' })
      .getByRole('link', { name: 'Now', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  const main = page.locator('main#main');
  await expect(main.getByText('Example Harbor', { exact: true })).toBeVisible();
  await expect(main.getByText('Example Viewer', { exact: false }).first()).toBeVisible();

  await main.getByRole('button', { name: 'Send message' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Send a message to Example Viewer' });
  await expect(dialog).toBeVisible();
  // Nothing to preview until something is typed, and sending needs text.
  await expect(dialog.getByText('Nothing to show yet.')).toBeVisible();
  await dialog.getByLabel('Message').fill('Dinner is ready');
  await expect(dialog.getByText('Dinner is ready', { exact: false }).last()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // Cancelled: nothing was done, so there is no log of actions either.
  await expect(main.getByText('Recent actions')).toHaveCount(0);
  await settled(page);
});

// Origins is the second page of Watching: it tells home from outside without any place, says that no
// location database is set up (with the way to Settings → Privacy), never draws a map without places, and
// keeps its range in the address.
test('Origins is a tab of Watching and degrades honestly without a location database', async () => {
  await page.goto('/now');
  const pages = page.getByRole('navigation', { name: 'Pages in Watching' });
  await pages.getByRole('link', { name: 'Origins', exact: true }).click();
  await expect(page).toHaveURL(/\/origins$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Watching' })).toBeVisible();
  await expect(pages.getByRole('link', { name: 'Origins', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const main = page.locator('main#main');
  // The page answers in one of two honest ways: nothing played yet, or what is known without a place.
  await expect(
    main.getByText(/No plays in this time|plays? with a known address|no address for/).first(),
  ).toBeVisible();
  await expect(main.getByText('No location database is set up', { exact: false })).toBeVisible();
  await main.getByRole('link', { name: 'Set one up in Settings → Privacy' }).click();
  await expect(page).toHaveURL(/section=privacy/);
  await page.goBack();
  // No place in any play: no map, no empty frame.
  await expect(page.getByRole('group', { name: /Places plays came from/ })).toHaveCount(0);
  await page.getByRole('radio', { name: '7 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=7/);
  await settled(page);
});

// Live TV and Music are the last two pages of Watching. Without any recorded plays each says so in one sentence
// instead of drawing empty charts, and each keeps its range in the address. Statistics tells where they went.
test('Live TV and Music are tabs of Watching and are honest when nothing was recorded', async () => {
  await page.goto('/now');
  const pages = page.getByRole('navigation', { name: 'Pages in Watching' });
  await pages.getByRole('link', { name: 'Live TV', exact: true }).click();
  await expect(page).toHaveURL(/\/live-tv$/);
  await expect(pages.getByRole('link', { name: 'Live TV', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const main = page.locator('main#main');
  await expect(main.getByText('No live TV in this time')).toBeVisible();
  // No empty chart is drawn for what never happened.
  await expect(main.getByRole('group', { name: /Different live channels/ })).toHaveCount(0);
  await page.getByRole('radio', { name: '90 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=90/);

  await pages.getByRole('link', { name: 'Music', exact: true }).click();
  await expect(page).toHaveURL(/\/music$/);
  await expect(pages.getByRole('link', { name: 'Music', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(main.getByText('No music in this time')).toBeVisible();
  await page.getByRole('radio', { name: '7 days' }).check({ force: true });
  await expect(page).toHaveURL(/range=7/);
  await settled(page);
});

// History is the fourth page of Watching: how far the record of plays reaches, and the import. The media server's
// own record is read into a preview, imported (twice, the second time adds nothing) and rolled back.
test('History is a tab of Watching and imports and rolls back a server record', async () => {
  await page.goto('/now');
  const pages = page.getByRole('navigation', { name: 'Pages in Watching' });
  await pages.getByRole('link', { name: 'History', exact: true }).click();
  await expect(page).toHaveURL(/\/history$/);
  const main = page.locator('main#main');
  await expect(pages.getByRole('link', { name: 'History', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(main.getByText('Nothing imported yet')).toBeVisible();
  await settled(page);

  // The palette finds it by what people look for, in either language.
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Where to?' });
  await input.fill('importieren');
  await expect(page.getByRole('option').first()).toContainText('History');
  await page.keyboard.press('Escape');

  const readRecord = async () => {
    await main.getByRole('button', { name: 'Import history' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Import history' });
    await dialog.getByRole('button', { name: 'Read its record' }).click();
    await expect(page).toHaveURL(/history\?import=\d+/);
    await expect(dialog).toHaveCount(0);
  };

  await readRecord();
  // The preview: what will be added, who the names are, and what stays unknown.
  await expect(main.getByText('plays will be added')).toBeVisible();
  await expect(main.getByText('Example Viewer', { exact: true })).toBeVisible();
  await expect(main.getByText(/None has a bit rate or an address/)).toBeVisible();
  await main.getByRole('button', { name: 'Import 3 plays' }).click();
  await expect(main.getByText('plays were added')).toBeVisible();
  await expect(main.getByText('Done', { exact: true })).toBeVisible();
  const first = new URL(page.url()).searchParams.get('import');

  // The same record again adds nothing: every play is already there.
  await page.getByRole('link', { name: 'All imports' }).click();
  await expect(main.getByText('3 plays added')).toBeVisible();
  await readRecord();
  await expect(main.getByText(/All of them are already in Wardarr/)).toBeVisible();
  await expect(main.getByRole('button', { name: 'Nothing new to import' })).toBeDisabled();
  await main.getByRole('button', { name: 'Discard' }).click();
  await expect(page).toHaveURL(/\/history$/);

  // Rolling back asks first, then takes the plays out again.
  await page.goto(`/history?import=${first}`);
  await main.getByRole('button', { name: 'Roll back' }).click();
  const confirm = page.getByRole('dialog', { name: 'Roll back this import?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Roll back' }).click();
  await expect(main.getByText(/This import was rolled back/)).toBeVisible();
  await main.getByRole('button', { name: 'Remove it from the list' }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(main.getByText('Nothing imported yet')).toBeVisible();
  await settled(page);
});
