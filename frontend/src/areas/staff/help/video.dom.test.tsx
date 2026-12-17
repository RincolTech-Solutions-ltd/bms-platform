// @vitest-environment jsdom
import { articleById } from '../../../help/corpus';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { ArticleView } from './page';
import { HELP_VIDEOS, HelpVideo, type HelpVideoFacts, videoLength } from './video';

// The how-to video at the top of a help article (issue #1098, ADR-162, FR-HLP-17): a poster to tap, played inline, never by
// itself, nothing loaded before a tap, with its captions track (off by default: the captions are burned in), a title and the
// transcript under it, and with no network the line that it needs the internet and the transcript, never an empty poster box.
// Every person is fabricated.

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const facts: HelpVideoFacts = {
  title: 'How to record a sale',
  seconds: 46.4,
  bytes: 3_000_000,
  width: 824,
  height: 1920,
  version: 'abcd1234',
  transcript: ['This video shows how to record a sale.', 'Tap Sell, at the bottom of the screen.'],
};

function show(node: React.ReactNode, me: Me = mockMe('admin') as Me) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/help'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const player = (container: HTMLElement) => container.querySelector('video') as HTMLVideoElement;

describe('the help article video block (FR-HLP-17)', () => {
  it('shows a poster to tap, plays inline with controls and loads nothing before the tap', () => {
    const { container } = render(<HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />);
    const video = player(container);
    expect(video.getAttribute('poster')).toBe('/help-videos/record-a-sale.jpg?v=abcd1234');
    expect(video.getAttribute('preload')).toBe('none');
    expect(video.hasAttribute('controls')).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.querySelector('source')?.getAttribute('src')).toBe('/help-videos/record-a-sale.mp4?v=abcd1234');
    expect(video.querySelector('source')?.getAttribute('type')).toBe('video/mp4');
  });

  it('never plays by itself, with or without sound', () => {
    const { container } = render(<HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />);
    const video = player(container);
    expect(video.hasAttribute('autoplay')).toBe(false);
    expect(video.autoplay).toBe(false);
    expect(video.hasAttribute('loop')).toBe(false);
  });

  it('carries its English captions track, off until turned on so the burned-in captions never show twice, its title and the transcript under it', () => {
    const { container } = render(<HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />);
    const video = player(container);
    const track = video.querySelector('track');
    expect(track?.getAttribute('kind')).toBe('captions');
    expect(track?.getAttribute('srclang')).toBe('en');
    expect(track?.getAttribute('src')).toBe('/help-videos/record-a-sale.vtt?v=abcd1234');
    // Off by default: the same words are already burned into the video's caption band (ADR-162).
    expect(track?.hasAttribute('default')).toBe(false);
    expect(video.getAttribute('title')).toBe('How to record a sale');
    expect(screen.getByText('Video: How to record a sale, 46 s. Tap to play. It needs the internet.')).toBeTruthy();
    expect(screen.getByText('What the video says')).toBeTruthy();
    const transcript = document.getElementById(video.getAttribute('aria-describedby') ?? '');
    expect(transcript?.textContent).toBe(facts.transcript.join(''));
  });

  it('with no network shows that it needs the internet and the transcript, never an empty poster box, and comes back online (issue #1105)', () => {
    onlineManager.setOnline(false);
    const { container } = render(<HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />);
    expect(player(container)).toBeNull();
    expect(container.querySelector('[poster], img')).toBeNull();
    expect(screen.getByText('Video: How to record a sale, 46 s. It needs the internet: connect to watch it, or read what it says below.')).toBeTruthy();
    expect(screen.getByText('What the video says')).toBeTruthy();
    expect(container.textContent).toContain(facts.transcript[1]);
    act(() => onlineManager.setOnline(true));
    expect(player(container)).toBeTruthy();
  });

  it('draws nothing for an article with no video', () => {
    const { container } = render(<HelpVideo articleId="sign-in" videos={{ 'record-a-sale': facts }} />);
    expect(container.innerHTML).toBe('');
  });

  it('says how long a video lasts in plain words', () => {
    expect(videoLength(46.4)).toBe('46 s');
    expect(videoLength(60)).toBe('1 min');
    expect(videoLength(62.3)).toBe('1 min 2 s');
  });

  it('stands at the top of each article that has a video, right under the title and before the steps', () => {
    expect(Object.keys(HELP_VIDEOS).length).toBeGreaterThanOrEqual(3);
    for (const id of Object.keys(HELP_VIDEOS)) {
      expect(HELP_VIDEOS[id], id).toBeDefined();
      // A person who may read the article: an administrator given the article's own permissions and the capability it needs
      // (each article names them in its front matter), so a new article never needs a hand-kept list here.
      const admin = mockMe('admin') as Me;
      const article = articleById(id);
      expect(article, id).toBeDefined();
      const extra = [...(article?.needs ?? []), ...(article?.needsAny.slice(0, 1) ?? [])];
      const module = article?.module ?? 'retail';
      const caps = { ...(admin.module_capabilities ?? {}) } as Record<string, string[]>;
      if (article?.capability) caps[module] = [...(caps[module] ?? []), article.capability];
      const modules = Array.from(new Set([...(admin.modules ?? []), module]));
      const { container } = show(<ArticleView articleId={id} />, {
        ...admin,
        modules,
        module_capabilities: caps,
        permissions: [...(admin.permissions ?? []), ...extra],
      } as Me);
      const video = player(container);
      expect(video, id).toBeTruthy();
      const heading = container.querySelector('h1');
      const steps = container.querySelector('.help-steps');
      expect(heading && heading.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING, id).toBeTruthy();
      expect(steps && video.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING, id).toBeTruthy();
      cleanup();
    }
  });

  it('shows no video on an article that has none', () => {
    expect(HELP_VIDEOS['sign-in']).toBeUndefined();
    const { container } = show(<ArticleView articleId="sign-in" />);
    expect(player(container)).toBeNull();
  });
});
