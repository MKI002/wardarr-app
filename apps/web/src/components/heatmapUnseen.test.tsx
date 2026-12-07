import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Heatmap } from './charts';

const map = (values: Array<Array<number | null>>, unseenLegend?: string) =>
  renderToStaticMarkup(
    <Heatmap
      rows={['Mon']}
      columns={3}
      values={values}
      label="Week"
      cellLabel={(_r, _c, v) => `${v} streams`}
      unseen={() => 'never recorded'}
      unseenLegend={unseenLegend}
      columnTicks={[[0, '0']]}
      less="Fewer"
      more="More"
    />,
  );

describe('a heat map cell that was never observed', () => {
  it('is an outline with no fill, said as never recorded, and unlike a quiet hour', () => {
    const html = map([[null, 0, 2]], 'Never recorded');
    // The cell, and its swatch in the legend.
    expect(html.match(/border-dashed/g)?.length).toBe(2);
    expect(html).toContain('aria-label="never recorded"');
    expect(html).toContain('aria-label="0 streams"');
    expect(html).toContain('Never recorded');
    // The quiet hour keeps its fill; the unseen one has none.
    expect(html.match(/bg-surface-2/g)?.length).toBe(1);
  });

  it('adds no legend when every cell was observed', () => {
    const html = map([[0, 1, 2]], 'Never recorded');
    expect(html).not.toContain('border-dashed');
    expect(html).not.toContain('Never recorded');
  });
});
