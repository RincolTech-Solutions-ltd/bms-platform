// @vitest-environment jsdom
import { articleById } from '../../../help/corpus';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { ArticleView } from './page';
import { HELP_VIDEOS, HelpVideo, type HelpVideoFacts, PHONE_SCREEN, videoLength } from './video';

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

// Issue #1784: on a phone the tap on Play shows the video full screen, because in the page its words are too small to read. jsdom has no
// media, full screen or iPhone player, so each is a stand-in here; layout/help-video-full.layout.test.ts taps it in a real browser.
describe('play on a phone (issue #1784)', () => {
  const proto = HTMLVideoElement.prototype as unknown as Record<string, unknown>;
  let shown: Element | null;
  let play: ReturnType<typeof vi.fn>;
  let pause: ReturnType<typeof vi.fn>;
  let scrollTo: ReturnType<typeof vi.fn>;
  const define = (on: object, name: string, value: PropertyDescriptor) => Object.defineProperty(on, name, { configurable: true, ...value });

  beforeEach(() => {
    shown = null;
    play = vi.fn(() => Promise.resolve());
    pause = vi.fn();
    scrollTo = vi.fn();
    define(proto, 'play', { value: play, writable: true });
    define(proto, 'pause', { value: pause, writable: true });
    define(document, 'fullscreenElement', { get: () => shown });
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('scrollY', 640);
    device(true);
  });

  afterEach(() => {
    cleanup();
    for (const name of ['play', 'pause', 'requestFullscreen', 'webkitEnterFullscreen', 'webkitExitFullscreen', 'webkitDisplayingFullscreen']) delete proto[name];
    for (const name of ['fullscreenElement', 'fullscreenEnabled', 'exitFullscreen']) delete (document as unknown as Record<string, unknown>)[name];
    vi.unstubAllGlobals();
  });

  /** A phone or not, by the player's own media query. */
  const device = (phone: boolean) =>
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === PHONE_SCREEN, addEventListener: () => undefined, removeEventListener: () => undefined }));

  /** Android's browser: a page may ask for full screen, and is told when it begins and ends. */
  const android = (answer: (el: Element) => Promise<void> = async (el) => {
    shown = el;
    el.dispatchEvent(new Event('fullscreenchange'));
  }) => {
    const request = vi.fn(function (this: Element) {
      return answer(this);
    });
    define(proto, 'requestFullscreen', { value: request, writable: true });
    define(document, 'fullscreenEnabled', { value: true });
    define(document, 'exitFullscreen', {
      value: vi.fn(async () => {
        const el = shown;
        shown = null;
        el?.dispatchEvent(new Event('fullscreenchange'));
      }),
    });
    return request;
  };

  /** The iPhone: no full screen for a page, a player of its own that takes the screen when a video without playsinline plays. */
  const iphone = () => {
    const enter = vi.fn();
    define(proto, 'webkitEnterFullscreen', { value: enter, writable: true });
    define(proto, 'webkitExitFullscreen', {
      value: vi.fn(function (this: Element) {
        this.dispatchEvent(new Event('webkitendfullscreen'));
      }),
      writable: true,
    });
    define(proto, 'webkitDisplayingFullscreen', { value: true, writable: true });
    return enter;
  };

  const open = () => {
    const { container } = render(<HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />);
    return player(container);
  };
  const button = () => screen.queryByRole('button', { name: 'Play the video: How to record a sale' });
  const tap = async () => {
    await act(async () => {
      fireEvent.click(button() as HTMLElement);
    });
  };

  it('has one play button, with a name, and no controls of the browser before the tap', () => {
    android();
    const video = open();
    expect(button()).toBeTruthy();
    expect(document.getElementById(button()?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(facts.transcript.join(''));
    expect(video.controls).toBe(false);
    expect(play).not.toHaveBeenCalled();
  });

  it('Android: plays once and full screen in the same tap, and comes back paused to the same place', async () => {
    const request = android();
    const video = open();
    fireEvent.click(button() as HTMLElement);
    // Both inside the tap, before anything is awaited: a phone refuses them later.
    expect(play).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => undefined);
    expect(document.fullscreenElement).toBe(video);
    expect(video.controls).toBe(true);
    expect(video.playsInline || video.hasAttribute('playsinline')).toBe(true);
    expect(button()).toBeNull();
    await act(async () => {
      await document.exitFullscreen();
    });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    expect(document.activeElement).toBe(button());
    // Again from the same button: one more play, not two.
    await tap();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('Android: the end of the video leaves full screen', async () => {
    android();
    const video = open();
    await tap();
    await act(async () => {
      video.dispatchEvent(new Event('ended'));
    });
    expect(document.fullscreenElement).toBeNull();
    expect(button()).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('refused or missing: goes on playing in the page with its controls, started once', async () => {
    for (const refuse of [true, false]) {
      if (refuse) android(() => Promise.reject(new TypeError('refused')));
      else delete proto.requestFullscreen;
      play.mockClear();
      const video = open();
      await tap();
      expect(play).toHaveBeenCalledTimes(1);
      expect(pause).not.toHaveBeenCalled();
      expect(video.controls).toBe(true);
      expect(video.hasAttribute('playsinline')).toBe(true);
      expect(button()).toBeNull();
      // Its end is the end in the page: nothing jumps.
      await act(async () => {
        video.dispatchEvent(new Event('ended'));
      });
      expect(scrollTo).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("iPhone: the phone's own player, by playing without playsinline, started once, and back to the same place", async () => {
    const enter = iphone();
    const video = open();
    expect(video.hasAttribute('playsinline')).toBe(false);
    await tap();
    expect(play).toHaveBeenCalledTimes(1);
    // It opens by itself: asking for it as well would be a second start.
    expect(enter).not.toHaveBeenCalled();
    expect(video.hasAttribute('playsinline')).toBe(false);
    await act(async () => {
      video.dispatchEvent(new Event('ended'));
    });
    expect(button()).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
  });

  // As a browser does it: the play stays waiting, and the failure is told on the <source>. layout/help-video-full.layout.test.ts has a real 404.
  const MESSAGE = 'The video did not load. Check your internet and tap Play again, or read what it says below.';
  const breakFile = (video: HTMLVideoElement) =>
    act(async () => {
      video.querySelector('source')?.dispatchEvent(new Event('error'));
    });

  it('a file that does not load leaves full screen, says so once, and is made ready for the next tap', async () => {
    android();
    const load = vi.fn();
    define(proto, 'load', { value: load, writable: true });
    play.mockImplementation(() => new Promise(() => undefined));
    const video = open();
    await tap();
    expect(document.fullscreenElement).toBe(video);
    await breakFile(video);
    expect(document.fullscreenElement).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(MESSAGE);
    expect(document.activeElement).toBe(button());
    // Not yet: a load() now would ask for the same broken file again at once.
    expect(load).not.toHaveBeenCalled();
    await tap();
    expect(load).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    delete proto.load;
  });

  it('a file that fails before full screen has begun does not leave the person in it', async () => {
    let begin: () => void = () => undefined;
    android((el) => new Promise((done) => {
      begin = () => {
        shown = el;
        el.dispatchEvent(new Event('fullscreenchange'));
        done();
      };
    }));
    define(proto, 'load', { value: vi.fn(), writable: true });
    play.mockImplementation(() => new Promise(() => undefined));
    const video = open();
    await tap();
    await breakFile(video);
    await act(async () => begin());
    expect(document.fullscreenElement).toBeNull();
    expect(button()).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(MESSAGE);
    delete proto.load;
  });

  it('shows no button of ours over a video that is playing, however it was started', async () => {
    android();
    const video = open();
    await act(async () => {
      video.dispatchEvent(new Event('play'));
    });
    expect(video.controls).toBe(true);
    expect(button()).toBeNull();
  });

  it('a video that has the whole screen stays when the network drops, and the page says so after it', async () => {
    android();
    const video = open();
    await tap();
    act(() => onlineManager.setOnline(false));
    expect(video.isConnected).toBe(true);
    await act(async () => {
      await document.exitFullscreen();
    });
    expect(video.isConnected).toBe(false);
    expect(screen.getByText(/It needs the internet: connect to watch it/)).toBeTruthy();
  });

  it("iPhone: a video put in its small window goes on, with the controls of the browser", async () => {
    iphone();
    const video = open();
    await tap();
    define(proto, 'webkitPresentationMode', { value: 'picture-in-picture', writable: true });
    await act(async () => {
      video.dispatchEvent(new Event('webkitendfullscreen'));
    });
    expect(pause).not.toHaveBeenCalled();
    expect(video.controls).toBe(true);
    expect(button()).toBeNull();
    delete proto.webkitPresentationMode;
  });

  it('a laptop and a large tablet are unchanged: the controls of the browser, in the page, no button of ours', () => {
    device(false);
    for (const on of [android, iphone]) {
      on();
      const video = open();
      expect(video.controls).toBe(true);
      expect(video.hasAttribute('playsinline')).toBe(true);
      expect(button()).toBeNull();
      cleanup();
    }
  });
});
