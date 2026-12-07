// Transcoding > Libraries, against the demo build (its recorded answers): what Tdarr's library statistics say as
// findings, one library at a time with the keyboard, what Tdarr did not report said as such, and a phone.
import { expect, test, type Page } from '@playwright/test';

test.use({ baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:18585', locale: 'en-US' });

const libraries = (page: Page) =>
  page.locator('section', { has: page.getByRole('heading', { name: 'Libraries' }) });

test('Libraries state what is in each library, and the keyboard picks the library', async ({ page }) => {
  await page.goto('/tdarr');
  const card = libraries(page);
  await expect(card.getByRole('heading', { name: 'Libraries' })).toBeVisible();
  // The first library: the finding, what waits and failed, and an estimate that says it is one.
  await expect(card.getByText('Most of Films is H.264 (54%); 38% is already HEVC or AV1.')).toBeVisible();
  await expect(
    card.getByText(
      '5 files are waiting to be transcoded. 2 more are on hold or pending. 1 transcode failed. 1 file failed its health check.',
    ),
  ).toBeVisible();
  await expect(
    card.getByText(
      /Past conversions here saved about .* each; the 5 waiting files could save around .* at that rate\. Files Tdarr finds need no conversion save nothing\./,
    ),
  ).toBeVisible();
  // The bar has a name and its numbers are in the text under it.
  await expect(card.getByRole('img', { name: /^Video codecs of Films: H\.264 33, HEVC 23/ })).toBeVisible();

  // Arrow keys move between the libraries, like every row of tabs.
  await card.getByRole('tab', { name: 'Films', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(card.getByRole('tab', { name: 'Films 4K' })).toHaveAttribute('aria-selected', 'true');
  await expect(card.getByText('Most of Films 4K is already HEVC (83% of its files).')).toBeVisible();
  // Nothing waits there, so no sentence about waiting and no estimate is made up.
  await expect(card.getByText(/waiting to be transcoded/)).toHaveCount(0);
  await expect(card.getByText(/Past conversions here saved/)).toHaveCount(0);

  // Details: statuses and mixes. A single part is a line, not a full bar; a statistic Tdarr did not send is said so.
  await card.getByText('Show details', { exact: true }).click();
  await expect(card.getByText('Containers: all MKV (6).')).toBeVisible();
  await expect(card.getByText('Resolutions: all 4K (6).')).toBeVisible();
  await expect(card.getByText('Health checks: all Succeeded (6).')).toBeVisible();
  await expect(card.getByText('Audio codecs: not reported by Tdarr.')).toBeVisible();

  // The details stay open when another library is picked, so two can be compared.
  await card.getByRole('tab', { name: 'Series' }).click();
  await expect(card.getByRole('img', { name: /^Containers of Series: MKV 1,300/ })).toBeVisible();
  // Cancelled is its own part and is not counted as a failure in the sentence above.
  await expect(card.getByRole('img', { name: /^Transcodes of Series: .*Cancelled 1$/ })).toBeVisible();
  await card.getByText('Show details', { exact: true }).click();
  await expect(card.getByRole('img', { name: /^Containers of Series/ })).toBeHidden();
  await expect(card.getByText('Most of Series is H.264 (72%); 25% is already HEVC or AV1.')).toBeVisible();
  await expect(
    card.getByText(
      '83 files are waiting to be transcoded. 6 more are on hold or pending. 6 transcodes failed. 2 files failed their health check.',
    ),
  ).toBeVisible();
});

/**
 * Elements of any card of the page that stick out of its right edge. The whole page, not only the Libraries
 * card: CI's earlier failure ("LI Failed") was the legend of the "Jobs per day" card, a row that did not wrap (the rows of the failed files start with the file name). Only 2em shows it on a machine with narrower fonts; found by
 * this check. It is polled, because the rows of the failed files slide in with an animation of their own.
 */
const outsideCards = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const card of document.querySelectorAll('main section')) {
      const edge = card.getBoundingClientRect().right + 1;
      for (const el of card.querySelectorAll('*')) {
        const hidden = el.closest('svg, .sr-only, [class*="overflow-x"]');
        if (hidden && card.contains(hidden) && hidden !== card) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > edge)
          out.push(`${el.tagName} ${(el.textContent ?? '').slice(0, 30)} +${Math.round(r.right - edge)}px`);
      }
    }
    return out;
  });

test('Libraries fit a phone, also with wider letters than this machine has', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const spacing of ['0', '0.12em', '0.4em', '0.8em', '1.2em', '2em']) {
    await page.goto('/tdarr');
    await expect(libraries(page).getByRole('heading', { name: 'Libraries' })).toBeVisible();
    await page.addStyleTag({ content: `body { letter-spacing: ${spacing} !important; }` });
    for (const name of ['Films', 'Films 4K', 'Series']) {
      await libraries(page).getByRole('tab', { name, exact: true }).click();
      // Open the details every time, so the longest sentences and legends are measured too.
      // Opened once, the details stay open for the next library.
      if (!(await libraries(page).locator('details[open]').count()))
        await libraries(page).getByText('Show details', { exact: true }).click();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      await expect.poll(() => outsideCards(page)).toEqual([]);
    }
  }
});
