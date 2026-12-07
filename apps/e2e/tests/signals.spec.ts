// People › Signals, against the demo build (its recorded answers): who has something to look at, the evidence
// behind a signal, marking one as expected (and what that teaches), the detections and a phone.
import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:18585' });

test('Signals leads with who has something open, and shows the evidence behind a signal', async ({
  page,
}) => {
  await page.goto('/people');
  await page.getByRole('link', { name: 'Signals', exact: true }).first().click();
  await expect(page).toHaveURL(/\/signals$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();

  // The first screen is the finding in a sentence, then who it is about.
  await expect(page.getByText(/^\d+ signals? to look at, for \d+ people\.$/)).toBeVisible();
  // How often a decision was "expected", quietly, with a note when that is too few to mean anything.
  await expect(
    page.getByText(/^Of \d+ decided so far, \d+ were marked as expected\. Too few to say/),
  ).toBeVisible();
  const chart = page.getByRole('list', { name: 'Open signals by person and kind' });
  const rows = chart.getByRole('button');
  expect(await rows.count()).toBeGreaterThan(1);
  // One tab stop, arrow keys move, Home and End jump; the row's name says what it holds.
  await expect(chart.locator('button[tabindex="0"]')).toHaveCount(1);
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rows.first()).toBeFocused();
  await expect(rows.first()).toHaveAccessibleName(/^Odile: 3 to look at, .*Impossible travel 1/);

  // Choosing a person narrows the list to theirs.
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/person=\d+/);
  await expect(page.getByText(/^Showing Odile$/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pavel,/ })).toHaveCount(0);

  // The evidence: the sentence, the sessions as a chart and as text, and what to be careful about.
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  const drawer = page.getByRole('dialog');
  await expect(
    drawer.getByText(/^Played in Lindenau, Germany, then in Port Alder, Portugal 45 minutes later/),
  ).toBeVisible();
  const lanes = drawer.getByRole('group', { name: /^When these sessions ran, by place/ });
  await expect(lanes).toBeVisible();
  // One tab stop; the arrow keys read one session at a time.
  await lanes.focus();
  await page.keyboard.press('ArrowRight');
  await expect(lanes.locator('xpath=../p[last()]')).toContainText(' to ');
  await expect(drawer.getByText(/Living room TV/).first()).toBeVisible();
  await expect(drawer.getByText('The distance shown is the least it could be.')).toBeVisible();
  // Confidence is a word, with what it rests on.
  await expect(drawer.getByText(/(High|Medium|Low) confidence\./)).toBeVisible();
});

test('Marking a signal as expected teaches what is normal, and can be taken back', async ({ page }) => {
  await page.goto('/signals');
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  const drawer = page.getByRole('dialog');
  // The three decisions are said in a line each, before anything is clicked.
  await expect(
    drawer.getByText('Acknowledge: you have seen it. It stays in the list and in the count.'),
  ).toBeVisible();
  await drawer.getByRole('button', { name: 'Mark as expected…' }).click();
  // Focus moves to the form's first field, not back to the page.
  await expect(drawer.getByRole('checkbox').first()).toBeFocused();
  // Only what the evidence saw can be taught.
  await drawer.getByText(/Port Alder, Portugal is a place they use/).click();
  await expect(
    drawer.getByText(
      /^(No other signal of theirs depends on this\.|This also marks \d+ other signals? of theirs as expected\.)$/,
    ),
  ).toBeVisible();
  await drawer.getByLabel('Note').fill('Her sister lives there.');
  await drawer.getByRole('button', { name: 'Mark as expected', exact: true }).click();
  // Said in the drawer, with its Undo: a toast waits behind an open drawer.
  await expect(drawer.getByText(/^Marked as expected\. Wardarr tells you again/)).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Undo' })).toBeVisible();
  // What it taught is listed, with a way to take it back.
  await expect(drawer.getByText('What marking this taught')).toBeVisible();
  await expect(drawer.getByText(/^Port Alder, Portugal is a place they use/)).toBeVisible();
  await page.keyboard.press('Escape');

  // It moved to the Expected list, with its note and who said so.
  await page.getByText('Expected', { exact: true }).click();
  await expect(page).toHaveURL(/view=expected/);
  await expect(page.getByText('Note: Her sister lives there.')).toBeVisible();
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reopen' }).click();
  await expect(
    page.getByRole('dialog').getByText(/^Reopened\. What it taught is taken back\./),
  ).toBeVisible();
});

// East of UTC the day of a holiday must still be the day that was picked: the server keeps the end of that day in UTC.
test.describe('in New Zealand', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });
  test('holiday mode shows the last day that was picked, not the next one', async ({ page }) => {
    await page.goto('/signals?view=expected');
    await page.getByLabel('See what Wardarr has learned about').selectOption({ label: 'Mira' });
    const card = page.locator('section', { has: page.getByText('What Wardarr has learned about Mira') });
    await card.getByText('Set holiday mode ahead of a trip').click();
    const last = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    await card.getByLabel('Last day away').fill(last);
    await card.getByRole('button', { name: 'Set holiday mode' }).click();
    const shown = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(`${last}T12:00:00Z`),
    );
    await expect(card.getByText(new RegExp(`^Away until ${shown}`))).toBeVisible();
  });
});

test('What Wardarr has learned about a person is listed, can be removed, and holiday mode can be set ahead', async ({
  page,
}) => {
  await page.goto('/signals?view=expected');
  await page.getByLabel('See what Wardarr has learned about').selectOption({ label: 'Mira' });
  await expect(page).toHaveURL(/person=\d+/);
  const card = page.locator('section', { has: page.getByText('What Wardarr has learned about Mira') });
  await expect(card.getByText(/is a place they use/)).toBeVisible();
  // Holiday mode needs no signal: set before the trip.
  await card.getByText('Set holiday mode ahead of a trip').click();
  // Without a last day the button waits, and says why.
  await expect(card.getByRole('button', { name: 'Set holiday mode' })).toBeDisabled();
  await expect(card.getByText('Choose the last day away first.')).toBeVisible();
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  await card.getByLabel('First day away').fill(day(3));
  await card.getByLabel('Last day away').fill(day(9));
  await card.getByRole('button', { name: 'Set holiday mode' }).click();
  await expect(card.getByText(/^Away from /)).toBeVisible();
  // Each line can be removed.
  await card.getByRole('button', { name: /^Remove: Away from / }).click();
  await expect(card.getByText(/^Away from /)).toHaveCount(0);
  await card.getByRole('button', { name: /^Remove: .*is a place they use/ }).click();
  await expect(card.getByText(/is a place they use/)).toHaveCount(0);
  await expect(card.getByText(/^Nothing yet./)).toBeVisible();
});

test('Detections can be tried on the last days before they are saved', async ({ page }) => {
  await page.goto('/signals?view=detections');
  // Each detection is a row: its name, whether it is on, how many it has found. It opens to its fields.
  const card = page
    .locator('section', { has: page.getByText('Many streams at once', { exact: true }) })
    .first();
  await expect(card.getByText(/^On\. \d+ to look at/)).toBeVisible();
  await expect(card.getByLabel('Streams at once')).toBeHidden();
  await card.getByText('Many streams at once', { exact: true }).click();
  await expect(card.getByText(/\d+ to look at, \d+ expected, \d+ confirmed\./)).toBeVisible();
  // What saving does is said once, for the page.
  await expect(page.getByText(/Saving makes Wardarr look again/)).toHaveCount(1);
  const save = card.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  await card.getByLabel('Streams at once').fill('2');
  await expect(card.getByText('Not saved yet', { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  await card.getByRole('button', { name: /^Try on the last 90 days/ }).click();
  await expect(
    card.getByText(/^Over the last 90 days this would (have raised|not have raised)/),
  ).toBeVisible();
  // The tried settings are read against the saved ones over the same days, and against what is open now.
  await expect(
    card.getByText(/The saved settings over the same days: \d+\. Open right now: \d+\./),
  ).toBeVisible();
  // A value out of range stops both buttons and says the range.
  await card.getByLabel('Streams at once').fill('99');
  await expect(save).toBeDisabled();
  await expect(card.getByRole('button', { name: /^Try on the last 90 days/ })).toBeDisabled();
  await card.getByLabel('Streams at once').fill('4');
  await save.click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  // A list that cannot be read is said, not dropped.
  const geo = page
    .locator('section', { has: page.getByText('Countries and networks', { exact: true }) })
    .first();
  await geo.getByText('Countries and networks', { exact: true }).click();
  await geo.getByLabel('Only allowed').fill('DE, nonsense!');
  await expect(geo.getByText(/Wardarr could not read “nonsense!”/)).toBeVisible();
});

test('Signals fits a phone: no sideways scrolling, in the list or in the evidence', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const url of ['/signals', '/signals?view=expected', '/signals?view=detections']) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    await expect(
      page
        .getByRole('main')
        .getByText(/signals? to look at|Marked as expected|Many streams/)
        .first(),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  }
  // Every view is whole on the screen, also with wider letters than this machine has (another system's fonts),
  // and room is left for a fifth: the options wrap instead of running past the edge.
  await page.goto('/signals');
  await expect(page.getByRole('radio', { name: 'Detections' })).toBeAttached();
  for (const spacing of ['0', '0.12em']) {
    await page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    const boxes = await page
      .locator('fieldset label:has(input[type="radio"])')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    for (const right of boxes) expect(right).toBeLessThanOrEqual(360 - 16);
  }
  await page.getByRole('button', { name: /^Odile, Many streams at once\./ }).click();
  await expect(page.getByRole('dialog').getByText('The sessions')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});
