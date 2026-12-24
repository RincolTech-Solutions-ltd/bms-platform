// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { holdPlace } from './useHashSection';

// The hold on a section a link landed on (review of #1491): it follows the cards that load above it, and lets go of a person who moves
// without a wheel, a touch or a key, as a screen reader does. jsdom lays nothing out, so the page is a few numbers here.

const page = { y: 0, above: 1000, height: 3000 };
let grow: () => void;
let section: HTMLElement;
let release: () => void;
const holds = vi.fn();

beforeEach(() => {
  Object.assign(page, { y: 1000, above: 1000, height: 3000 });
  holds.mockClear();
  vi.stubGlobal('ResizeObserver', class {
    on = true;
    constructor(told: () => void) {
      grow = () => { if (this.on) told(); };
    }
    observe() {}
    disconnect() { this.on = false; }
  });
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => page.y);
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => page.height);
  document.body.innerHTML = '<button id="other">Other</button><section id="plan"><button id="inside">Inside</button></section>';
  section = document.getElementById('plan') as HTMLElement;
  section.getBoundingClientRect = () => ({ top: page.above - page.y }) as DOMRect;
  section.scrollIntoView = () => {
    holds();
    page.y = page.above;
  };
  release = holdPlace(section);
});

afterEach(() => {
  release();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What stands above the section becomes this tall, and the observer is told. */
function above(height: number) {
  page.height += height - page.above;
  page.above = height;
  grow();
}
const scrolled = () => window.dispatchEvent(new Event('scroll'));

it('follows the section while what is above it grows, its own scrolls and focus inside the section among them', () => {
  above(1300);
  scrolled();
  document.getElementById('inside')?.focus();
  above(1500);
  // The event of a scroll of its own comes when the page has grown again already.
  page.above = 1600;
  scrolled();
  grow();
  expect(holds).toHaveBeenCalledTimes(3);
  expect(page.y).toBe(1600);
});

it('lets go when the focus goes to another control', () => {
  document.getElementById('other')?.focus();
  above(1300);
  expect(holds).not.toHaveBeenCalled();
  expect(page.y).toBe(1000);
});

it('lets go on a scroll it did not make, with no wheel, touch or key', () => {
  page.y = 0;
  scrolled();
  above(1300);
  expect(holds).not.toHaveBeenCalled();
  expect(page.y).toBe(0);
});

it('keeps holding when the browser itself kept the section in place, or the page got shorter', () => {
  page.above = 1200;
  page.y = 1200;
  scrolled();
  above(1300);
  expect(holds).toHaveBeenCalledTimes(1);
  page.height = 1500;
  page.y = 1500 - window.innerHeight;
  scrolled();
  above(1400);
  expect(holds).toHaveBeenCalledTimes(2);
});

it.each<[string, () => void]>([
  ['the page closes', () => release()],
  ['the person touches the page', () => window.dispatchEvent(new Event('touchstart'))],
  ['the focus goes to another control', () => document.getElementById('other')?.focus()],
  ['the person scrolls', () => { page.y = 0; scrolled(); }],
  ['its time is over', () => vi.advanceTimersByTime(10_000)],
])('leaves no listener behind when %s', (_when, letGo) => {
  release();
  vi.useFakeTimers();
  // What is listening on the window now: a listener is the same one only with the same event, function and capture.
  const listening: string[] = [];
  const names = new Map<unknown, number>();
  const key = (type: string, told: unknown, options: unknown) => {
    if (!names.has(told)) names.set(told, names.size);
    return `${type} ${names.get(told)} ${typeof options === 'object' && options !== null ? (options as AddEventListenerOptions).capture === true : options === true}`;
  };
  const { addEventListener: add, removeEventListener: remove } = window;
  vi.spyOn(window, 'addEventListener').mockImplementation((...args: Parameters<typeof add>) => {
    listening.push(key(args[0], args[1], args[2]));
    add.apply(window, args);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((...args: Parameters<typeof remove>) => {
    const at = listening.indexOf(key(args[0], args[1], args[2]));
    if (at >= 0) listening.splice(at, 1);
    remove.apply(window, args);
  });
  release = holdPlace(section);
  expect(listening.map((l) => l.split(' ')[0]).sort()).toEqual(['focusin', 'keydown', 'pointerdown', 'scroll', 'touchstart', 'wheel']);
  letGo();
  expect(listening).toEqual([]);
  vi.useRealTimers();
});
