// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onceStyled } from './once-styled';

// Issue #1622: WebKit runs the app's script before the stylesheet in the body is here, and the app was drawn bare on an iPhone.

const root = document.documentElement;
const draw = vi.fn();
let ready: DocumentReadyState = 'interactive';
/** The app's stylesheet as the build links it, still on its way. */
const link = () => {
  document.body.innerHTML = '<div id="root"></div><link rel="stylesheet" href="/assets/index-a1.css">';
  const sheet = document.querySelector('link')!;
  let here: object | null = null;
  Object.defineProperty(sheet, 'sheet', { get: () => here });
  return { comes: () => { here = {}; sheet.dispatchEvent(new Event('load')); }, fails: () => sheet.dispatchEvent(new Event('error')) };
};

beforeEach(() => {
  draw.mockReset();
  ready = 'interactive';
  vi.spyOn(document, 'readyState', 'get').mockImplementation(() => ready);
});
afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute('data-updating');
  document.body.innerHTML = '';
});

describe('the app is drawn once its stylesheet is here', () => {
  it('waits for it, and draws once', () => {
    const css = link();
    onceStyled(draw);
    expect(draw).not.toHaveBeenCalled();
    css.comes();
    window.dispatchEvent(new Event('load'));
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws at once when it is here already, or when the page links none (development)', () => {
    const css = link();
    css.comes();
    onceStyled(draw);
    expect(draw).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '<div id="root"></div>';
    onceStyled(draw);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('draws bare when it did not come on an ordinary opening, also when that was before the app ran', () => {
    const css = link();
    onceStyled(draw);
    css.fails();
    expect(draw).toHaveBeenCalledTimes(1);
    link();
    onceStyled(draw);
    window.dispatchEvent(new Event('load'));
    expect(draw).toHaveBeenCalledTimes(2);
    ready = 'complete';
    link();
    onceStyled(draw);
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it('leaves the page to the cover, with its button, when it did not come under one', () => {
    const css = link();
    root.setAttribute('data-updating', '');
    onceStyled(draw);
    css.fails();
    expect(draw).not.toHaveBeenCalled();
  });
});
