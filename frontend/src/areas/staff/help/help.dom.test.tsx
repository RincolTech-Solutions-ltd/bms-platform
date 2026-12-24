// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { SEARCH_DELAY_MS } from '../../../app/ui/useLiveSearch';
import { articlesFor, exampleQuestion, searchArticles } from '../../../help/corpus';
import { StaffContext } from '../context';
import { FeedbackForm } from '../feedback/page';
import { HelpItems } from './how-do-i';
import { ArticleView, HowDoIPage } from './page';

// How do I...? (issue #598, ADR-095): the page groups the articles by job and shows only what the person may do, the search box
// narrows them as the person types, Ask us carries the search to Feedback, which starts as a question with it typed, a screen's
// own link opens its article, an article shows its steps with their captioned pictures, and all of it works with no network.
// Every person is fabricated.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // The page keeps its words in the history step, which jsdom keeps from one test to the next.
  window.history.replaceState({}, '', '/');
});

const shopAdmin = mockMe('admin') as Me;
const owner = { ...shopAdmin, permissions: [...(shopAdmin.permissions ?? []), 'core.users.read', 'core.users.manage', 'core.branches.read', 'core.branches.manage'] } as Me;
const seller = mockMe('sales') as Me;

function show(me: Me, node: ReactNode, at = '/staff/help') {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [at] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const titles = () => screen.queryAllByRole('link').map((l) => l.textContent ?? '');

function type(text: string) {
  fireEvent.change(screen.getByLabelText('What do you want to do?'), { target: { value: text } });
  act(() => {
    vi.advanceTimersByTime(SEARCH_DELAY_MS + 10);
  });
}

describe('the example under the empty box (issue #1412)', () => {
  it('is a question the person\'s own articles answer, and inviting only for someone who may invite', () => {
    const mine = (permissions: string[]) => articlesFor({ ...(mockMe('cashier') as Me), permissions } as Me);
    expect(exampleQuestion(mine(['core.users.manage']))).toBe('For example: how do I invite a cashier?');
    expect(exampleQuestion(mine(['retail.sale.create']))).toBe('For example: how do I record a sale?');
    for (const held of [['core.users.manage'], ['retail.sale.create'], ['lending.loans.read'], []]) {
      const example = exampleQuestion(mine(held))?.replace('For example: ', '');
      if (example) expect(searchArticles(mine(held), example).length, example).toBeGreaterThan(0);
    }
  });
});

describe('How do I...?', () => {
  it('puts the common questions first, then groups the rest by job, in the order of the jobs', () => {
    show(owner, <HowDoIPage />);
    expect(headings()).toEqual(['Common questions', 'Getting started', 'Sell', 'Buy stock', 'Move stock', 'Count stock', 'Items and categories', 'Branches and stores', 'Users and invitations', 'Money']);
    expect(titles()).toContain('How do I add a shop or a store?');
    const common = within(screen.getByRole('list', { name: 'Common questions' })).getAllByRole('link').map((l) => l.textContent);
    expect(common).toEqual(['How do I record a sale?', 'How do I add an item quickly?', 'How do I record stock I bought?', 'How do I count stock?', 'How do I close the day?']);
    // Each question is on the page once.
    expect(new Set(titles()).size).toBe(titles().length);
  });

  it('shows a seller only the answers for what a seller does', () => {
    show(seller, <HowDoIPage />);
    expect(headings()).not.toContain('Buy stock');
    expect(titles()).toContain('How do I record a sale?');
    expect(titles()).not.toContain('How do I add a shop or a store?');
    expect(titles()).not.toContain('How do I invite someone to use BMS?');
  });

  it('narrows the answers as the person types, best first, and says when none answers', () => {
    vi.useFakeTimers();
    show(owner, <HowDoIPage />);
    type('move stock from the store');
    const answers = within(screen.getByRole('list', { name: 'Answers' })).getAllByRole('link');
    expect(answers[0]?.textContent).toBe('How do I move stock from a store to a shop?');
    type('xylophone');
    expect(screen.getByText('No article answers that yet.')).toBeTruthy();
  });

  it('carries what was typed to Feedback with Ask us', () => {
    vi.useFakeTimers();
    show(owner, <HowDoIPage />);
    expect(screen.getByRole('link', { name: 'Ask us' }).getAttribute('href')).toBe('/staff/feedback');
    type('print a receipt twice');
    expect(screen.getByRole('link', { name: 'Ask us' }).getAttribute('href')).toBe('/staff/feedback?ask=print+a+receipt+twice');
  });

  it('starts Feedback as a question with the search typed in', () => {
    show(owner, <FeedbackForm send={vi.fn()} from={() => '/staff/help'} ask="print a receipt twice" />);
    expect((screen.getByLabelText(/A question/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Your message') as HTMLTextAreaElement).value).toBe('print a receipt twice');
  });
});

describe('an answer', () => {
  it('shows each step with its picture, whose text is the caption drawn on it', () => {
    show(owner, <ArticleView articleId="move-stock-store-to-shop" />, '/staff/help/move-stock-store-to-shop');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('How do I move stock from a store to a shop?');
    const steps = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    const picture = within(steps[0] as HTMLElement).getByRole('img');
    expect(picture.getAttribute('alt')).toBe('Choose the store with Switch branch');
    expect(picture.getAttribute('src')).toBe('/help/move-stock-store-to-shop-1.webp');
    expect(screen.getByRole('note').textContent).toMatch(/Send stock/);
  });

  it('says so to someone the answer is not for, and for an answer that does not exist', () => {
    show(seller, <ArticleView articleId="add-a-branch" />, '/staff/help/add-a-branch');
    expect(screen.getByText(/This article is for another role/)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    cleanup();
    show(seller, <ArticleView articleId="no-such-thing" />, '/staff/help/no-such-thing');
    expect(screen.getByText('This article could not be found.')).toBeTruthy();
  });
});

describe('the link of a screen to its article', () => {
  it('opens the article of the screen', () => {
    show(owner, <HelpItems pathname="/staff/retail/transfer" me={owner} />, '/staff/retail/transfer');
    expect(screen.getByRole('link', { name: /^How this page works: How do I/ }).getAttribute('href')).toBe('/staff/help/move-stock-store-to-shop');
    cleanup();
    show(owner, <HelpItems pathname="/staff/setup/branches" me={owner} />, '/staff/setup/branches');
    expect(screen.getByRole('link', { name: /^How this page works: How do I/ }).getAttribute('href')).toBe('/staff/help/add-a-branch');
  });

  it('opens the install article from Notifications and app, for a seller too (issue #609)', () => {
    show(seller, <HelpItems pathname="/staff/notifications" me={seller} />, '/staff/notifications');
    expect(screen.getByRole('link', { name: /^How this page works: How do I/ }).getAttribute('href')).toBe('/staff/help/install-bms');
  });

  it('is not drawn on a screen with no article, on the help itself, or for someone the article is not for', () => {
    const { container } = show(owner, <HelpItems pathname="/staff/reports" me={owner} />, '/staff/reports');
    expect(container.textContent).not.toContain('How this page works');
    cleanup();
    expect(show(owner, <HelpItems pathname="/staff/help/switch-branch" me={owner} />).container.textContent).not.toContain('How this page works');
    cleanup();
    expect(show(seller, <HelpItems pathname="/staff/retail/transfer" me={seller} />).container.textContent).not.toContain('How this page works');
  });
});

describe('offline', () => {
  it('shows the answers and their pictures with no network: nothing is fetched', () => {
    const fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    show(owner, <HowDoIPage />);
    expect(titles()).toContain('How do I count stock?');
    cleanup();
    show(owner, <ArticleView articleId="count-stock" />, '/staff/help/count-stock');
    expect(screen.getAllByRole('img').length).toBe(4);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('has the service worker keep the pictures, and the articles ship inside the app', () => {
    // Tests run from the frontend folder (jsdom gives no file address for this module).
    const config = readFileSync(join(process.cwd(), 'vite.config.ts'), 'utf8');
    // Since issue #1053 (ADR-150) the pictures are listed in offline-files.json and saved at run time by offline-sw.js, so
    // one picture lost on a weak link never fails the worker's install; scripts/check-help-precache.mjs checks the build.
    expect(config).toMatch(/readdirSync\(HELP_PICTURES\)/);
    expect(config).toMatch(/importScripts: \[[^\]]*'offline-sw\.js'/);
    expect(readFileSync(join(process.cwd(), 'public/offline-sw.js'), 'utf8')).toMatch(/startsWith\('\/help\/'\)/);
    expect(config).toMatch(/virtual:help-corpus/);
  });
});
