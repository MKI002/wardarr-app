// People, against the demo build (its recorded answers and in-memory changes):
// who watches on which server, why two accounts may be one person, merging
// with undo, a person's own page, and a phone-width layout.
import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:18585' });

test('People shows who watches on which server and opens a person', async ({ page }) => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' }).first();
  await nav.getByRole('link', { name: 'People', exact: true }).click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  // What the words mean, once, in three lines.
  await expect(page.getByText('Login', { exact: true })).toBeVisible();
  await expect(page.getByText('Viewer', { exact: true })).toBeVisible();

  // The first screen is the answer: a row per person, a dot per server.
  const chart = page.getByRole('group', { name: 'Plays per person and server' });
  await expect(chart).toBeVisible();
  await expect(page.getByText(/\d+ of them watched on more than one server\./)).toBeVisible();
  const rows = chart.getByRole('button');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(4);

  // One tab stop for the chart, arrow keys move between the people.
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText(/^(Jonas|Mira|Demo|Lena|mira\.k) on /).first()).toBeVisible();

  // A person has a page of their own, with the way back.
  await chart.getByRole('button', { name: /^Jonas: / }).click();
  await expect(page).toHaveURL(/person=\d+/);
  await expect(page.getByRole('heading', { level: 2, name: 'Jonas' })).toBeVisible();
  await expect(page.getByText('Jonas on Jellyfin', { exact: true })).toBeVisible();
  await expect(page.getByText('jonas on Emby', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('group', { name: 'Plays per day and server' })).toBeVisible();
  await page.getByRole('link', { name: 'All people' }).click();
  await expect(page).toHaveURL(/\/people$/);
});

test('a suggestion shows why, merges on a click, and can be undone', async ({ page }) => {
  await page.goto('/people');
  const card = page.getByRole('article', { name: 'Mira and mira.k may be the same person' });
  // The reasons are listed, including what was left out and why.
  await expect(card.getByText('Why these two')).toBeVisible();
  await expect(card.getByText(/The Seerr user “Mira” lists both names/)).toBeVisible();
  await expect(card.getByText(/The same device was used recently on both servers/)).toBeVisible();
  await expect(card.getByText(/proves nothing/)).toBeVisible();
  await expect(card.getByText('Likely the same person')).toBeVisible();

  // Nothing is merged yet: the two are separate people in the chart.
  const chart = page.getByRole('group', { name: 'Plays per person and server' });
  await expect(chart.getByRole('button', { name: /^mira\.k: / })).toBeVisible();

  await card.getByRole('button', { name: /^Merge into/ }).click();
  await expect(card).toHaveCount(0);
  await expect(chart.getByRole('button', { name: /^mira\.k: / })).toHaveCount(0);
  const toast = page.locator('[data-toast]').filter({ hasText: 'are now one person' });
  await expect(toast).toBeVisible();
  // The focus moves to Undo, so the keyboard can reach it before the message goes.
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeFocused();

  // The change is logged, and undo puts the two apart again.
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(chart.getByRole('button', { name: /^mira\.k: / })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Mira and mira.k may be the same person' })).toBeVisible();
});

test('a name alone is only a weak match, kept apart from the rest', async ({ page }) => {
  await page.goto('/people');
  const fold = page.getByText(/^1 weak match \(one clue only/);
  await expect(fold).toBeVisible();
  await fold.click();
  const weak = page.getByRole('article', { name: 'Sam and Sam may be the same person' });
  await expect(weak.getByText('Possibly the same person')).toBeVisible();
  await expect(weak.getByText(/The same name on two servers/)).toBeVisible();
  // "Not the same person" is remembered, and it is undoable too.
  await weak.getByRole('button', { name: 'Not the same person' }).click();
  await expect(weak).toHaveCount(0);
  // The mark is listed, and can be taken off: the pair is suggested again.
  await page.getByText(/^Kept apart \(1\)/).click();
  await page.getByRole('button', { name: /^Suggest Sam .* together again$/ }).click();
  await expect(page.getByText(/^1 weak match \(one clue only/)).toBeVisible();
});

test('forgetting a person says what stays, and moves the focus to the list', async ({ page }) => {
  await page.goto('/people?person=1');
  await page.getByRole('button', { name: 'Forget', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/appears as a new person with all its old plays/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Forget this person' }).click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.locator('[data-dot-row]').first()).toBeFocused();
});

test('the page fits a phone: no sideways scrolling, chart and cards readable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/people');
  await expect(page.getByRole('group', { name: 'Plays per person and server' })).toBeVisible();
  await expect(page.getByRole('article').first()).toBeVisible();
  // The numbers are under each name on a phone, not at the end of the row.
  await expect(page.getByText(/^\d+ plays · /).first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  for (const range of [30, 365]) {
    await page.goto(`/people?person=1&range=${range}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Jonas' })).toBeFocused();
    // At most 30 columns (the 30-day view is in days), and cells stay wide enough to see.
    const cells = page.getByRole('group', { name: 'Plays per day and server' }).getByRole('img');
    expect(await cells.count()).toBeLessThanOrEqual(2 * 30);
    // The layout width, not the one a spring is still scaling.
    expect(await cells.first().evaluate((el) => (el as HTMLElement).offsetWidth)).toBeGreaterThanOrEqual(7);
    // The ticks carry the year once the range is longer than three months.
    if (range > 90) await expect(page.getByText(/\b20\d\d$/).first()).toBeVisible();
  }
  await page.goto('/people?person=1&range=90');
  await expect(page.getByRole('heading', { level: 2, name: 'Jonas' })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});
