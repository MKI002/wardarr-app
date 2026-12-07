// People > Automations, against the demo build (its recorded answers): rules that read as a sentence, the
// chart of what they did with its keyboard equivalent, a new rule that only watches, the test and the plain yes
// that turning on a rule that can reach a player needs, and the master switch.
import { expect, test, type Page } from '@playwright/test';

test.use({ baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:18585' });

test('Automations is the fourth page of People: rules as sentences, what they did, and a chart to arrow through', async ({
  page,
}) => {
  await page.goto('/people');
  await page.getByRole('link', { name: 'Automations', exact: true }).first().click();
  await expect(page).toHaveURL(/\/automations$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();

  // The first screen is the finding in a sentence.
  await expect(page.getByText(/^Rules acted \d+ times in the last 30 days\.$/)).toBeVisible();
  // Each rule reads as a sentence, with what it does at the end.
  await expect(
    page.getByText(/^When a stream starts and the person has 3 or more streams open, send the player/),
  ).toBeVisible();
  await expect(
    page.getByText(/^When I confirm one of these signals: .*, tell me and end the stream/),
  ).toBeVisible();

  // The chart is one tab stop; the arrow keys move along the days, and each day says what happened.
  const chart = page.getByRole('group', { name: 'Firings per day, last 30 days' });
  const days = chart.getByRole('img');
  await expect(days).toHaveCount(30);
  await expect(chart.locator('[tabindex="0"]')).toHaveCount(1);
  await days.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(days.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(days.last()).toBeFocused();
  await expect(days.last()).toHaveAccessibleName(/: Acted \d+/);

  // The log says why a firing was held back, and what it did.
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByText('Held back: quiet period for this person.')).toBeVisible();
  await expect(page.getByText(/Asked Jellyfin to show the message\./).first()).toBeVisible();
  await expect(page.getByText(/Would tell you, end the stream\./).first()).toBeVisible();
});

test('A new rule only watches, and one that can reach a player is tried and confirmed before it acts', async ({
  page,
}) => {
  await page.goto('/automations');
  await page.getByRole('button', { name: 'Add a rule' }).first().click();
  await page.getByRole('button', { name: /^Over the limit/ }).click();
  const drawer = page.getByRole('dialog');
  // The template is a sentence the admin can read before saving.
  await expect(drawer.getByText(/^When a person has more streams open than allowed/)).toBeVisible();
  await drawer.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Rule added. It only watches until you turn it on.')).toBeVisible();

  const mode = page.getByRole('group', { name: /Over the limit/ });
  await expect(mode.getByRole('radio', { name: 'Watch only' })).toBeChecked();

  // Turning it on opens a test on the last days; nothing is on until it is confirmed.
  await mode.getByText('Act', { exact: true }).click();
  const confirm = page.getByRole('dialog', { name: /^Turn on “Over the limit”\?/ });
  await expect(confirm.getByText('This rule can message players.')).toBeVisible();
  await expect(confirm.getByText('Over the last 30 days')).toBeVisible();
  await confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Rule turned on.')).toBeVisible();
  await expect(mode.getByRole('radio', { name: 'Act' })).toBeChecked();

  // Changing what it says puts it back to watching: what was tried is not what it does now.
  await page.getByRole('button', { name: 'Edit Over the limit' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Message' }).fill('Please close one stream.');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/back to watching only/)).toBeVisible();
  await expect(mode.getByRole('radio', { name: 'Watch only' })).toBeChecked();
});

test('The master switch turns every rule off at once, says so, and asks before it lets them act again', async ({
  page,
}) => {
  await page.goto('/automations');
  const master = page.getByRole('switch', { name: 'Automations', exact: true });
  await expect(master).toBeChecked();
  await master.click();
  await expect(page.getByText('Automations are off. Nothing acts.')).toBeVisible();
  await expect(page.getByText(/No rule is looking at anything/)).toBeVisible();
  // A rule that is in Act acts again as soon as the switch is on: that is asked first.
  await master.click();
  const ask = page.getByRole('dialog', { name: 'Turn automations on?' });
  await expect(ask.getByText(/rules? (is|are) set to Act and will act again: /)).toBeVisible();
  await ask.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText(/No rule is looking at anything/)).toHaveCount(0);
});

test('A form with a mistake goes to it, and one with changes asks before it is closed', async ({ page }) => {
  await page.goto('/automations');
  await page.getByRole('button', { name: 'Add a rule' }).first().click();
  await page.getByRole('button', { name: 'Write your own' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(drawer.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await expect(drawer.getByText('Give the rule a name.')).toBeVisible();

  // The message and ending the stream are one or the other, and the form says so.
  await drawer.getByRole('switch', { name: 'Send the player a message' }).click();
  await expect(drawer.getByRole('switch', { name: 'End the stream' })).toBeDisabled();
  await expect(drawer.getByText(/are one or the other/)).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^Try on the last 30 days/ })).toBeDisabled();
  await expect(drawer.getByText('Write the text first.')).toBeVisible();

  // Escape on a form with changes asks first; keeping on editing leaves it as it was.
  await page.keyboard.press('Escape');
  const ask = page.getByRole('dialog', { name: 'Discard what you typed?' });
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(drawer.getByRole('textbox', { name: 'Name' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page
    .getByRole('dialog', { name: 'Discard what you typed?' })
    .getByRole('button', { name: 'Discard' })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('The log shows a few firings first, the rest on request, and one rule at a time', async ({ page }) => {
  await page.goto('/automations');
  const log = page.locator('section').filter({ has: page.getByText('Latest firings') });
  await expect(log.getByRole('listitem')).toHaveCount(6);
  await log.getByRole('button', { name: 'Show more' }).click();
  expect(await log.getByRole('listitem').count()).toBeGreaterThan(6);
  await log.getByLabel('Show firings of').selectOption({ label: 'Converted at night' });
  await expect(log.getByRole('listitem')).toHaveCount(3);
  await expect(log.getByRole('listitem').first()).toContainText('Converted at night');
});

/** What sticks out of its card or panel: anything visible whose right edge is past its container's, outside a chart or a scroller. */
const outside = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const card of document.querySelectorAll('main section, [role="dialog"]')) {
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

test('Automations fits a phone: the page, the form and its dialogs, also with wider letters', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const whole = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await outside(page)).toEqual([]);
  };
  // Also with wider letters than this machine has (another system's fonts): nothing sticks out of its card.
  for (const spacing of ['0', '0.12em']) {
    await page.goto('/automations');
    await expect(page.getByText(/^Rules acted \d+ times in the last 30 days\.$/)).toBeVisible();
    await page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    await whole();
    await page.getByRole('button', { name: 'Show more' }).click();
    await whole();

    // The form, with a test result and its sticky bar.
    await page.getByRole('button', { name: 'Add a rule' }).first().click();
    await page.getByRole('button', { name: /^Converted at night/ }).click();
    await page.getByRole('dialog').getByRole('switch', { name: 'End the stream' }).click();
    await page.getByRole('textbox', { name: 'What the viewer sees' }).fill('This account looks shared.');
    await page.getByRole('button', { name: /^Try on the last 30 days/ }).click();
    await expect(page.getByText('Over the last 30 days')).toBeVisible();
    await whole();
    // Closing a changed form asks first.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Discard what you typed?' })).toBeVisible();
    await whole();
    await page.getByRole('button', { name: 'Discard' }).click();

    // The turn-on dialog, and the master switch's question.
    const third = page.getByRole('group', { name: /A third stream/ });
    await third.getByText('Watch only', { exact: true }).click();
    await expect(page.getByText('Rule only watches now.')).toBeVisible();
    await third.getByText('Act', { exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: /^Turn on/ }).getByText('Over the last 30 days'),
    ).toBeVisible();
    await whole();
    await page.keyboard.press('Escape');
    const master = page.getByRole('switch', { name: 'Automations', exact: true });
    await master.click();
    await master.click();
    await expect(page.getByRole('dialog', { name: 'Turn automations on?' })).toBeVisible();
    await whole();
  }
});
