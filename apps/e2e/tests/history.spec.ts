// History, against the demo build (its recorded answers and in-memory changes): how far the record reaches, the
// imports with their previews, honest numbers where an imported play does not know, and a phone-width layout.
import { expect, test, type Page } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:18585' });

test('History shows how far the record reaches and what was imported', async ({ page }) => {
  await page.goto('/now');
  const pages = page.getByRole('navigation', { name: 'Pages in Watching' });
  await pages.getByRole('link', { name: 'History', exact: true }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Watching' })).toBeVisible();

  // The answer first: one number, what part of it was imported, and where Wardarr's own watching starts.
  await expect(page.getByText('plays on record')).toBeVisible();
  await expect(page.getByText(/were imported and know less/)).toBeVisible();
  await expect(page.getByText(/Wardarr has watched plays itself since/)).toBeVisible();
  const chart = page.getByRole('group', { name: 'Plays per month' }).first();
  await expect(chart).toBeVisible();
  // The legend names both parts, each with its count.
  await expect(page.getByText(/^Watched by Wardarr\s*[\d,.]+$/)).toBeVisible();
  await expect(page.getByText(/^Imported\s*[\d,.]+$/)).toBeVisible();

  // Both imports are listed with where they stand.
  await expect(page.getByText('Jellyfin, from plays-two-years.csv')).toBeVisible();
  await expect(page.getByText('Ready to import', { exact: true })).toBeVisible();

  // What an imported play does not know is one click away, not hidden in a guide.
  await page.getByText('What an imported play does not know').click();
  await expect(page.getByText(/no bit rate, no player address and no place/)).toBeVisible();
});

test('a preview names the people, imports on a click, and rolls back after a confirmation', async ({
  page,
}) => {
  await page.goto('/history');
  await page.getByRole('button', { name: 'Open the import Emby, from older-plays.csv' }).click();
  await expect(page).toHaveURL(/import=2$/);
  await expect(page.getByText('plays will be added')).toBeVisible();
  // Each name goes to an account; a new name is said to be new, and a match by case is said so.
  await expect(page.getByText(/A new account/).first()).toBeVisible();
  await expect(page.getByText(/Account jonas/)).toBeVisible();
  await expect(page.getByText(/None has a bit rate or an address/)).toBeVisible();

  await page.getByRole('button', { name: 'Import 60 plays' }).click();
  await expect(page.getByText('plays were added')).toBeVisible();
  await expect(page.getByText('Done', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Roll back' }).click();
  const confirm = page.getByRole('dialog', { name: 'Roll back this import?' });
  await expect(confirm).toBeVisible();
  // A destructive confirmation starts on Cancel: Enter cannot undo by accident.
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirm.getByRole('button', { name: 'Roll back' }).click();
  await expect(page.getByText(/This import was rolled back/)).toBeVisible();
});

test('a file import shows how it was read, with the first rows, and the names can be changed', async ({
  page,
}) => {
  await page.goto('/history?import=2');
  const reading = page.getByRole('heading', { name: 'How to read this file' });
  await expect(reading).toBeVisible();
  await expect(page.getByText(/The file has these columns: started_at, user/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The first rows as Wardarr reads them' })).toBeVisible();
  // Everything needed was found: the columns are folded under one line until the person asks.
  await expect(page.getByLabel('Start time (needed)')).toBeHidden();
  await page.getByText(/^Looks right./).click();
  await expect(page.getByLabel('Start time (needed)')).toHaveValue('started_at');
  // A change is a draft: Import gives way to one action that updates the preview first.
  await expect(page.getByRole('button', { name: 'Import 60 plays' })).toBeEnabled();
  await page.getByLabel('How dates are written').selectOption('dayFirst');
  await expect(page.getByRole('button', { name: 'Update the preview' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import 60 plays' })).toHaveCount(0);
  await expect(page.getByText(/Update the preview before importing/).first()).toBeVisible();
});

test('the retention card says imported plays are exempt and offers to remove old ones', async ({ page }) => {
  await page.goto('/history');
  await expect(page.getByRole('heading', { name: 'How long imported plays are kept' })).toBeVisible();
  await expect(page.getByLabel('Remove imported plays older than (days)')).toBeVisible();
  // The field is filled in: focusing it selects the number, so typing replaces it (no 36530).
  const days = page.getByLabel('Remove imported plays older than (days)');
  await days.focus();
  await page.keyboard.type('30');
  await expect(days).toHaveValue('30');
  // And it can be empty while typing, without the page deciding on a number.
  await days.fill('');
  await expect(days).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Remove them' })).toBeDisabled();
});

test('the Library says how many plays could not be counted instead of showing a confident zero', async ({
  page,
}) => {
  await page.goto('/library?range=365');
  await expect(
    page.getByText(/imported plays? do(es)? not say how (it|they) w(as|ere) delivered/),
  ).toBeVisible();
  await expect(page.getByText(/imported plays? ha(s|ve) no play time/)).toBeVisible();
});

test('History fits a phone: no sideways scrolling, and the chart and the list are there', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/history');
  await expect(page.getByText('plays on record')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import history' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the way a file is read fits a phone, and the update button sits where the changes are made', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/history?import=2');
  await page.getByText(/^Looks right./).click();
  await page.getByLabel('How dates are written').selectOption('dayFirst');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  // Nothing inside the card is wider than the card, in either theme.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const wide = await page.evaluate(() => {
      const card = document.querySelector('section:has(select)');
      if (!card) return -1;
      return [...card.querySelectorAll('select, input')].filter(
        (el) => el.getBoundingClientRect().right > card.getBoundingClientRect().right + 0.5,
      ).length;
    });
    expect(wide).toBe(0);
  }
  // A second button under the changes, so the person need not scroll back up.
  await expect(page.getByRole('button', { name: 'Update the preview' })).toHaveCount(2);
});

test('a file whose times cannot be read says so once, and shows how it is read', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/history?import=3');
  await expect(page.getByRole('heading', { name: /day-first\.csv/ })).toBeFocused();
  // One story, not two: the columns were found, the times were not.
  await expect(page.getByText(/None of the rows could be used/)).toBeVisible();
  await expect(page.getByText('Wardarr found the columns but could not read the times.')).toBeVisible();
  await expect(page.getByText(/could not tell which column is which/)).toHaveCount(0);
  await expect(page.getByText(/^Looks right\./)).toHaveCount(0);
  // It is open, with the times quoted next to the choice of date.
  await expect(page.getByLabel('Start time (needed)')).toBeVisible();
  await expect(page.getByText(/These times could not be read: 05\/03\/2024 20:11/)).toBeVisible();
  // The rarely used identifiers are folded away.
  await expect(page.getByLabel('IMDb ID')).toBeHidden();
  await page.getByLabel('How dates are written').selectOption('dayFirst');
  // A draft hides the old complaint and puts the button and the note under the changed controls.
  await expect(page.getByText(/These times could not be read/)).toHaveCount(0);
  const inCard = page.locator('section').filter({ hasText: 'How to read this file' });
  await expect(inCard.getByRole('button', { name: 'Update the preview' })).toBeVisible();
  await expect(inCard.getByText(/Update the preview before importing/)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

/** What sticks out of its card: anything visible whose right edge is past the card's, outside a chart or a scroller. */
const outsideCards = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const card of document.querySelectorAll('main section')) {
      const edge = card.getBoundingClientRect().right + 1;
      for (const el of card.querySelectorAll('*')) {
        const hidden = el.closest('svg, .sr-only, [class*="overflow-x"]');
        if (hidden && card.contains(hidden) && hidden !== card) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > edge) out.push(`${el.tagName} ${(el.textContent ?? '').slice(0, 30)}`);
      }
    }
    return out;
  });

test('History, its import pages and dialogs fit a phone, also with wider letters than this machine has', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const whole = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await outsideCards(page)).toEqual([]);
  };
  const dialogFits = async () => {
    const wide = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      if (!d) return -1;
      const box = d.getBoundingClientRect();
      return [...d.querySelectorAll('*')].filter(
        (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > box.right + 1,
      ).length;
    });
    expect(wide).toBe(0);
  };
  for (const spacing of ['0', '0.12em', '0.4em', '0.8em']) {
    const letters = () => page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    await page.goto('/history');
    await letters();
    await expect(page.getByText('plays on record')).toBeVisible();
    await whole();
    // The start dialog, with its choice of source and the one calm line.
    await page.getByRole('button', { name: 'Import history' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await dialogFits();
    await page.keyboard.press('Escape');
    // A file that is ready, with its columns opened and a change made; and one that could not read its times.
    for (const id of [2, 3]) {
      await page.goto(`/history?import=${id}`);
      await letters();
      await expect(page.getByRole('heading', { name: 'How to read this file' })).toBeVisible();
      if (id === 2) await page.getByText(/^Looks right\./).click();
      await page.getByLabel('How dates are written').selectOption('dayFirst');
      await whole();
    }
    // The question before a roll-back.
    await page.goto('/history?import=1');
    await letters();
    await page.getByRole('button', { name: 'Roll back' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await dialogFits();
  }
});
