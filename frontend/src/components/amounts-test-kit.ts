import type { ReactElement } from 'react';
import { renderToStaticMarkup as staticMarkup, renderToString as string } from 'react-dom/server';

// The markup of a screen for a test that reads its words (issue #1409): the wrapper that keeps an amount on one line is taken off, so
// "<strong>UGX 9,000</strong>" is still found as it reads. Amounts.test.tsx reads the wrapper itself.

export const plain = (html: string): string => html
  // A sentence with an amount is one span of its own (issue #1774); a span with only the amount in it is the page's.
  .replace(/<span>((?:[^<]|<!-- -->|<span class="amount">[^<]*<\/span>)*)<\/span>/g, (all, text: string) => (/^<span class="amount">[^<]*<\/span>$|^[^<]*$/.test(text) ? all : text))
  .replace(/<span class="amount">([^<]*)<\/span>/g, '$1');

export const renderToString = (element: ReactElement): string => plain(string(element));
export const renderToStaticMarkup = (element: ReactElement): string => plain(staticMarkup(element));

/** For getByText on a sentence that holds an amount: the words as they read, over the pieces they are drawn in. */
export const says = (words: string | RegExp) => {
  const read = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const hit = (el: Element) => (typeof words === 'string' ? read(el) === words : words.test(read(el)));
  return (_: string, el: Element | null): boolean => el !== null && hit(el) && ![...el.children].some(hit);
};
