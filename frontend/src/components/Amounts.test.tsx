import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Figures } from '../app/ui/Figures';
import { KeyFigure } from '../app/ui/KeyFigure';
import { Amounts } from './Amounts';

const html = (text: string) => renderToStaticMarkup(<Amounts>{text}</Amounts>);

describe('Amounts (issue #1409)', () => {
  it('keeps each amount in a sentence whole and leaves the words to wrap', () => {
    expect(html('Owes UGX 9,000 of UGX 12,500.')).toBe('<span>Owes <span class="amount">UGX 9,000</span> of <span class="amount">UGX 12,500</span>.</span>');
    // Words with no amount get nothing around them, a number between them included.
    expect(renderToStaticMarkup(<Amounts>The last {7} days.</Amounts>)).toBe('The last 7 days.');
    expect(html('KES 1,250.50')).toBe('<span class="amount">KES 1,250.50</span>');
    expect(html('-UGX 500')).toBe('<span class="amount">-UGX 500</span>');
    expect(html('Nothing owed')).toBe('Nothing owed');
  });

  it('marks an amount of ten digits or more, which gives way in size where its row is too narrow for it (issue #1795)', () => {
    expect(html('UGX 999,999,999')).toContain('class="amount"');
    expect(html('UGX 9,999,999,999')).toContain('class="amount amount-long"');
  });

  it('is one piece of a button or an alert, so its words never stand in columns beside its amount (issue #1774)', () => {
    const drawn = renderToStaticMarkup(<button type="button"><Amounts>Take UGX 123,456,789 and send the renewal</Amounts></button>);
    expect(drawn).toBe('<button type="button"><span>Take <span class="amount">UGX 123,456,789</span> and send the renewal</span></button>');
  });

  it('leaves an element in its text as it is', () => {
    expect(renderToStaticMarkup(<Amounts>Now <b>UGX 1</b></Amounts>)).toBe('<span>Now <b>UGX 1</b></span>');
  });
});

describe('figures as label and amount pairs', () => {
  it('draws each label beside its amount, and leaves out a figure there is none of', () => {
    expect(renderToStaticMarkup(<Figures rows={[{ label: 'Sales', value: 'UGX 1' }, false]} />)).toBe('<dl class="rt-figures"><div><dt>Sales</dt><dd><span class="amount">UGX 1</span></dd></div></dl>');
  });

  it('gives a very long main figure the smaller size, so it still stands on one line', () => {
    expect(renderToStaticMarkup(<KeyFigure label="Sales" covers="one record" value="UGX 9,999,999,999" />)).toContain('key-figure-long');
    expect(renderToStaticMarkup(<KeyFigure label="Sales" covers="one record" value="UGX 999,999,999" />)).not.toContain('key-figure-long');
  });
});
