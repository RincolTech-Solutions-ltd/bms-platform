import type { ReactElement } from 'react';
import { renderToStaticMarkup as staticMarkup, renderToString as string } from 'react-dom/server';

// The markup of a screen for a test that reads its words (issue #1409): the wrapper that keeps an amount on one line is taken off, so
// "<strong>UGX 9,000</strong>" is still found as it reads. Amounts.test.tsx reads the wrapper itself.

const plain = (html: string): string => html.replace(/<span class="amount">([^<]*)<\/span>/g, '$1');

export const renderToString = (element: ReactElement): string => plain(string(element));
export const renderToStaticMarkup = (element: ReactElement): string => plain(staticMarkup(element));
