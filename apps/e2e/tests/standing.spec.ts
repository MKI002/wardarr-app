// People › Standing, against the demo build (its recorded answers): the number beside a person, what moved it,
// the chart and its keyboard, adjusting by hand and taking it back, what confirming a signal would cost, and the weights.
import { expect, test, type Page } from '@playwright/test';

test.use({ baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:18585' });

test('People shows a standing only for who has something counting, and the person page says what moved it', async ({
  page,
}) => {
  await page.goto('/people');
  await expect(page.getByText(/\d+ people have a standing below clean\./)).toBeVisible();
  // Clean people carry nothing: no badge, no colour. The badge says it is standing, and a merged person's
  // number says it is the lowest of their histories.
  await expect(page.getByText(/^Standing 75, Fair$/)).toBeVisible();
  await expect(page.getByText(/^Standing 100/)).toHaveCount(0);
  await expect(page.getByText(/^Standing 80, Good$/).first()).toHaveAttribute(
    'title',
    'The lowest of 2 merged histories.',
  );

  await page.getByRole('button', { name: /^Mira: / }).click();
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Standing', level: 2 }) });
  await expect(section.getByText(/^Mira's standing is 75: /)).toBeVisible();
  await expect(section.getByText('Fair standing, out of 100')).toBeVisible();

  // The chart: a finding as its caption, then one tab stop; Home and End move between the marks, and the
  // readout says what the focused one was.
  const chart = section.getByRole('group', { name: /^Standing of Mira over time/ });
  await expect(section.getByText(/^Standing fell from 100 to 75 on /)).toBeVisible();
  await expect(chart).toHaveAttribute('tabindex', '0');
  await chart.focus();
  // The demo moves its recorded dates up to today, so the day itself is not fixed.
  await page.keyboard.press('End');
  await expect(
    section.getByText(/^[A-Z][a-z]{2} \d{1,2}: Adjusted by hand\. Standing 100 to 75\.$/),
  ).toBeVisible();
  await page.keyboard.press('Home');
  await expect(
    section.getByText(/^[A-Z][a-z]{2} \d{1,2}: Adjusted by hand\. Standing 100 to 92\.$/),
  ).toBeVisible();

  // The history: each movement with who decided and what is left of it, newest first.
  await expect(section.getByText('Adjusted by hand').first()).toBeVisible();
  await expect(section.getByText(/^Note: The password was posted in a public thread/)).toBeVisible();
  await expect(
    section.getByText(/^Taken back by Demo Admin, .*: the adjustment was withdrawn\.$/),
  ).toBeVisible();
  // The reason typed when it was taken back is kept and shown.
  await expect(section.getByText('Reason: The flatmate has an account of their own now.')).toBeVisible();
  await expect(section.getByRole('link', { name: 'Edit the weights' }).first()).toBeVisible();
});

test('An adjustment by hand moves standing, says what it will do first, and can be taken back', async ({
  page,
}) => {
  await page.goto('/people');
  await page.getByRole('button', { name: /^Sam: 27 plays/ }).click();
  await expect(page.getByText(/^Nothing recorded counts against Sam\./)).toBeVisible();
  await page.getByRole('button', { name: 'Adjust standing' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/^Standing goes from 100 to 90\.$/)).toBeVisible();
  // Points out of range say nothing about what would happen.
  await dialog.getByLabel('Points').fill('60');
  await expect(dialog.getByText(/^Standing /)).toHaveCount(0);
  await dialog.getByLabel('Points').fill('10');
  // A note is required.
  const save = dialog.getByRole('button', { name: 'Adjust standing' });
  await expect(save).toBeDisabled();
  await dialog.getByLabel('What happened, and why').fill('Lent the login to a neighbour.');
  await save.click();
  await expect(page.getByText('Standing adjusted.')).toBeVisible();
  await expect(page.getByText(/^Sam's standing is 90: /)).toBeVisible();

  // Taking it back asks first, keeps the line, and puts standing back.
  await page.getByRole('button', { name: 'Take back' }).first().click();
  await page.getByRole('dialog').getByLabel('Why (optional)').fill('It was a mistake.');
  await page.getByRole('dialog').getByRole('button', { name: 'Take back' }).click();
  await expect(page.getByText('Taken back.').first()).toBeVisible();
  await expect(page.getByText(/^Everything recorded about Sam has worn off\./)).toBeVisible();
  await expect(page.getByText('Lent the login to a neighbour.')).toBeVisible();
  await expect(page.getByText('Reason: It was a mistake.')).toBeVisible();
});

test('Confirming a signal says what it costs, then the cost shows in standing; the weights are editable', async ({
  page,
}) => {
  await page.goto('/signals');
  await page.getByRole('button', { name: /^Odile, Impossible travel\./ }).click();
  const drawer = page.getByRole('dialog');
  await expect(
    drawer.getByText(/^Confirming this takes 20 points off Odile's standing, from 100 to 80\./),
  ).toBeVisible();
  await drawer.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText(/^Confirmed: it counts 20 points against Odile's standing/)).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/signals?view=detections');
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Standing', level: 2 }) });
  const save = card.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  await card.getByLabel('Impossible travel', { exact: false }).first().fill('30');
  await expect(
    card.getByText(/^For example, a confirmed Impossible travel signal takes 30 off at once/),
  ).toBeVisible();
  await expect(card.getByText('Not saved yet')).toBeVisible();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('Saved.')).toBeVisible();
  // Extreme values are asked about first; the defaults can be put back in one step.
  await card.getByLabel('Impossible travel', { exact: false }).first().fill('45');
  await save.click();
  await expect(page.getByRole('dialog').getByText(/^Some values are extreme/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await card.getByRole('button', { name: 'Back to defaults' }).click();
  await expect(card.getByLabel('Impossible travel', { exact: false }).first()).toHaveValue('20');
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

test('Standing fits a phone: no sideways scrolling in the list or on a person', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const whole = async () => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await outsideCards(page)).toEqual([]);
  };
  // Also with wider letters than this machine has (another system's fonts): nothing sticks out of its card.
  for (const spacing of ['0', '0.12em']) {
    for (const url of ['/people', '/signals?view=detections']) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
      await page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
      await whole();
    }
    await page.goto('/people');
    await page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    await page.getByRole('button', { name: /^Mira: / }).click();
    await expect(page.getByText(/^Mira's standing is 75: /)).toBeVisible();
    await whole();
    // The adjustment's dialog too.
    await page.getByRole('button', { name: 'Adjust standing' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
  }
});
