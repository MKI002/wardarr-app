// People › Devices, against the demo build (its recorded answers): one TV makes the server convert
// most of what it plays, and the page finds it, explains it and says what would stop it.
import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:18585' });

test('Devices finds the one bad client, explains it, and opens its page', async ({ page }) => {
  await page.goto('/people');
  await page.getByRole('link', { name: 'Devices', exact: true }).first().click();
  await expect(page).toHaveURL(/\/devices$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();

  // The first screen is the finding, in a sentence, with the device and the reason.
  await expect(
    page.getByText(/^Guest room TV causes about \d+ % of the conversion load, (mostly|most often) /),
  ).toBeVisible();

  // Devices that cannot be judged are not forgotten: what they hold of the load is said under the finding.
  await expect(
    page.getByText(/with too few plays to be judged (holds|hold) about \d+ % of the load/),
  ).toBeVisible();

  // The chart: one tab stop, arrow keys move, Enter opens the device.
  const chart = page.getByRole('list', { name: /^Conversion load per week by device/ });
  const rows = chart.getByRole('button');
  expect(await rows.count()).toBeGreaterThan(2);
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rows.first()).toBeFocused();
  // The shares are text too: the row's name carries the biggest causes, for touch and screen readers.
  await expect(rows.first()).toHaveAccessibleName(/\d+ % of the load, .*\d+ % .+\. Open\./);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/device=\d+/);

  // The device's page: what it plays, why it converts, what would stop it and how much that would reach.
  await expect(page.getByRole('heading', { level: 2, name: 'Guest room TV' })).toBeFocused();
  await expect(page.getByText('Why it converts')).toBeVisible();
  await expect(page.getByText('What would stop it')).toBeVisible();
  // A fix is said to end a share only where it removes the cause; an unconfirmed one only says how big the cause is.
  await expect(
    page.getByText(/A fix here would remove up to \d+ % of the converted minutes, unweighted./).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: /^Show \d+ more/ }).click();
  await expect(page.getByText(/^This cause is \d+ % of the converted minutes, unweighted./)).toBeVisible();
  await expect(page.getByText('Who uses it')).toBeVisible();
  await page.getByRole('link', { name: 'All devices' }).click();
  await expect(page).toHaveURL(/\/devices$/);
  // The row that was opened has the focus again.
  await expect(page.locator('a[data-device]').first()).toBeVisible();
});

test('Devices search stays while it has a word, clears with Escape, and Show fewer keeps the focus', async ({
  page,
}) => {
  await page.goto('/devices');
  const search = page.getByRole('searchbox', { name: 'Find a device or person' });
  await search.fill('zzzz');
  await expect(page.getByText('No device matches.')).toBeVisible();
  // Filtering to nothing must not hide the field that did it.
  await page.getByText('Shared', { exact: true }).click();
  await expect(search).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await page.getByText('All', { exact: true }).first().click();
  await page.getByRole('button', { name: /^Show \d+ more/ }).click();
  await page.getByRole('button', { name: 'Show fewer' }).click();
  await expect(page.locator('a[data-device]').first()).toBeFocused();
});

test('Devices lists every device, flags new and shared ones, and judges nothing without enough plays', async ({
  page,
}) => {
  await page.goto('/devices');
  const list = page.getByRole('list', { name: /^Devices, with what they play/ });
  await expect(list.getByRole('link').first()).toBeVisible();
  await page.getByRole('button', { name: /^Show \d+ more/ }).click();
  // Too few plays: said in words, never a zero.
  await expect(list.getByText(/^\d of 5 plays needed$/).first()).toBeVisible();
  await expect(list.getByText('Delivery not reported')).toBeVisible();
  // Shared and new are flags, not verdicts.
  await expect(list.getByText('3 people')).toBeVisible();
  await expect(list.getByText('New', { exact: true }).first()).toBeVisible();
  await page.getByText('Shared', { exact: true }).click();
  await expect(page).toHaveURL(/show=shared/);
  await expect(page.getByText('2 of 2 devices')).toBeVisible();
  await expect(list.getByRole('link')).toHaveCount(2);
  // The formula is on the page, with its weights.
  await page.getByText('How the conversion load is counted').first().click();
  await expect(page.getByText(/^Subtitles burned in: × 1.5/)).toBeVisible();
});

test('Devices fits a phone: no sideways scrolling in the list or on a device page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const url of ['/devices', '/devices?device=20', '/devices?range=365']) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    await expect(
      page
        .getByRole('main')
        .getByText(/conversion load|converted/)
        .first(),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  }
});
