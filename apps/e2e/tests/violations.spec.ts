// People › Signals › Log, against the demo build (its recorded answers): what was found and decided, per person
// and in time, the record under it, one entry opened with its evidence, a note, and the file taken out.
import { expect, test, type Page } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:18585' });

test('The log says what happened in a sentence, as a chart you can drive with the keyboard, and as a list', async ({
  page,
}) => {
  await page.goto('/signals');
  await page.getByText(/^Log$/).click();
  await expect(page).toHaveURL(/view=log/);
  await expect(page.getByText(/^Wardarr found \d+ signals? in the last 90 days\. Admins /)).toBeVisible();

  // One tab stop, arrows move between marks, and every mark says what it holds.
  const chart = page.getByRole('list', { name: 'When signals were found and decided, by person' });
  const marks = chart.getByRole('button', { name: /, .+: / });
  expect(await marks.count()).toBeGreaterThan(2);
  await expect(chart.locator('button[tabindex="0"]')).toHaveCount(1);
  await marks.first().focus();
  await page.keyboard.press('End');
  await expect(chart.locator('button:focus')).toHaveCount(1);
  await page.keyboard.press('Home');
  await expect(marks.first()).toHaveAccessibleName(/^.+, .+: .+ \d+/);

  // Choosing a mark narrows the list below to that person and week.
  await marks.first().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/person=\d+/);
  await expect(page).toHaveURL(/from=/);
  // The mark that had focus is gone with the old lanes: focus moves to the cell that replaces it, in the
  // same week, never to the page. The line that says what is shown is a live region, so it is heard.
  await expect(
    page.getByRole('list', { name: 'When signals were found and decided, by detection' }),
  ).toBeVisible();
  await expect(page.locator('[data-case-cell]:focus')).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: /^Showing / })).toBeVisible();
  await page.getByRole('button', { name: 'Show everything', exact: true }).click();
  await expect(page).not.toHaveURL(/from=/);
});

test('An entry opens with what Wardarr saw, what happened, and the sessions kept when it was confirmed', async ({
  page,
}) => {
  await page.goto('/signals?view=log&group=confirmed');
  await page.getByRole('button', { name: /^Sam Two places at once Confirmed by .*Open this entry/ }).click();
  const drawer = page.getByRole('dialog');
  await expect(
    drawer.getByText(/^Streams open at once in Lindenau, Germany and Santa Mirra, Spain/),
  ).toBeVisible();
  await expect(drawer.getByText(/Confirmed by Demo/)).toBeVisible();
  await expect(drawer.getByText(/^Kept when it was confirmed on /)).toBeVisible();
  await expect(drawer.getByText(/The Salt Archive/).first()).toBeVisible();
  // The address of the player is never on it.
  await expect(drawer.getByText(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/)).toHaveCount(0);
  // The signal is gone (pruned): no way to decide about it, no field for a note.
  await expect(drawer.getByLabel('Add a note')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Open the signal' })).toHaveCount(0);
});

test('A decision shows in the log with who made it, and a note is added to the record, not edited in', async ({
  page,
}) => {
  await page.goto('/signals');
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.keyboard.press('Escape');

  // Without a reload: the demo keeps what is decided in memory.
  await page.getByText(/^Log$/).click();
  await page.getByLabel('Search').fill('Odile');
  await page.getByRole('button', { name: /^Odile Impossible travel Confirmed by .*Open this entry/ }).click();
  const entry = page.getByRole('dialog');
  await expect(entry.getByText(/Confirmed by Demo/).first()).toBeVisible();
  // The signal is still there, so a note can follow.
  await entry.getByLabel('Add a note').fill('Told her the limit is two.');
  await entry.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Note added.')).toBeVisible();
  await expect(entry.getByText(/Note: Told her the limit is two\./)).toBeVisible();
  // Ready for the next one: focus is back in the field, not lost with the button that was pressed.
  await expect(entry.getByLabel('Add a note')).toBeFocused();
  await expect(entry.getByText(/^\d+ characters? left$/).first()).toBeVisible();
});

test('An entry about no signal is one sentence, not an empty case', async ({ page }) => {
  await page.goto('/signals?view=log&group=changes');
  // The way back is there when only a type is chosen, and the line says which.
  await expect(page.getByRole('status').filter({ hasText: /^Showing Changes and exports/ })).toBeVisible();
  await page.getByRole('button', { name: /exported \d+ entries as CSV.*Open this entry/ }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: /exported \d+ entries as CSV\./ })).toBeVisible();
  await expect(drawer.getByText('What Wardarr saw')).toHaveCount(0);
  await expect(drawer.getByText('The sessions')).toHaveCount(0);
  await expect(drawer.getByText(/The signal is gone|not kept/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Show everything', exact: true }).click();
  await expect(page).not.toHaveURL(/group=/);
});

test('A search with no answer says what will be here, and the way back', async ({ page }) => {
  await page.goto('/signals?view=log');
  await page.getByLabel('Search').fill('zzzz-nobody');
  await expect(page.getByText('No entries match')).toBeVisible();
  // One offer, not two: the line above the list has the button, the empty state does not repeat it.
  await expect(page.getByRole('button', { name: 'Show everything', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Show everything', exact: true }).click();
  await expect(page.getByText('No entries match')).toHaveCount(0);
});

test('The log can be searched, narrowed to confirmed decisions, and taken out as a file that is noted in it', async ({
  page,
}) => {
  await page.goto('/signals?view=log');
  await page.getByLabel('Search').fill('cousin');
  await expect(page).toHaveURL(/q=cousin/);
  await expect(page.getByText(/lent the account to a cousin/)).toBeVisible();
  await page.getByRole('button', { name: 'Show everything', exact: true }).click();

  // What the file will hold is said before it is taken, and the toast says the same number.
  const scope = await page.getByText(/^Exports the \d+ entr(y|ies) matching/).textContent();
  const rows = /^Exports the (\d+)/.exec(scope ?? '')![1];
  expect(Number(rows)).toBeGreaterThan(8);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as CSV' }).click();
  expect((await download).suggestedFilename()).toBe('wardarr-log.csv');
  await expect(page.getByText(new RegExp(`^Exported ${rows} entries\\.`))).toBeVisible();

  // The old address of the Confirmed list still leads to what it showed.
  await page.goto('/signals?view=confirmed');
  await expect(page).toHaveURL(/view=log/);
  await expect(page).toHaveURL(/group=confirmed/);
});

test('How long the log is kept is set with the other detection settings, and the rule for it is said once', async ({
  page,
}) => {
  await page.goto('/signals?view=detections');
  const card = page.locator('section', { has: page.getByText('Keep entries for') });
  await card.getByLabel('Keep entries for').fill('180');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.').first()).toBeVisible();
  await page.locator('fieldset').getByText('Log', { exact: true }).click();
  await page.getByText('What is kept').click();
  await expect(page.getByText(/^Entries are kept 180 days/)).toBeVisible();
});

test('The log fits a phone, and moves without animation when asked to', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    reducedMotion: 'reduce',
    baseURL: 'http://127.0.0.1:18585',
  });
  const page = await context.newPage();
  await page.goto('/signals?view=log');
  await expect(page.getByText(/^Wardarr found \d+ signals?/)).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  // No mark is narrower than a fingertip allows: the chart scrolls inside its card instead of squeezing.
  const cell = await page.locator('[data-case-cell]').first().boundingBox();
  expect(cell!.width).toBeGreaterThanOrEqual(27);
  // It opens at its right end: the newest week and "now" are in view, not clipped.
  const end = await page.locator('[data-chart-end]').boundingBox();
  expect(end!.x).toBeGreaterThan(0);
  expect(end!.x + end!.width).toBeLessThanOrEqual(360);
  await page
    .getByRole('button', { name: /Open this entry/ })
    .first()
    .click();
  await expect(page.getByRole('dialog').getByText('What Wardarr saw')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  await context.close();
});

test('One detection across everybody can be chosen', async ({ page }) => {
  await page.goto('/signals?view=log');
  await page.getByRole('button', { name: /^Detection/ }).click();
  await page.getByRole('menuitemradio', { name: 'Unused accounts' }).click();
  await expect(page).toHaveURL(/rule=dormancy/);
  await expect(page.getByRole('status').filter({ hasText: /^Showing Unused accounts/ })).toBeVisible();
});

test('A person has a way into their history from their signals', async ({ page }) => {
  await page.goto('/signals');
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'History of Odile' }).click();
  await expect(page).toHaveURL(/view=log/);
  await expect(page).toHaveURL(/person=\d+/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(/^For Odile, Wardarr found /)).toBeVisible();
  await expect(page.getByRole('button', { name: /Open this entry/ }).first()).toBeVisible();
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

test('The log, its drawer and the settings card fit a phone, also with wider letters than this machine has', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    baseURL: 'http://127.0.0.1:18585',
  });
  const page = await context.newPage();
  const whole = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await outsideCards(page)).toEqual([]);
  };
  for (const spacing of ['0', '0.12em', '0.4em', '0.8em']) {
    const letters = () => page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    // The view picker keeps room for every pill, Log included.
    await page.goto('/signals');
    await letters();
    await expect(page.getByRole('radio', { name: 'Log' })).toBeVisible();
    await whole();
    await page.goto('/signals?view=log');
    await expect(page.getByText(/^Wardarr found \d+ signals?/)).toBeVisible();
    await letters();
    await whole();
    await page
      .getByRole('button', { name: /Open this entry/ })
      .first()
      .click();
    await expect(page.getByRole('dialog').getByText('What Wardarr saw')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await page.goto('/signals?view=detections');
    await expect(page.getByText('Keep entries for')).toBeVisible();
    await letters();
    await whole();
  }
  await context.close();
});
