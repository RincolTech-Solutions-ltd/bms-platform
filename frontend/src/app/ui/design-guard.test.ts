import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The design guard (#106): the production CSP (style-src 'self') refuses an inline <style> element,
// and a hard-coded colour bypasses the tokens and the tenant colour. So no component renders a
// <style> element or sets inline HTML, and no component or stylesheet of the design layer writes a
// hex colour: colours live in src/app/theme.css only.

const SRC = fileURLToPath(new URL('../../', import.meta.url));

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, ext);
    return ext.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const components = files(SRC, /\.tsx$/);
const stylesheets = files(join(SRC, 'app/ui'), /\.css$/);
// Every stylesheet under src, for the motion rule: a stylesheet outside the design layer animates under the same rule.
// So does the cover of an update, a file of its own (issue #1622) whose stand-in colours update-cover.dom.test.ts holds to theme.css.
const allStylesheets = [...files(SRC, /\.css$/), join(SRC, '../public/update-cover.css')];
const HEX = /#[0-9a-fA-F]{3,8}\b/;
// What may move (rule 13): only transform and opacity, which the browser animates without laying out or repainting the page.
const MOVES = new Set(['transform', 'opacity']);
// The named exceptions, each a colour or background fade with its reason; anything else that animates fails the guard.
const MOTION_EXCEPTIONS: Record<string, { property: string; why: string }[]> = {
  'app/ui/forms.css': [{ property: 'border-color', why: 'a field edge fades to the hover and focus colour' }],
  'app/ui/surfaces.css': [{ property: 'border-color', why: 'a link card edge fades to the accent on hover' }],
  'app/ui/feedback.css': [{ property: 'background-position', why: 'the skeleton shimmer slides its gradient while a page loads' }],
};
// The words of a transition item that are not its property: durations, delays, curves and the motion tokens.
const NOT_A_PROPERTY = /^(?:-?[\d.]+m?s|var\(--[\w-]+\)|linear|ease(?:-in|-out|-in-out)?|step-start|step-end|(?:steps|cubic-bezier|linear)\([^)]*\)|allow-discrete|normal)$/;

/** The properties a `transition` or `transition-property` value animates; an item that names none animates `all`. */
function transitioned(value: string): string[] {
  return value.split(/,(?![^(]*\))/).map((item) => item.trim().split(/\s+(?![^(]*\))/).find((word) => !NOT_A_PROPERTY.test(word)) ?? 'all');
}

// The pulse ban (issue #603, rule 13) is a plain token ban, not a CSS parser: what loops says `infinite` or a bare count above
// one (issue #605), and a var() other than a motion token (var(--motion...), var(--ease...)) could hide a name or a count, so none
// may stand in an animation value. A count is a bare number (an exponent too) once the functions (cubic-bezier, steps) are taken
// out; an animation-iteration-count longhand holds only plain numbers up to one, so calc() or 1e3 there fails as well.
const ANIMATION_DECL = /(?<![\w-])(?:-webkit-)?animation(-name|-iteration-count)?\s*:\s*([^;}]+)/g;
const MOTION_TOKEN = /var\(--(?:motion|ease)[\w-]*\)/g;

/** Each rule of `css`: its selectors and its declarations. */
const rulesOf = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selectors: (selector as string).split(',').map((s) => s.trim()), body: body as string }));

const FUNCTION = /[\w-]+\([^()]*\)/g;
const COUNT = /(?<![\w.%-])\d*\.?\d+(?:[eE][+-]?\d+)?(?![\w.%-])/g;
const ONCE = /^\s*(?:0*\.\d+|0*1?(?:\.0*)?)\s*(?:!important\s*)?$/;

/** True when an animation value loops, runs more than once, or carries a var() that is not a motion token. */
const loops = (value: string, longhand = '') =>
  /\binfinite\b/.test(value) ||
  /var\(/.test(value.replace(MOTION_TOKEN, '')) ||
  [...value.replace(FUNCTION, ' ').matchAll(COUNT)].some(([n]) => Number(n) > 1) ||
  (longhand === '-iteration-count' && !value.split(',').every((count) => ONCE.test(count)));

/** The selectors of `css` whose animation loops, bar those naming .new-blink, which `blinksOffPin` pins to five runs. */
function loopsIn(css: string): string[] {
  return rulesOf(css).flatMap(({ selectors, body }) =>
    [...body.matchAll(ANIMATION_DECL)].some(([, longhand, value]) => loops(value as string, longhand)) ? selectors.filter((s) => !/\.new-blink(?![\w-])/.test(s)) : [],
  );
}

/** The rules of `css` that name .new-blink and do anything but run rt-new-blink five times on the tokens, or nothing. */
function blinksOffPin(css: string): string[] {
  return rulesOf(css)
    .filter(({ selectors }) => selectors.some((s) => /\.new-blink(?![\w-])/.test(s)))
    .flatMap(({ body }) => [...body.matchAll(ANIMATION_DECL)].map(([decl]) => (decl as string).trim()))
    .filter((decl) => decl !== 'animation: rt-new-blink 1s var(--ease-out) 5' && decl !== 'animation: none');
}

/**
 * True when code animates without a stylesheet: a loop near animation, animate( or iterations (Number.POSITIVE_INFINITY too), or an
 * animation style set from code, as a key with a value or as a shorthand key holding an imported value (`style={{ animation }}`).
 * It is a token ban, so it is conservative and has limits: `import { animation }` and `const { animation } = x` fail too, while a
 * spread (`style={{ ...anim }}`) is not seen. Review catches a spread; a name other than animation needs no exception.
 */
const animatesInCode = (source: string) =>
  /(?:animation|animate\(|iterations)[\s\S]{0,200}?\b(?:Infinity|infinite|POSITIVE_INFINITY)\b/i.test(source) ||
  /\.style\.(?:webkit)?animation|setProperty\(\s*['"](?:-webkit-)?animation|['"](?:-webkit-)?animation[\w-]*['"]\s*:|\b(?:Webkit|Moz|ms)Animation|(?<![\w.-])animation[A-Za-z]*\s*:|[{,]\s*animation[A-Za-z]*\s*[,}]/.test(source);

/** The source with its comments blanked: comments cite issues (#95) and name what was removed. */
function code(file: string): string {
  return readFileSync(join(SRC, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

// Values, not paint: the business set-up screen's colour input shows a sample tenant colour.
const ALLOWED_HEX: Record<string, RegExp> = {
  'areas/staff/setup.tsx': /colour : '#0d5c75'|placeholder="#0D5C75"/,
};

describe('design guard', () => {
  it('finds the components and stylesheets it guards', () => {
    expect(components.length).toBeGreaterThan(10);
    expect(stylesheets.length).toBeGreaterThan(5);
  });

  it.each(components.map((f) => relative(SRC, f)))('%s renders no <style> element and no inline HTML', (file) => {
    const source = code(file);
    expect(source).not.toMatch(/<style[\s>]/);
    expect(source).not.toMatch(/dangerouslySetInnerHTML/);
  });

  it.each(components.map((f) => relative(SRC, f)))('%s writes no hex colour', (file) => {
    const allowed = ALLOWED_HEX[file];
    code(file)
      .split('\n')
      .forEach((line, i) => {
        if (HEX.test(line) && !(allowed && allowed.test(line))) {
          throw new Error(`${file}:${i + 1} writes a hex colour; use a token from src/app/theme.css`);
        }
      });
  });

  it.each(stylesheets.map((f) => relative(SRC, f)))('%s writes no hex colour', (file) => {
    const css = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
  });

  // Motion (#508, docs/ui-rules.md rule 13): everything eases out on the one curve. Ease-in and ease-in-out feel slow to answer,
  // a curve whose y goes past 0..1 bounces, and only transform and opacity move, bar the named fades above.
  // JUSTIFICATION-A3: two new guard rules asked for by #508; no existing test checks motion.
  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s eases out without bounce and animates only transform and opacity', (file) => {
    const css = code(file);
    const excepted = new Set((MOTION_EXCEPTIONS[file] ?? []).map((e) => e.property));
    const allowed = (prop: string) => MOVES.has(prop) || excepted.has(prop);
    expect(css, `${file} eases in or in and out`).not.toMatch(/\bease-in(?:-out)?\b/);
    expect(css).not.toMatch(/\bbounce\b|\belastic\b/);
    for (const [, value] of css.matchAll(/(?<![\w-])transition(?:-property)?\s*:\s*([^;}]+)/g)) {
      if ((value as string).trim() === 'none') continue;
      for (const prop of transitioned(value as string)) {
        expect(allowed(prop) ? null : prop, `${file}: transition: ${value} animates ${prop}`).toBeNull();
      }
    }
    for (const [, name, frames] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*\s*)\}/g)) {
      for (const [, prop] of (frames as string).matchAll(/([a-z-]+)\s*:/g)) {
        expect(allowed(prop as string) ? null : prop, `${file}: @keyframes ${name} animates ${prop}`).toBeNull();
      }
    }
    for (const [, curve] of css.matchAll(/cubic-bezier\(([^)]*)\)/g)) {
      const [, y1, , y2] = (curve as string).split(',').map(Number);
      expect([y1, y2].every((y) => (y as number) >= 0 && (y as number) <= 1), `${file}: cubic-bezier(${curve}) overshoots`).toBe(true);
    }
  });

  // Rule 13: no pulsing or blinking dot or badge to catch the eye. A loop (`infinite`, in any form) may only show work in progress
  // and stops when the work does; each such selector is named here with its reason. The one attention blink is the new-feature
  // badge's .new-blink (issue #603): the owner asked for it, every rule that names it runs rt-new-blink five times (and
  // NewBadge.tsx takes the class off once the page load's five seconds are up, WCAG 2.2.2), and it stands still under reduced
  // motion. Code may not animate past the stylesheets. The fixtures below feed each way around the ban to the same checkers.
  // JUSTIFICATION-A3: #603 asks for the pulse ban to be held by the guard with one named exception; no existing test checks loops.
  const LOOPS: Record<string, string> = {
    '.busy-spinner': 'the busy button, and its pulse under reduced motion, while it writes',
    '.brand-loader-arc': 'the loading mark, while a page loads',
    '.brand-loader-core': 'the loading mark, while a page loads',
    '.sync-dot-syncing': 'the sync dot, while sales are being sent',
    '.spinner': 'a spinner, while something loads',
    '.sb-searching::before': 'the search box spinner, while it searches',
    '.loading::before': 'the loading line spinner, while something loads',
    '.skeleton': 'the skeleton shimmer, while a page loads',
    '.refresh-spinning': 'the refresh icon, while it refreshes',
    '.update-bar-fill::after': 'the bar of the update screen, while the new version is saved (issue #1594)',
  };
  const STYLESHEETS = () => allStylesheets.map((f) => code(relative(SRC, f))).join('\n');
  it('loops nothing but work in progress, and pins every .new-blink rule to five runs', () => {
    expect(new Set(loopsIn(STYLESHEETS()))).toEqual(new Set(Object.keys(LOOPS)));
    expect(blinksOffPin(STYLESHEETS())).toEqual([]);
    expect(code('app/ui/navigation.css')).toMatch(/\.new-blink \{\s*animation: rt-new-blink 1s var\(--ease-out\) 5;/);
    expect(code('app/ui/navigation.css')).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.new-blink \{\s*animation: none;/);
    const sources = files(SRC, /\.tsx?$/).map((f) => relative(SRC, f));
    for (const file of sources) expect(animatesInCode(code(file)) ? file : null).toBeNull();
  });

  it.each([
    ['the name after the duration', '.x { animation: 2s pulse infinite; }'],
    ['the longhand count', '.x { animation-name: pulse; animation-iteration-count: infinite; }'],
    ['a longhand count over a shorthand', '.x { animation: pulse 1s; animation-iteration-count: infinite; }'],
    ['a list of counts', '.x { animation-name: spin, pulse; animation-iteration-count: 1, infinite; }'],
    ['the second item of a list', '.x { animation: spin 1s linear, pulse 2s infinite; }'],
    ['a name in a var()', '.x { animation: var(--pulse); }'],
    ['a longhand name in a var()', '.x { animation-name: var(--n); }'],
    ['a count in a var()', '.x { animation: pulse 1s var(--forever); }'],
    ['the -webkit- prefix', '.x { -webkit-animation: pulse 1s infinite; }'],
    ['an important shorthand', '.x { animation: pulse 1s infinite !important; }'],
    ['a count above one', '.x { animation: pulse 1s 30; }'],
    ['a longhand count above one', '.x { animation-name: pulse; animation-iteration-count: 3; }'],
    ['a count above one in a list', '.x { animation: spin 1s linear, pulse 2s 2.5; }'],
    ['a count as an exponent', '.x { animation: pulse 1s 1e3; }'],
    ['a longhand count as an exponent', '.x { animation-iteration-count: 1e3; }'],
    ['a longhand count in calc()', '.x { animation-iteration-count: calc(10); }'],
  ])('fails a loop written with %s', (_way, rule) => {
    expect(loopsIn(rule)).toEqual(['.x']);
  });

  it('lets a fade that runs once on the motion tokens, and no animation, pass', () => {
    expect(loopsIn('.a { animation: pulse var(--motion) var(--ease-out); }\n.b { animation: none; }\n.c { animation-iteration-count: 1; }')).toEqual([]);
    expect(loopsIn('.d { animation: fade 1.5s cubic-bezier(0.2, 0, 0, 1) 0.2s 1; }\n.e { animation: tick 2s steps(4) both; }')).toEqual([]);
    expect(loopsIn('.new-blink { animation: rt-new-blink 1s var(--ease-out) 5; }')).toEqual([]);
    expect(loopsIn('* { animation-iteration-count: 1 !important; }\n.f { animation-iteration-count: 0.5, 1; }')).toEqual([]);
  });

  it.each([
    ['set to loop', '.new-blink { animation-iteration-count: infinite; }'],
    ['given another animation', '.new-blink { animation: pulse 1s 5; }'],
    ['run more times', 'nav .new-blink { animation: rt-new-blink 1s var(--ease-out) 50; }'],
    ['with a loop on a descendant', '.new-blink .spinner { animation: spin 1s infinite; }'],
    ['with a loop on a compound selector', '.new-badge.new-blink { animation: rt-new-blink 1s var(--ease-out) infinite; }'],
  ])('fails a .new-blink rule %s in any stylesheet', (_way, rule) => {
    expect(blinksOffPin(rule)).toHaveLength(1);
  });

  it.each([
    ['a style key', '<span style={{ animation: "pulse 1s infinite" }} />'],
    ['a quoted style key', "<span style={{ 'animation': 'pulse 1s' }} />"],
    ['WebkitAnimation', '<span style={{ WebkitAnimation: "pulse 1s" }} />'],
    ['style.animation', "el.style.animation = 'pulse 1s';"],
    ['setProperty', "el.style.setProperty('animation', 'pulse 1s');"],
    ['animate with Infinity', 'el.animate([{ opacity: 1 }, { opacity: 0.3 }], { duration: 1000, iterations: Infinity });'],
    ['animate with Number.POSITIVE_INFINITY', 'el.animate(frames, { duration: 1000, iterations: Number.POSITIVE_INFINITY });'],
    ['an imported value as a style key', '<span style={{ animation }} />'],
    ['an imported value after another key', '<span style={{ opacity, animation }} />'],
  ])('fails code that animates with %s', (_way, source) => {
    expect(animatesInCode(source)).toBe(true);
  });

  it('lets code that only names a class pass', () => {
    expect(animatesInCode('<span className="new-badge new-blink" />')).toBe(false);
  });

  it('reads the property out of each transition item, and an item without one as all', () => {
    expect(transitioned('transform var(--motion) var(--ease-out)')).toEqual(['transform']);
    expect(transitioned('background var(--transition), border-color 120ms cubic-bezier(0.2, 0, 0, 1)')).toEqual(['background', 'border-color']);
    expect(transitioned('var(--transition)')).toEqual(['all']);
    expect(transitioned('200ms ease-out 50ms box-shadow')).toEqual(['box-shadow']);
  });

  it('keeps every motion exception in use, so the list stays short', () => {
    for (const [file, list] of Object.entries(MOTION_EXCEPTIONS)) {
      const css = code(file);
      const used = [...css.matchAll(/(?<![\w-])transition(?:-property)?\s*:\s*([^;}]+)/g)].flatMap(([, v]) => transitioned(v as string));
      const framed = [...css.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*\s*)\}/g)].flatMap(([, f]) => [...(f as string).matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]));
      for (const { property } of list) expect([...used, ...framed], `${file}: ${property} is excepted but never animated`).toContain(property);
    }
  });

  it('the motion tokens are 120 and 200 ms on the ease-out curve, with a display size for the key amount', () => {
    const theme = code('app/theme.css');
    expect(theme).toMatch(/--motion-fast:\s*120ms/);
    expect(theme).toMatch(/--motion:\s*200ms/);
    expect(theme).toMatch(/--ease-out:\s*cubic-bezier\(0\.2,\s*0,\s*0,\s*1\)/);
    expect(theme).toMatch(/--text-display:/);
    expect(code('app/ui/base.css')).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{[^}]*--motion:\s*0ms/);
  });

  // Pressed (#682): every button, tile, card and row answers a tap by the shared press alone: transform and opacity, nothing
  // else, in --motion-fast (100 to 160 ms) on the ease-out curve, and no shrinking under reduced motion. A plain <button> takes
  // it from buttons.css, so a screen never draws its own. The busy rule only cancels the press, so it is not a press.
  // JUSTIFICATION-A3: #682 asks the guard to hold the press; no existing test checks :active rules.
  it('presses by transform and opacity only, in 100 to 160 ms on the ease-out curve, and not by scale under reduced motion', () => {
    const pressed = allStylesheets.flatMap((f) =>
      rulesOf(code(relative(SRC, f)))
        .filter(({ selectors }) => selectors.some((s) => /:active\b/.test(s)) && !/aria-busy/.test(selectors.join()))
        .flatMap(({ selectors, body }) => [...body.matchAll(/([a-z-]+)\s*:/g)].map(([, prop]) => `${selectors.join(', ')} ${prop}`)),
    );
    expect(pressed.length).toBeGreaterThan(4);
    expect(pressed.filter((p) => !/ (transform|opacity)$/.test(p))).toEqual([]);
    const buttons = rulesOf(code('app/ui/buttons.css'));
    const base = buttons.find(({ selectors }) => selectors.length === 2 && selectors.includes('button') && selectors.includes('.btn'));
    expect(transitioned(/transition:\s*([^;]+)/.exec(base?.body ?? '')?.[1] ?? '')).toEqual(['transform', 'opacity']);
    const press = buttons.find(({ selectors }) => selectors[0]?.startsWith('button:active:not('));
    expect(press?.body).toMatch(/transform:\s*scale\(var\(--press-scale\)\)/);
    expect(press?.body).toMatch(/opacity:\s*var\(--press-opacity\)/);
    const theme = code('app/theme.css');
    const fast = Number(/--motion-fast:\s*(\d+)ms/.exec(theme)?.[1]);
    expect(fast).toBeGreaterThanOrEqual(100);
    expect(fast).toBeLessThanOrEqual(160);
    expect(theme).toMatch(/--transition:\s*var\(--motion-fast\)\s+var\(--ease-out\)/);
    expect(code('app/ui/base.css')).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{[^}]*--press-scale:\s*1;/);
  });

  // The palette tokens do not change with the theme (#429), so a stylesheet draws with the colour roles, which do. The only
  // palette colours left are white text on a strong fill, black for a darker mix, and the QR code's fixed pair.
  it.each(stylesheets.map((f) => relative(SRC, f)))('%s draws with theme roles, not palette tokens', (file) => {
    const css = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const palette = [...css.matchAll(/var\((--rt-[a-z0-9-]+)\)/g)].map((m) => m[1]);
    expect(palette.filter((name) => !['--rt-white', '--rt-black', '--rt-grey-900'].includes(name as string))).toEqual([]);
  });
  // Hillary, 23 Oct 2026: a thick coloured stripe on the left edge of alerts, toasts and cards is a tell of generated UI.
  // Status is shown by a tinted background, an icon or words, never by a side stripe.
  it('draws no coloured side or top stripe in the design layer', () => {
    for (const file of stylesheets) {
      const css = code(relative(SRC, file));
      expect(css, relative(SRC, file)).not.toMatch(/border-(left|inline-start)(-width)?\s*:\s*([2-9]|\d{2,})px/);
      expect(css, relative(SRC, file)).not.toMatch(/border-(left|top|inline-start|block-start)\s*:\s*([2-9]|\d{2,})px\s+solid\s+var\(--color-(accent|primary|danger|warning|success)/);
      expect(css, relative(SRC, file)).not.toMatch(/inset\s+([2-9]|\d{2,})px\s+0\s+0/);
      expect(css, relative(SRC, file)).not.toMatch(/inset\s+0\s+([2-9]|\d{2,})px\s+0\s+var\(--color-(accent|primary|danger|warning|success)/);
    }
  });
});

// The component kit (#520): the rules of docs/ui-rules.md that a test can read off the source.
describe('design guard, the rules the kit holds every screen to', () => {
  const sources = files(SRC, /\.(tsx?|css)$/).map((f) => relative(SRC, f));

  // Rule 3: an emoji draws differently on every phone and reads as generated. Icons come from components/icons.tsx.
  it.each(sources)('%s draws no emoji', (file) => {
    expect(code(file).match(/\p{Emoji_Presentation}|️/u)?.[0] ?? null, file).toBeNull();
  });

  // Rule 17 and CLAUDE.md: no em or en dash anywhere, in copy, comments or styles.
  it.each(sources)('%s writes no dash', (file) => {
    expect(readFileSync(join(SRC, file), 'utf8').match(/[\u2013\u2014]/)?.[0] ?? null, file).toBeNull();
  });

  // Rule 2: no gradient on text, buttons or backgrounds, no glow and no glass. The two gradients left are not paint: the table's
  // scroll shadows (a hint that it scrolls) and the old skeleton shimmer, which phase 3 replaces with the kit's Skeleton.
  const GRADIENTS = new Set(['app/ui/tables.css', 'app/ui/feedback.css']);
  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s paints no gradient, glow or glass', (file) => {
    const css = code(file);
    if (!GRADIENTS.has(file)) expect(css, file).not.toMatch(/gradient\(/);
    expect(css, file).not.toMatch(/text-shadow|backdrop-filter|filter:\s*blur/);
    // A glow is a blurred shadow in the brand or a status colour; a focus ring (no blur) and the neutral shadows are not.
    for (const [, value] of css.matchAll(/box-shadow:\s*([^;]+);/g)) {
      for (const layer of (value as string).split(/,(?![^(]*\))/)) {
        const blur = Number(layer.trim().replace(/^inset\s+/, '').split(/\s+/)[2]?.replace('px', '') ?? 0);
        const coloured = /var\(--color-(accent|primary|success|danger|warning|link|focus)/.test(layer);
        expect(blur > 0 && coloured ? layer.trim() : null, `${file} glows`).toBeNull();
      }
    }
  });

  it('keeps the gradient list to files that still draw one', () => {
    for (const file of GRADIENTS) expect(code(file), file).toMatch(/gradient\(/);
  });

  // Rule 11: a choice of 2 to 5 options is the one Segmented control, not a row of separate pressed buttons.
  it.each(components.map((f) => relative(SRC, f)))('%s draws no row of pressed buttons in place of Segmented', (file) => {
    expect(code(file), file).not.toMatch(/className=\{?["'`][^"'`]*(?<![\w-])filters(?![\w-])/);
  });

  const kit = code('app/ui/kit.css');
  const rule = (selector: string) => kit.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';

  // Rule 4: corners say what a box is (issue #1521), through four tokens of theme.css and nothing else: no raw length, in any
  // stylesheet or inline style. 0 is a full width row of a list, 50% a dot or a round picture, inherit the box round it.
  const RADII = ['var(--radius-control)', 'var(--radius-container)', 'var(--radius-sheet)', 'var(--radius-plain)'];
  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s takes every corner from the four corner tokens', (file) => {
    const radii = [...code(file).matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)]
      // A box a few steps inside another takes its curve less the steps between them.
      .flatMap(([, v]) => (v as string).trim().replace(/calc\((var\(--radius-[a-z]+\)) - var\(--space-\d\)\)/g, '$1').split(/\s+/));
    expect(radii.filter((v) => ![...RADII, '0', '50%', 'inherit'].includes(v)), file).toEqual([]);
  });

  it.each(components.map((f) => relative(SRC, f)))('%s rounds no corner by a length of its own', (file) => {
    const inline = [...code(file).matchAll(/border\w*Radius\s*:\s*([^,}]+)/g)].map(([, v]) => (v as string).trim().replace(/^'|'$/g, ''));
    expect(inline.filter((v) => !RADII.includes(v)), file).toEqual([]);
  });

  it('defines the four corner tokens and no other, a control as half the tallest one-line control', () => {
    const tokens = [...code('app/theme.css').matchAll(/(--radius[\w-]*):\s*([^;]+);/g)].map(([, name, value]) => [name, value]);
    expect(tokens).toEqual([['--radius-control', '28px'], ['--radius-container', '20px'], ['--radius-sheet', '24px'], ['--radius-plain', '8px']]);
  });

  // The page shown with no internet is drawn by the worker, which has no stylesheet to take a token from: it writes the value of one.
  it('rounds the button of the offline page as every control', () => {
    const value = code('app/theme.css').match(/--radius-control:\s*([^;]+);/)?.[1];
    const page = readFileSync(join(SRC, '../public/offline-sw.js'), 'utf8');
    expect([...page.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)].map(([, v]) => (v as string).trim())).toEqual([value]);
  });

  it('draws controls as pills, boxes softly rounded, and a sheet by its own token', () => {
    const at = (file: string, selector: string) => [...code(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, s]) => (s as string).split(/,(?![^(]*\))/).some((one) => one.trim() === selector))
      .map(([, , body]) => (body as string).match(/border-radius\s*:\s*([^;]+);/)?.[1]).filter(Boolean).at(-1);
    for (const [file, selector] of [['buttons', 'button'], ['forms', 'select'], ['kit', '.segmented'], ['search', '.ip-open'], ['search', '.ip-field-beside'], ['feedback', '.badge'], ['navigation', '.side-menu-links a']] as const) {
      expect(at(`app/ui/${file}.css`, selector), selector).toBe('var(--radius-control)');
    }
    for (const [file, selector] of [['kit', '.ui-card'], ['forms', 'textarea'], ['forms', 'fieldset'], ['feedback', '.alert'], ['search', '.cb-pop'], ['daily', '.line-cards']] as const) {
      expect(at(`app/ui/${file}.css`, selector), selector).toBe('var(--radius-container)');
    }
    for (const selector of ['dialog', '.sheet']) expect(at('app/ui/surfaces.css', selector), selector).toBe('var(--radius-sheet)');
  });

  // Rule 4: two shadows. The kit keeps to --shadow-sm and --shadow-lg.
  it('the kit uses the two shadows only', () => {
    // The focus ring is not a depth: it is the keyboard ring, put back where a reset removed it.
    const shadows = [...kit.matchAll(/box-shadow:\s*([^;]+);/g)].flatMap(([, v]) => (v as string).split(/,\s*/)).filter((v) => v !== 'var(--focus-ring)');
    expect(new Set(shadows)).toEqual(new Set(['none', 'var(--shadow-sm)', 'var(--shadow-lg)']));
  });

  // Rule 12: every target of the kit is at least 48px. A bare button already has min-height: var(--tap) (buttons.css).
  it('gives every kit target 48px', () => {
    expect(rule('.segmented > button')).toMatch(/min-height: var\(--tap\)/);
    expect(rule('.stepper > button')).toMatch(/width: var\(--tap\)/);
    expect(rule('.stepper')).toMatch(/grid-template-columns: var\(--tap\) [^;]+ var\(--tap\)/);
    expect(rule('.sheet-close')).toMatch(/width: var\(--tap\)/);
    expect(rule('.list-row')).toMatch(/min-height: 64px/);
  });

  // Rules 10 and 12 on the inline Add an item of Buy stock and Count stock (issue #505): every field is the kit's Field and
  // required (red asterisk, aria-required), the form starts with the needed line, and its controls are plain buttons and fields,
  // which buttons.css and forms.css keep at --tap, 48px. Issue #562: the Item code is text the app makes, never a field.
  it('builds the inline Add an item from Field and the category picker, every field required, the Item code as text and 48px controls', () => {
    const form = code('areas/staff/retail/new-item-here.tsx');
    const fields = [...form.matchAll(/<Field\b([\s\S]*?)\n\s*\/>/g)].map(([, props]) => props as string);
    expect(fields.length).toBe(4);
    expect(form).toContain('<ItemCodeLine id={`${id}-code`}');
    expect(fields.filter((props) => /\n\s*required\n/.test(props)).map((props) => props.match(/id=\{`\$\{id\}-(\w+)`\}/)?.[1]))
      .toEqual(['description', 'cost', 'sell', 'qty']);
    // Counted in is the unit picker (issue #619), which draws its own Field, required unless told otherwise, after the description.
    expect(form).toMatch(/<UnitPicker\n\s*id=\{`\$\{id\}-unit`\}/);
    expect(code('areas/staff/retail/unit-picker.tsx')).toMatch(/required = true/);
    expect(form.indexOf('<UnitPicker')).toBeGreaterThan(form.indexOf(`id={\`\${id}-description\`}`));
    // The category is the one picker (#578), which draws its own Field, required, first.
    expect(form.match(/<CategoryPicker\b([\s\S]*?)\n\s*\/>/)?.[1]).toMatch(/id=\{`\$\{id\}-category`\}[\s\S]*\n\s*required\n/);
    expect(form.indexOf('<CategoryPicker')).toBeLessThan(form.search(/<Field\s/));
    expect(form).toContain('<FieldsNeededNote />');
    expect(form).not.toMatch(/<input\b|<label\b|btn-sm|style=\{/);
    expect(code('app/theme.css')).toMatch(/--tap: 48px;/);
    expect(code('app/ui/buttons.css').match(/\nbutton,\n\.btn \{([^}]*)\}/)?.[1]).toMatch(/min-height: var\(--tap\)/);
  });

  // Rule 8: every amount the kit draws is in tabular figures, and the success amount is the display size.
  it('draws every kit amount in tabular figures', () => {
    for (const selector of ['.stepper > input', '.money-input > input', '.list-row-amount', '.success-amount']) {
      expect(rule(selector), selector).toMatch(/font-variant-numeric: tabular-nums/);
    }
    expect(rule('.success-amount')).toMatch(/font-size: var\(--text-display\)/);
  });

  // Rule 13: under reduced motion every animation stops: base.css ends them all, and kit.css names each of its own.
  it('stops every animation under reduced motion', () => {
    const reduce = code('app/ui/base.css').match(/prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(reduce).toMatch(/animation-duration: 1ms !important/);
    expect(reduce).toMatch(/animation-iteration-count: 1 !important/);
    const still = kit.match(/prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(still).toMatch(/animation: none/);
    const animated = [...kit.matchAll(/\n([^\n{}]+)\{[^}]*animation(?:-name)?: (?!none)/g)].map(([, sel]) => (sel as string).trim());
    expect(animated.length).toBeGreaterThanOrEqual(6);
    for (const selector of animated) expect(still, `${selector} still moves under reduced motion`).toContain(selector);
  });

  // Rule 13 (owner rule, 24 Oct 2026): the kit moves on the motion tokens, 300ms at most, never in a loop; only the sale-complete
  // check takes 400ms.
  it('times every kit motion with the tokens, never loops, and only the check takes 400 ms', () => {
    const times = [...kit.matchAll(/animation:\s*[\w-]+\s+([^\s;]+)/g)].map(([, t]) => t);
    expect(new Set(times)).toEqual(new Set(['var(--motion)', '400ms']));
    expect(kit).not.toMatch(/infinite/);
    expect(rule('.success-tick')).toMatch(/400ms/);
    expect(rule('.success-tick-inner')).toMatch(/400ms/);
    expect([...kit.matchAll(/animation:\s*[\w-]+\s+400ms/g)]).toHaveLength(2);
  });
});

// Phase 3a of the UI rework (issue #526): the cross-cutting fixes, each held here so a screen cannot bring the old look back.
describe('design guard, the cross-cutting fixes of the 70-screen audit', () => {
  /** The declarations of every rule whose selector matches `selector`, across the design layer. */
  const rulesFor = (selector: RegExp) =>
    stylesheets.flatMap((f) => [...code(relative(SRC, f)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => selector.test(sel as string)).map(([, sel, body]) => ({ file: relative(SRC, f), sel: (sel as string).trim(), body: body as string })));

  // Item 5: an empty list, a "nothing in range" and a no-access line are one plain line, never a dashed box.
  it('draws no empty state as a box: no dashed edge, and no border at all', () => {
    const empty = rulesFor(/empty/);
    expect(empty.length).toBeGreaterThan(1);
    for (const { file, sel, body } of empty) {
      expect(body, `${file}: ${sel}`).not.toMatch(/dashed/);
      expect(body, `${file}: ${sel}`).not.toMatch(/(^|[;\s])border(-style|-width)?\s*:\s*(?!0|none)/);
    }
  });

  // Issue #933: a Feedback row keeps its summary a list item, so the open and close triangle stays (review of 69a35ec).
  it('keeps the What you sent rows on Feedback opening by a visible triangle', () => {
    const rows = rulesFor(/\.feedback-sent > summary/);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.body).not.toMatch(/display\s*:/);
    expect(rows[0]?.body).not.toMatch(/list-style\s*:\s*none/);
    expect(rows[0]?.body).toMatch(/min-height: var\(--tap\)/);
    // No rule anywhere hides a summary's triangle (reviews of 7b0dd8f and 6b3cd1d): no list-style none, no hidden marker, and
    // no display but list-item on a summary, since a flex or grid summary loses the marker in Chrome and Firefox. The allowed
    // ones are named by their exact selector: a summary drawn as a button needs no triangle. The four older rows of #935 are
    // list items now, and layout/disclosure-markers.layout.test.ts checks each one draws its triangle at 412px.
    const ALLOWED: Record<string, string> = {
      '.am-paste > summary': 'drawn as a button (className="btn")',
    };
    const hides = (sel: string, body: string) =>
      (/summary/.test(sel) && /list-style(-type)?\s*:\s*none/.test(body)) ||
      (/summary\s*$/.test(sel) && /(^|[;\s])display\s*:\s*(?!list-item\b)[\w-]+/.test(body)) ||
      (/::-webkit-details-marker/.test(sel) && /display\s*:\s*none/.test(body)) ||
      (/summary[^,]*::marker/.test(sel) && /(content\s*:\s*(none|''|""))|(display\s*:\s*none)|(font-size\s*:\s*0)/.test(body));
    // Each selector of a group is its own case (a print rule lists several).
    const hiding = rulesFor(/summary|details/)
      .flatMap(({ file, sel, body }) => sel.split(',').map((part) => ({ file, sel: part.trim(), body })))
      .filter(({ sel, body }) => hides(sel, body));
    expect(hiding.filter(({ sel }) => !(sel in ALLOWED)).map(({ file, sel }) => `${file}: ${sel}`)).toEqual([]);
    // Each allowed selector is still there, so a fixed one leaves the list.
    for (const sel of Object.keys(ALLOWED)) expect(hiding.some((rule) => rule.sel === sel), sel).toBe(true);
    // The check itself finds what it is for, and an exemption is the exact selector only.
    expect(hides('summary', 'list-style: none;')).toBe(true);
    expect(hides('.x > summary', 'display: flex;')).toBe(true);
    expect(hides('.x > summary', 'display: grid; gap: 4px;')).toBe(true);
    expect(hides('.x > summary', 'display: list-item;')).toBe(false);
    expect(hides('.x > summary', 'min-height: var(--tap);')).toBe(false);
    expect(hides('details > summary::-webkit-details-marker', 'display: none;')).toBe(true);
    expect(hides('.x summary::marker', "content: '';")).toBe(true);
    expect('.other .am-paste > summary' in ALLOWED).toBe(false);
  });

  it('keeps every no-access line on the one NoAccess, which says who can give access and links Home', () => {
    for (const file of components.map((f) => relative(SRC, f))) {
      expect(code(file), file).not.toMatch(/<p className="empty-state">You do not have access/);
    }
    const kitFile = code('app/ui/EmptyState.tsx');
    expect(kitFile).toMatch(/The owner or an administrator of the business can give it to you/);
    expect(kitFile).toMatch(/Go to Home/);
  });

  // Item 13: an information note is neutral grey with the info icon: no lavender, indigo or brand tint, which reads as a status.
  it('draws the info note neutral, with its icon, and no chosen row in a tint', () => {
    const info = rulesFor(/^\s*\.alert-info\s*$/);
    expect(info).toHaveLength(1);
    expect(info[0]?.body).toMatch(/background: var\(--color-neutral-tint\)/);
    expect(info[0]?.body).not.toMatch(/accent|primary|brand|info-tint/);
    expect(rulesFor(/\.alert-info::before/)[0]?.body).toMatch(/mask:/);
    expect(rulesFor(/label:has\(> input:checked\)/)[0]?.body).not.toMatch(/accent-tint|info-tint/);
  });

  // Item 6: the main action is brand filled and never looks off; on a phone it sticks full width at the bottom.
  it('keeps the main action of the forms of the audit in the sticky ActionBar, and never greys one whose fields are not ready', () => {
    // Issue #870: Import items' main action is Save the list, whose sticky bar is in add-many.tsx; the file part's buttons are plain.
    for (const screen of ['banking', 'expenses', 'savings', 'withdrawals', 'usage', 'transfer', 'add-many', 'labels', 'sale', 'restock', 'shop-setup']) {
      expect(code(`areas/staff/retail/${screen}.tsx`), screen).toMatch(/<ActionBar\b|<SaleBar\b/);
    }
    const phone = code('app/ui/kit.css').match(/@media \(max-width: 719px\) \{\s*\.action-bar \{([^}]*)\}/)?.[1] ?? '';
    expect(phone).toMatch(/position: sticky;\s*bottom: 0;/);
    const busy = code('app/ui/BusyButton.tsx');
    // A form passes notReady while its fields are not right (the button stays enabled); disabled keeps its plain meaning.
    expect(busy).toMatch(/const notReady = fieldsNotReady && !busy && !disabled;/);
    expect(busy).toMatch(/data-not-ready=\{notReady \|\| undefined\}/);
    expect(busy).toMatch(/focusFirstMissing/);
  });

  // Item 8: a date range is the one days button (PeriodButton, ReportHead.tsx), never two bare date fields,
  // and dates read "23 Oct 2026" through the one formatter, showDate.
  it('draws every date range with the days button and formats dates in one place', () => {
    // Issue #1507 (ADR-230): the bar of Today, Week, Month and Custom is gone, and no page makes one again.
    for (const f of [...components, ...allStylesheets]) expect(readFileSync(f, 'utf8').match(/<PeriodPicker\b|\.period-picker|label: ['"]Custom/)?.[0] ?? null, relative(SRC, f)).toBeNull();
    for (const file of components.map((f) => relative(SRC, f)).filter((f) => f !== 'app/ui/PeriodPicker.tsx')) {
      expect(code(file).match(/>From<\/label>[^\n]{0,40}\n?[^\n]{0,200}type="date"|>From<\/label><input [^>]*type="date"/)?.[0] ?? null, file).toBeNull();
    }
    expect(code('areas/staff/retail/maths.ts')).toMatch(/export \{ showDate \} from '\.\.\/\.\.\/\.\.\/app\/ui\/PeriodPicker'/);
  });

  // Issue #1507 (ADR-231): how money is paid is HowPaid, never a select or radios of a screen's own.
  it('asks how money is paid in one way (#1507)', () => {
    const own = /(?:<option[^>]*value=['"{]+(?:cash|mobile_money|mtn_momo)|<select[^>]*id=[^>]*(?:pay|fee|refund|money|convert|paid)[-\w${}.]*(?:method|how)|type="radio"[^>]*name=[^>]*(?:pay|repay|purchase|disburse|fund|close)[-\w${}.]*method)/;
    // The same drawn from a list of ways, whatever the select or the radios are called (review of #1534). A way to spread a cost over
    // items is no way to pay, and the Paid by filter of All sales asks for a list, not for money.
    const listed = /(?<!SPREAD_)(?:METHODS|WAYS|PAY_CHOICES|payChoicesFor\([^)\n]*\))(?:\)?\.\w+\([^\n]{0,80}?\))?\.map\([^]{0,300}?(?:<option|type="radio")|<SelectField\b[^\n]{0,300}options=\{\w*(?:METHODS|WAYS)|<Segmented\b[^]{0,300}?options=\{\w*(?:METHODS|WAYS|PAID_WITH)/;
    const filter = /<select id="sales-method"[^]*?<\/select>/;
    for (const file of components.map((f) => relative(SRC, f))) {
      const source = file === 'areas/staff/retail/sales.tsx' ? code(file).replace(filter, '') : code(file);
      expect(source.match(own)?.[0] ?? source.match(listed)?.[0] ?? null, file).toBeNull();
    }
    // What the forms of this change drew before it.
    for (const bad of [
      '{PAYMENT_METHODS.map((m) => (\n<label key={m.value}>\n<input type="radio" name={name} checked={value === m.value} />',
      '<select id={`method-${receipt.id}`} value={method}>\n{REFUND_METHODS.map((m) => (\n<option key={m.value} value={m.value}>',
      '<select id={`${id}-method`} value={form.method}>\n{METHODS.map((m) => <option key={m.value} value={m.value}>',
      '<SelectField form={form} label="How it was paid" onChange={(method) => onChange({ ...r, method })} options={PAYMENT_METHODS} />',
      '{payChoicesFor(order).map((c) => <option key={c.value} value={c.value}>',
      '<Segmented label={PAID_WITH_LABEL} options={PAID_WITH_CHOICES} value={paidWith} />',
    ]) expect(listed.test(bad), bad).toBe(true);
    for (const fine of ['{SPREAD_METHODS.map((m) => (\n<label><input type="radio" name="spread" />', '<HowPaid ways={PAYMENT_METHODS} value={method} />']) expect(listed.test(fine), fine).toBe(false);
    for (const bad of ['<option value="cash">', '<select id="pay-method"', '<input type="radio" name="repay-method"']) expect(own.test(bad), bad).toBe(true);
    // The part draws Sell's own row, and Sell takes it from there.
    expect(code('app/ui/HowPaid.tsx')).toMatch(/<Segmented<T>[^]*heading[^]*equal/);
    expect(code('areas/staff/retail/sale.tsx')).toMatch(/<HowPaid tour="sale-payment"/);
  });

  // Issue #988: a second range picker drew two raw date inputs side by side, which iOS collapsed and overlapped. Every date
  // field is DateField (app/ui/DateField.tsx), every From and To pair DateRangeFields or the DaysSheet, so a raw date input, or
  // type="date" on Field or TextField (they have `day`), fails here, with no exception left (#989).
  it('draws every date field with DateField, and no screen its own date input (#988)', () => {
    // A type of date as a JSX prop, a braced string or an object key (spread props, createElement).
    const raw = /type=(?:"date"|'date'|\{\s*['"]date['"]\s*\})|\btype\s*:\s*['"]date['"]/g;
    const counts = new Map(components.map((f) => relative(SRC, f)).filter((f) => f !== 'app/ui/DateField.tsx').map((f) => [f, code(f).match(raw)?.length ?? 0] as const).filter(([, n]) => n > 0));
    expect([...counts].map(([f, n]) => `${f}: ${n}`)).toEqual([]);
    // The second picker's own form and styles are gone.
    for (const f of [...components, ...allStylesheets]) expect(readFileSync(f, 'utf8').includes('rc-custom'), relative(SRC, f)).toBe(false);
    expect(code('app/ui/ReportHead.tsx')).toMatch(/<DaysSheet/);
    expect(code('areas/staff/retail/range-ui.tsx')).toMatch(/<DaysSheet/);
  });

  // Issue #1249 (rule 22): never autofocus a native date input. iOS opens its calendar over the screen the moment one is
  // focused, hiding the labels, so the person cannot tell From from To. Only a tap opens it.
  it('never autofocuses a native date input (#1249)', () => {
    const date = code('app/ui/DateField.tsx');
    expect(date).not.toMatch(/autoFocus|\.focus\(/);
    const offenders = components.map((f) => relative(SRC, f)).filter((f) => /<Date(?:Field|RangeFields)\b[^>]*\bautoFocus/.test(code(f)));
    expect(offenders).toEqual([]);
    // The sheet's first focus skips a date field, and the days sheet puts its quick choices before From and To.
    expect(code('app/ui/Sheet.tsx')).toMatch(/opensNativePicker\(found\)/);
    const days = code('app/ui/DaysSheet.tsx');
    expect(days.indexOf('className="days-quick"')).toBeGreaterThan(-1);
    expect(days.indexOf('className="days-quick"')).toBeLessThan(days.indexOf('<DateRangeFields'));
  });

  // Item 10: a related screen is a row with a chevron, an action a button; never an underlined word.
  it('draws links to other screens as chevron rows and figures that open rows without an underline', () => {
    // A step of a Next row (issue #700) is a plain button too.
    expect(code('areas/staff/retail/screen-link.tsx')).toMatch(/action \? 'btn btn-primary' : step \? 'btn' : 'link-row'/);
    for (const sel of [/^\s*\.link-row\s*$/, /^\s*\.figure-link\s*$/]) expect(rulesFor(sel)[0]?.body).toMatch(/text-decoration: none/);
    // ToStock, ToSales, and since issue #798 ToItems and ToUsage.
    expect(code('areas/staff/retail/analytics-ui.tsx').match(/<Link className="figure-link"/g)).toHaveLength(4);
    expect(code('areas/staff/home-cards.tsx')).not.toMatch(/<Link to="[^"]*">Open the/);
  });

  // Item 14: every figure in tabular digits, amounts only through formatMinor, and the key figure at the display size.
  it('draws figures tabular everywhere, formats money in one place, and shows the key figure large', () => {
    expect(rulesFor(/^\s*body\s*$/).map((r) => r.body).join('')).toMatch(/font-variant-numeric: tabular-nums/);
    const value = rulesFor(/^\s*\.key-figure-value\s*$/)[0]?.body ?? '';
    expect(value).toMatch(/font-size: min\(var\(--text-display\), 11cqi\)/);
    expect(value).toMatch(/font-variant-numeric: tabular-nums/);
    for (const file of components.map((f) => relative(SRC, f)).filter((f) => !/mock/.test(f))) {
      expect(code(file).match(/`UGX \$\{|Intl\.NumberFormat\([^)]*currency/)?.[0] ?? null, file).toBeNull();
    }
    for (const screen of ['areas/staff/home-cards.tsx', 'areas/staff/retail/profit.tsx', 'areas/staff/retail/savings.tsx', 'areas/staff/retail/credit-control.tsx']) {
      expect(code(screen), screen).toMatch(/<KeyFigure\b/);
    }
  });

  // Item 15: a help text is one line on screen, the rest behind the info button of the kit's Hint.
  it('draws no help paragraph of more than one sentence, or longer than a line, outside the Hint', () => {
    for (const file of components.map((f) => relative(SRC, f)).filter((f) => f.startsWith('areas/'))) {
      for (const [, text] of code(file).matchAll(/<p className="hint"(?: data-tour="[^"]*")?>([^<>{}]+)<\/p>/g)) {
        const long = (text as string).trim().length > 90 || ((text as string).match(/[.!?](\s|$)/g) ?? []).length > 1;
        expect(long ? `${file}: ${text}` : null).toBeNull();
      }
    }
    expect(rulesFor(/^\s*\.hint-line > \.hint\s*$/)[0]?.body).toMatch(/white-space: nowrap;[\s\S]*text-overflow: ellipsis/);
  });

  // Issue #575: a normal settings screen draws no status colour. A note about a default (returns with no approval limit) is one
  // neutral Hint line, the long explanation behind the Hint's info button, and a link to the returns limit on the approval
  // rules (issue #343).
  it('draws the Retail settings screens without an amber note, and the returns note as a Hint', () => {
    for (const file of ['settings', 'purchasing-settings', 'credit-recognition', 'slow-movers']) {
      // A badge that marks an unsaved change ("Will be switched on") is real status and may stay amber.
      // A class as a string or a template literal, or a tone prop, in amber or a warning tone.
      const amber = /className=(?:"[^"]*|\{`[^`]*)(?:(?:alert|text|note|hint)-warning|amber)|tone=(?:"|\{['"`])(?:warning|amber)/;
      expect(code(`areas/staff/retail/${file}.tsx`).match(amber)?.[0] ?? null, file).toBeNull();
    }
    const note = code('areas/staff/retail/settings.tsx').match(/export function ReturnsThresholdWarning[\s\S]*?\n\}/)?.[0] ?? '';
    expect(note).toMatch(/<Hint>\s*Returns need no second administrator yet\. /);
    expect(note).toMatch(/<Link to="\/staff\/setup\/approvals" hash="rule-retail_sale_return"/);
    expect(note).not.toMatch(/tone=|warning|amber/);
  });

  // Item 3: on a phone the crumb is one back link with no slash before it.
  it('draws no slash before the one crumb a phone shows', () => {
    const nav = code('app/ui/navigation.css');
    const phone = nav.slice(nav.indexOf('.breadcrumbs li:not(.crumb-parent)'));
    expect(phone).toMatch(/\.breadcrumbs li\.crumb-parent::before \{\s*content: none;/);
    expect(nav).toMatch(/\.breadcrumbs li \+ li::before/);
    expect(nav).not.toMatch(/\.breadcrumbs li::before/);
  });
});

// Rule 26 (issue #688): a picker that chooses a record (a category, a unit, a supplier, a customer, a brand, a pack, a branch)
// is the shared PickerWithAdd (or its hook useAddInPlace), whose list ends with "+ Add a <thing>". A hand-built <select> over a
// list of those records fails here, unless it is listed below with the reason it stays as it is. The list is read off the name
// of the list the options map, so a select of records under another name is for review to catch.
// JUSTIFICATION-A3: issue #688 asks for this guard; it reuses runtimeSelects of rule 25 below rather than a second parser.
const RECORD_LIST = /categor|unit|supplier|customer|buyer|brand|pack|branch|places/i;
// The exemptions, each with its reason (the issue asks for a list with reasons; JUSTIFICATION-A3: one entry per picker found).
const BRANCH = 'a branch is set up on the Branches screen with its own checks, never in the middle of this form';
const ITEM_PACK = "an item's pack needs its size, use and price, so it is added on the item's page, whose pack form adds a unit in place";
const ADD_IN_PLACE_EXEMPT: Record<string, string> = {
  'areas/staff/retail/customer-payment.tsx branches': BRANCH,
  'areas/staff/retail/purchasing-ui.tsx branches': BRANCH,
  'areas/staff/retail/return-new.tsx branches.filter((b) => b.stocks_goods !== false)': BRANCH,
  // Issue #728: Quick add's Where became AddsTo, the shop beside How many with Change, shared with Add an item.
  'areas/staff/branch-picker.tsx places': `Where holds only the branches this person may add stock at; ${BRANCH}`,
  'areas/staff/retail/catalogue-barcodes.tsx packs': ITEM_PACK,
  'areas/staff/retail/goods-receive.tsx line.packs': ITEM_PACK,
  'areas/staff/retail/purchase-order-form.tsx line.packs': ITEM_PACK,
  'areas/staff/retail/unit-usual-pack.tsx choices': 'It holds sits in the Usual pack sheet of the Units page, so a second sheet is not opened over it; with no unit to hold it adds one in place',
  'areas/staff/retail/new-item-packs.tsx choices': 'the levels of the ladder being typed on this form (issue #699), whose packages are added right above it',
  'areas/staff/retail/price-lists.tsx units': "the item's own unit and its packs, not the list of units; a pack is added on the item's page",
  'areas/staff/retail/sale.tsx (customers.data ?? [])': 'the credit buyer already adds a buyer in place with a name and a phone, saved with the sale and kept in the draft; moves onto PickerWithAdd next',
  'areas/staff/retail/sale.tsx offlineCustomers': 'the offline sale reads the customers kept on the phone, with those added on it offline (issue #1055); a typed buyer is kept as a new customer by its own button under the name',
};

// A list under a plain name (choices, options, rows) is a record list too in a file that works with records (review of #691:
// the pack form's unit select mapped `choices`).
const PLAIN_LIST = /^\(?(?:choices|options|rows|list|items)\b/;
const RECORD_TYPES = /\btype (?:Unit|Supplier|Customer|Category|Branch)\b|: (?:Unit|Supplier|Customer|Category)\[\]/;

/** The hand-built record pickers of `source`, as `list` (the list the options map). */
export function recordSelects(source: string): string[] {
  const records = RECORD_TYPES.test(source);
  return runtimeSelects(source).map(({ list }) => list).filter((list) => RECORD_LIST.test(list) || (records && PLAIN_LIST.test(list)));
}

describe('design guard, a record picker adds what is missing in place (issue #688)', () => {
  const sources = components.map((f) => relative(SRC, f)).filter((f) => f !== 'app/ui/PickerWithAdd.tsx');

  it('finds a select of records and passes one of something else', () => {
    expect(recordSelects('<select>{suppliers.map((s) => <option />)}</select>')).toEqual(['suppliers']);
    expect(recordSelects('<select>{(customers.data ?? []).map((c) => <option />)}</select>')).toEqual(['(customers.data ?? [])']);
    expect(recordSelects('<select>{periods.map((p) => <option />)}</select>')).toEqual([]);
    expect(recordSelects('<select>{PACKS.map((p) => <option />)}</select>')).toEqual([]);
    expect(recordSelects("import { type Unit } from 'x';\n<select>{choices.map((u) => <option />)}</select>")).toEqual(['choices']);
    expect(recordSelects('<select>{choices.map((c) => <option />)}</select>')).toEqual([]);
  });

  it.each(sources)('%s builds every record picker on PickerWithAdd, or is exempt with a reason', (file) => {
    const found = recordSelects(readFileSync(join(SRC, file), 'utf8')).map((list) => `${file} ${list}`);
    expect(found.filter((key) => !ADD_IN_PLACE_EXEMPT[key])).toEqual([]);
  });

  it('keeps every exemption in use and gives each a reason', () => {
    const all = new Set(sources.flatMap((file) => recordSelects(readFileSync(join(SRC, file), 'utf8')).map((list) => `${file} ${list}`)));
    for (const [key, why] of Object.entries(ADD_IN_PLACE_EXEMPT)) {
      expect(all.has(key) ? key : null, `${key} is exempt but no longer found`).toBe(key);
      expect(why.trim().length, key).toBeGreaterThan(20);
    }
  });
});

// Rule 25 (issue #619): a list a form needs is never a dead end. A <select> whose options are read at run time (a list mapped from
// data or props, not a constant such as METHODS or Object.keys(WORDS)) shows the EmptyChoice when that list is empty, or says
// with an `empty:` comment in the lines just above it why it never is (a filter with its "All", a list the server always fills).
// The comment is read, not blanked, so the reason stays next to the select it excuses.
const CONSTANT_OPTIONS = /^\(*(?:\[|(?:Object\.(?:keys|entries)\()?[A-Z][A-Z0-9_]*\b)/;

/** Each <select> of `source` whose options come from a list read at run time: its line and the list it maps. */
export function runtimeSelects(source: string): { line: number; list: string }[] {
  return [...source.matchAll(/<select\b/g)].flatMap((m) => {
    const body = source.slice(m.index, source.indexOf('</select>', m.index));
    const lists = [...body.matchAll(/\{\s*([^{}]*?)\??\.map\(/g)].map(([, list]) => (list as string).trim()).filter((list) => !CONSTANT_OPTIONS.test(list));
    return lists.length === 0 ? [] : [{ line: source.slice(0, m.index).split('\n').length, list: lists.join(', ') }];
  });
}

/** True when the 12 lines above `line` hold an EmptyChoice or an `empty:` comment, or the 15 below an EmptyChoice (its other branch). */
export function handlesEmpty(source: string, line: number): boolean {
  const lines = source.split('\n');
  const above = lines.slice(Math.max(0, line - 13), line).join('\n');
  const below = lines.slice(line, line + 15).join('\n');
  return /<EmptyChoice\b|\/\/ empty: \S|\{\/\* empty: \S/.test(above) || /<EmptyChoice\b/.test(below);
}

describe('design guard, an empty list is never a dead end (issue #619)', () => {
  const sources = components.map((f) => relative(SRC, f));

  it('finds the selects of run-time lists, and passes a constant list or one handled', () => {
    expect(runtimeSelects('<select>{METHODS.map((m) => <option />)}</select>')).toEqual([]);
    expect(runtimeSelects('<select>{(Object.keys(WORDS) as W[]).map((m) => <option />)}</select>')).toEqual([]);
    expect(runtimeSelects('<select>\n{(units.data ?? []).map((u) => <option />)}</select>')).toEqual([{ line: 1, list: '(units.data ?? [])' }]);
    expect(runtimeSelects('<select>{lists.data?.map((u) => <option />)}</select>')).toEqual([{ line: 1, list: 'lists.data' }]);
    expect(handlesEmpty('x\n<select>', 2)).toBe(false);
    expect(handlesEmpty('{units.length === 0 ? <EmptyChoice id="u" /> : (\n<select>', 2)).toBe(true);
    expect(handlesEmpty('// empty: a filter, "All" is always there\n<select>', 2)).toBe(true);
  });

  // The lending forms' SelectField draws the EmptyChoice itself when given `empty`: one of a run-time list must pass it.
  it.each(sources)('%s passes `empty` to every SelectField of a run-time list', (file) => {
    const source = readFileSync(join(SRC, file), 'utf8');
    const missing = [...source.matchAll(/<SelectField\b[\s\S]*?\/>/g)]
      .map(([tag]) => tag as string)
      .filter((tag) => /options=\{\s*\(?[a-z]/.test(tag) && !/\bempty=/.test(tag) && !/\/\* empty: \S/.test(tag))
      .map((tag) => `${file}: ${tag.slice(0, 80)}`);
    expect(missing).toEqual([]);
  });

  it.each(sources)('%s shows the EmptyChoice for every select of a run-time list, or says why it is never empty', (file) => {
    const source = readFileSync(join(SRC, file), 'utf8');
    const missing = runtimeSelects(source).filter(({ line }) => !handlesEmpty(source, line)).map(({ line, list }) => `${file}:${line} maps ${list}`);
    expect(missing).toEqual([]);
  });
});

// Issue #680: a retail column or label says Selling price or Buying price, never a bare Price or Cost ("Average cost" is a retired
// word of the glossary guard): a table header, a card row's span, a term, a form label, a card heading, or a label prop (Stat,
// KeyFigureRow, Field). JUSTIFICATION-A3: the issue asks for this design-guard test; it is one regex and its fixtures.
const BARE_PRICE_LABEL = /<(th|span|dt|label|h[2-4]|strong)\b[^>]*>\s*(?:\{\s*['"`])?(?:Price|Cost)(?:['"`]\s*\})?\s*<\/\1>|\blabel=(?:\{\s*)?['"`](?:Price|Cost)['"`]/;

describe('design guard, no bare Price or Cost label on a retail screen (issue #680)', () => {
  it('finds a bare column, row label or label prop, and passes the plain words', () => {
    const bare = ['<th className="num">Price</th>', "<th>{'Cost'}</th>", '<span>Cost</span>', '<dt>Price</dt>', '<label htmlFor="p">Price</label>', '<h3 className="cat-title">Cost</h3>', '<strong>Price</strong>', '<Stat label="Price" />', "<KeyFigureRow label={'Cost'} />"];
    expect(bare.filter((s) => !BARE_PRICE_LABEL.test(s))).toEqual([]);
    const plain = ['<th className="num">Selling price</th>', '<th>Price list</th>', '<span>At buying price</span>', '<h2>Price history</h2>', '<label htmlFor="p">Selling price</label>', '<Stat label="Price lists" />'];
    expect(plain.filter((s) => BARE_PRICE_LABEL.test(s))).toEqual([]);
  });

  it.each([...files(join(SRC, 'areas/staff/retail'), /\.tsx$/), ...files(join(SRC, 'offline'), /\.tsx$/)].map((f) => relative(SRC, f)))('%s has no bare Price or Cost label', (file) => {
    expect(code(file).match(BARE_PRICE_LABEL)?.[0] ?? null).toBeNull();
  });
});

// Issue #825: every button is a 48 by 48px target on a phone and as wide as its label on a laptop (buttons.css), which
// layout/buttons.layout.test.ts measures on the daily screens. A class named as a tap target (.btn, .btn-*, .chip, .pill and
// *-btn, *-button, *-chip, *-pill, *-clear, *-close, *-toggle) is listed here once it has been checked against those sizes, so a
// new one fails until it is; and no rule of a listed class may make its target smaller than --tap. JUSTIFICATION-A3: the issue
// asks for this design-guard rule.
const BUTTON_CLASS = /\.((?:btn(?:-[a-z0-9]+)*)|chip|pill|(?:[a-z0-9-]+-(?:btn|button|chip|pill|clear|close|toggle)))(?![\w-])/g;
// Named like a target but drawn as a picture inside one, never tapped on its own: listed with why, and not held to --tap.
const NOT_TARGETS: Record<string, string> = {
  'icon-chip': 'the icon tile inside a Tile or a landing card, whose whole card is the target',
  'swatch-chip': 'a colour sample on the style page',
};
const BUTTON_CLASSES: Record<string, string> = {
  'count-chip': 'a part of a list with its count (#1502), --tap tall',
  'find-chip': 'a category filter of My stock and Items, --tap tall',
  'lh-chip': 'a filter of a phone list header (#1395), --tap tall; the chip drawn in it is lower',
  'rc-chip': 'a range of the shop charts, --tap tall since #825',
  'shop-chip': 'a shop of the sales reports (#975), --tap tall and wide; on a laptop a row of the shop rail, as wide as the rail',
  'sb-clear': 'the Clear of a SearchBox, 48 by 48px since #825',
  'sheet-close': 'the Close of a Sheet, 48px square',
  'whats-new-close': 'the Close of the line about what is new on Home (issue #1623), 48px square',
  'side-menu-close': 'the Close of the phone menu, a plain button',
  'tour-close': 'the Close of a tour step, 48px wide',
  btn: 'a link drawn as a button; the base rule of buttons.css',
  'btn-block': 'full width on a phone, its label wide on a laptop',
  'btn-brand': 'the primary fill in the tenant colour',
  'btn-danger': 'destroys or refuses',
  'btn-ghost': 'a quiet action, still a 48px target',
  'btn-icon': 'sizes the icon inside, never the target',
  'btn-lg': 'taller than --tap',
  'btn-primary': 'the one main action',
  'btn-sm': 'smaller text and padding, still 48 by 48px',
  'busy-button': 'keeps its width while busy',
  'help-tip-button': 'a 48px question mark',
  'iv-drill-btn': 'an insights drill down, --tap tall',
  'iv-tip-btn': 'an insights tip, 48 by 48px',
  'iv-value-btn': 'an insights figure that opens its rows, --tap tall',
  'menu-button': 'the phone menu, 48px wide',
  'photo-chip': 'a size or a colour of Sell by picture and an item page (#1196), --tap tall and wide',
  'photo-viewer-close': 'the Close of the full-screen photo viewer (#1196), 48px square',
  'refresh-button': 'the staff bar Refresh, a plain button',
  'sync-button': 'the staff bar sync indicator, 48 by 48px',
  'top-menu-button': 'the staff bar account menu, 48px wide',
};
// A size of a target (width, height, inline-size, block-size, with or without min- or max-) and its value.
// JUSTIFICATION-A3: review of #833 found the one regex missed max-*, logical sizes, var() and calc(); this replaces it.
const SIZE_DECL = /^\s*(?:(?:min|max)-)?(?:height|width|inline-size|block-size)\s*:\s*(.+?)\s*(?:!important)?\s*$/;
// Every token of theme.css (its first value), so a var() is read as the size it stands for, through other tokens and rem.
const TOKENS = new Map<string, string>();
for (const [, name, value] of code('app/theme.css').matchAll(/(--[\w-]+):\s*([^;]+);/g)) if (!TOKENS.has(name as string)) TOKENS.set(name as string, (value as string).trim());
// The classes of targets that are not named as buttons: the staff top bar's Search and Ask, the Hint's info button, the rows
// and headers that open something, the category picker, the theme menu. A rule ending on one is held to --tap as well.
const TARGET_CLASSES = ['find-open', 'help-open', 'hint-more', 'list-row', 'link-row', 'cat-head', 'cp-trigger', 'theme-menu-item', 'lh-filter'];

/** The px a size stands for (px, rem or em at 16px, zero, a token), 'part' for a percentage, or null when the guard cannot tell. */
function pxOf(value: string, depth = 0): number | 'part' | null {
  const v = value.trim();
  if (/^\d*\.?\d+%$/.test(v)) return 'part';
  if (v === '0') return 0;
  const px = /^(\d*\.?\d+)px$/.exec(v)?.[1];
  if (px !== undefined) return Number(px);
  const em = /^(\d*\.?\d+)r?em$/.exec(v)?.[1];
  if (em !== undefined) return Number(em) * 16;
  const token = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  if (token && depth < 8) {
    const held = TOKENS.get(token);
    if (held === undefined) return null;
    // A token made from --tap and more (the tab bar's height) is at least the target.
    if (/^calc\(/.test(held) && /var\(--tap\)\s*\+/.test(held)) return 48;
    return pxOf(held, depth + 1);
  }
  return null;
}

/** The arguments of a CSS function call, split at its own commas. */
const argsOf = (call: string) => call.slice(call.indexOf('(') + 1, call.lastIndexOf(')')).split(/,(?![^(]*\))/).map((a) => a.trim());

/**
 * True when a size value can be under the 48px target: a length or token under 48px; a min() with any argument under 48px or
 * one the guard cannot read; a max() with no argument of 48px or more; a clamp() whose floor is under 48px; a calc() without
 * --tap. A min() or max() against 100% reads its other arguments. Words such as auto, none, fit-content or 100% pass.
 */
function underTap(value: string): boolean {
  const v = value.trim();
  if (/^min\(/.test(v)) return argsOf(v).map((a) => pxOf(a)).some((n) => n === null || (typeof n === 'number' && n < 48));
  if (/^max\(/.test(v)) return !argsOf(v).map((a) => pxOf(a)).some((n) => n === 'part' || (typeof n === 'number' && n >= 48));
  if (/^clamp\(/.test(v)) { const floor = pxOf(argsOf(v)[0] ?? ''); return !(typeof floor === 'number' && floor >= 48); }
  if (/^calc\(/.test(v)) return !/var\(--tap\)/.test(v);
  const n = pxOf(v);
  if (n === 'part') return false;
  if (n === null) return /^var\(/.test(v);
  return n < 48;
}

/** True when the last part of a selector is a target: a listed button class, a target class, or a button element. */
function namesTarget(selector: string): boolean {
  const last = selector.split(/\s+|>|\+|~/).filter(Boolean).pop() ?? '';
  if (/::/.test(last)) return false;
  return [...last.matchAll(BUTTON_CLASS)].some(([, c]) => (c as string) in BUTTON_CLASSES)
    || TARGET_CLASSES.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(last))
    || /^button(?![\w-])/.test(last);
}

/** The button classes a stylesheet's selectors name. */
const buttonClassesIn = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap(([, sel]) => [...(sel as string).matchAll(BUTTON_CLASS)].map(([, c]) => c as string)));

// JUSTIFICATION-A3: the third review of #833 asks for a guard over the order of every sheet's actions; no reader of JSX props exists.
const PRIMARY_CLASS = /\b(?:rt-primary|btn-primary|btn-brand|btn-danger)\b/;

/**
 * What is wrong with the order of each sheet's actions in `source`: the `actions={...}` of every `<Sheet>` (up to its `</Sheet>`
 * or the end of a self-closed tag), its button tags in order (button, BusyButton, a Link drawn as a button), and of two or more
 * the one with a primary class must be the last. A sheet of one button may have any.
 */
function sheetActionProblems(source: string): string[] {
  return [...source.matchAll(/<Sheet\b/g)].flatMap((m) => {
    const rest = source.slice(m.index);
    const start = rest.indexOf('actions={');
    const end = rest.indexOf('</Sheet>');
    if (start < 0 || (end >= 0 && start > end)) return [];
    let depth = 0;
    let i = start + 'actions='.length;
    for (; i < rest.length; i++) {
      if (rest[i] === '{') depth++;
      else if (rest[i] === '}' && --depth === 0) break;
    }
    const actions = rest.slice(start, i);
    // Each button tag's attributes run to the first > outside braces, so an onClick={() => ...} does not end them.
    const tags = [...actions.matchAll(/<(?:button|BusyButton|Link)\b/g)].map((t) => {
      let braces = 0;
      let j = (t.index ?? 0) + t[0].length;
      for (; j < actions.length && !(actions[j] === '>' && braces === 0); j++) braces += actions[j] === '{' ? 1 : actions[j] === '}' ? -1 : 0;
      return actions.slice(t.index, j).match(PRIMARY_CLASS)?.[0] ?? 'plain';
    });
    if (tags.length < 2) return [];
    const primaries = tags.filter((t) => t !== 'plain').length;
    if (primaries === 0) return [`no primary among ${tags.length} buttons`];
    return primaries === 1 && tags.at(-1) !== 'plain' ? [] : [`the primary is not last: ${tags.join(', ')}`];
  });
}

/**
 * The ::before and ::after rules that would widen a tap area with an invisible box (reviews of #931): one sized to the target
 * token; one placed out past its element by a negative offset or margin; one given a target's height or width (44px, or
 * 2.75rem or em, or more); or one grown by a transform (scale or translate).
 */
function tapOverlays(css: string): string[] {
  const pseudo = /::?(before|after)\b/;
  // A negative length is a minus right against its number (`-12px`), not the minus of a calc() (`100% - 22px`).
  const outward = /(?:^|[;\s{])(?:inset(?:-[a-z-]+)?|top|right|bottom|left|margin(?:-[a-z-]+)?)\s*:(?:[^;]*\s)?-[\d.]/;
  const bigBox = /(?:^|[;\s{])(?:min-|max-)?(?:height|width|block-size|inline-size)\s*:\s*(?:(?:4[4-9]|[5-9]\d|\d{3,})(?:\.\d+)?px|(?:2\.7[5-9]|2\.[89]\d*|[3-9](?:\.\d+)?|\d{2,}(?:\.\d+)?)r?em)/;
  // A transform that enlarges (a scale above 1); a translate that centres a chevron, or a scale under 1, widens nothing.
  const grown = /(?:^|[;\s{])transform\s*:[^;]*\bscale[XY]?\(\s*(?:1\.\d*[1-9]|[2-9]|\d{2,})/;
  return rulesOf(css)
    .filter(({ selectors, body }) => selectors.some((s) => pseudo.test(s)) && (/var\(--tap\)/.test(body) || outward.test(body) || bigBox.test(body) || grown.test(body)))
    .map(({ selectors }) => selectors.join(', '));
}

/** The rules of `css` whose selector ends on a target (the target itself, not an icon inside it) and can shrink it. */
function shrinkingButtons(css: string): string[] {
  return rulesOf(css).flatMap(({ selectors, body }) => {
    const targets = selectors.filter(namesTarget);
    return targets.length > 0 && body.split(';').some((decl) => underTap(SIZE_DECL.exec(decl)?.[1] ?? 'auto')) ? targets : [];
  });
}

describe('design guard, every button class keeps the 48px target (issue #825)', () => {
  it('finds a button class and a size under the target, and passes the target and an icon inside', () => {
    expect([...buttonClassesIn('.btn-tiny:hover { color: red; } .save-btn, .x-button > svg { width: 20px; }')].sort()).toEqual(['btn-tiny', 'save-btn', 'x-button']);
    expect(shrinkingButtons('.btn-sm { min-height: 36px; }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { height: 2rem; }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.bar .btn-ghost { min-width: 0; }')).toEqual(['.bar .btn-ghost']);
    expect(shrinkingButtons('.btn-sm { min-height: var(--tap); padding: 6px 12px; }')).toEqual([]);
    expect(shrinkingButtons('.btn-icon svg { width: 20px; height: 20px; }')).toEqual([]);
    expect(shrinkingButtons('.btn-lg { min-height: 52px; }')).toEqual([]);
    // The bypasses the review of #833 found: a maximum, a logical size, a small token and a sum the guard cannot work out.
    expect(shrinkingButtons('.btn-sm { max-height: 36px; }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { block-size: 40px; }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { min-inline-size: 2em; }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { min-height: var(--space-6); }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { height: calc(2rem + 4px); }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.rc-chip { min-height: 40px; }')).toEqual(['.rc-chip']);
    expect(shrinkingButtons('.btn-sm { height: calc(var(--tap) + 4px); max-width: min(100%, var(--button-max)); }')).toEqual([]);
    // The second review of #833: a token through another token, a rem token, a min() against 100%, an element and the top bar.
    expect(shrinkingButtons('.btn-sm { min-height: var(--tap-gap); }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { min-height: var(--text-xl); }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.btn-sm { min-height: min(100%, 20px); }')).toEqual(['.btn-sm']);
    expect(shrinkingButtons('.foo button { height: 32px; }')).toEqual(['.foo button']);
    expect(shrinkingButtons('.staff-bar-top .find-open, .help-open:hover { min-width: 40px; }')).toEqual(['.staff-bar-top .find-open', '.help-open:hover']);
    expect(shrinkingButtons('.btn-sm { min-width: min(100%, var(--button-min-wide)); } .foo button svg { width: 20px; }')).toEqual([]);
    expect([...buttonClassesIn('.chip, .x-pill, .y-clear, .z-close, .w-toggle { color: red; }')].sort()).toEqual(['chip', 'w-toggle', 'x-pill', 'y-clear', 'z-close']);
  });

  it('lists every button class a stylesheet names, with what it is', () => {
    const named = new Set(allStylesheets.flatMap((f) => [...buttonClassesIn(readFileSync(f, 'utf8'))]));
    const unlisted = [...named].filter((c) => !(c in BUTTON_CLASSES) && !(c in NOT_TARGETS));
    expect(unlisted, 'a new button class: check it is 48 by 48px on a phone and as wide as its label on a laptop, then list it').toEqual([]);
    expect([...Object.keys(BUTTON_CLASSES), ...Object.keys(NOT_TARGETS)].filter((c) => !named.has(c)), 'a listed class no stylesheet names any more').toEqual([]);
  });

  // One float moves nothing: the heading of a settings card, a legend at full width, which only a float takes off the card's top edge
  // (issue #1412). That one rule of settings.css and no other: not a longer selector, a list of them, or another width or float in it.
  const withoutLegendFloat = (css: string) =>
    css.replace(/((?:^|[{}])\s*\.settings-page fieldset > legend\s*\{)\s*float: left;\s*width: 100%;(?![^}]*(?<![\w-])(?:float|width)\s*:)/g, '$1');
  it('lets the legend of a settings card float, and no rule near it', () => {
    const body = '{ float: left; width: 100%; margin: 0; }';
    expect(withoutLegendFloat(`a {}\n.settings-page fieldset > legend ${body}`)).not.toContain('float');
    for (const rule of [`.x .rc-legend ${body}`, `.action-bar legend ${body}`, `.b, .settings-page fieldset > legend ${body}`, `.settings-page fieldset > legend, .b ${body}`, `.x .settings-page fieldset > legend ${body}`,
      '.settings-page fieldset > legend { float: left; width: 100%; width: 30%; }', '.settings-page fieldset > legend { float: left; width: 30%; }']) {
      expect(withoutLegendFloat(rule), rule).toContain('float');
    }
  });

  // Review of #833: the ActionBar and the sheet's buttons are seen in the order of the page, so the Tab order matches (WCAG 2.4.3).
  // What is seen matches the Tab order (WCAG 2.4.3): no stylesheet moves a box away from its place in the page, and no component
  // does so in an inline style. A grid placement is allowed in general layout, but never on the ActionBar, a sheet's foot or a
  // button in them.
  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s never reorders what it draws', (file) => {
    const css = withoutLegendFloat(code(file));
    expect(css.match(/row-reverse|column-reverse|(?<![\w-])order\s*:|direction\s*:\s*rtl|grid-auto-flow\s*:[^;]*dense|(?<![\w-])float\s*:\s*(?:left|right|inline-start|inline-end)/)?.[0] ?? null).toBeNull();
    const bars = rulesOf(css).filter(({ selectors }) => selectors.some((s) => /\.(?:action-bar|sheet-actions)(?![\w-])/.test(s)));
    expect(bars.filter(({ body }) => /grid-(?:column|row|area)\s*:/.test(body)).map(({ selectors }) => selectors.join(', '))).toEqual([]);
  });

  it.each(components.map((f) => relative(SRC, f)))('%s never reorders what it draws in an inline style', (file) => {
    expect(code(file).match(/flexDirection:\s*['"`](?:row|column)-reverse|(?<![\w-])order:\s*[-\d'"`]|direction:\s*['"`]rtl|float:\s*['"`]/)?.[0] ?? null).toBeNull();
  });

  // The Sheet contract (issue #825): of the buttons in a sheet's actions, one is the primary, named by its class, and it is the last.
  it('finds the buttons of a sheet in order, and a primary that is not last', () => {
    expect(sheetActionProblems('<Sheet open actions={<><button className="btn-primary">Save</button><button>Cancel</button></>}>')).toEqual(['the primary is not last: btn-primary, plain']);
    expect(sheetActionProblems('<Sheet open actions={<><button>A</button><button>B</button></>}>')).toEqual(['no primary among 2 buttons']);
    expect(sheetActionProblems('<Sheet open actions={<>{x && <BusyButton type="button">Remove</BusyButton>}<BusyButton className="rt-primary">Save</BusyButton></>}>')).toEqual([]);
    expect(sheetActionProblems('<Sheet open actions={<button className="rt-primary">Done</button>}>')).toEqual([]);
    // A class after an arrow function handler is still read (the fourth review of #833).
    expect(sheetActionProblems('<Sheet open actions={<><button onClick={() => go()} className="btn-primary">Go</button><button onClick={() => x > 1}>No</button></>}>')).toEqual(['the primary is not last: btn-primary, plain']);
    expect(sheetActionProblems('<Sheet open actions={<><button onClick={() => no()}>No</button><BusyButton onClick={() => go()} className="rt-primary">Go</BusyButton></>}>')).toEqual([]);
  });

  it.each(components.filter((f) => /<Sheet\b/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f)))('%s puts the primary button of every sheet last', (file) => {
    expect(sheetActionProblems(code(file))).toEqual([]);
  });

  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s never makes a button smaller than the target', (file) => {
    expect(shrinkingButtons(code(file))).toEqual([]);
  });

  // Review of #931 (issue #336): a target gets its size in the layout, never from an invisible ::before or ::after box sized to
  // the target, which reaches over the button or link beside it. A pseudo element may draw (a chevron), not widen the tap area.
  it.each(allStylesheets.map((f) => relative(SRC, f)))('%s gives no ::before or ::after the size of a tap target', (file) => {
    expect(tapOverlays(code(file))).toEqual([]);
  });

  it('finds a tap overlay however it is written', () => {
    expect(tapOverlays('.a::before { position: absolute; height: var(--tap); }')).toHaveLength(1);
    expect(tapOverlays('.a::after { content: ""; position: absolute; inset: -12px; }')).toHaveLength(1);
    expect(tapOverlays('.a::before { position: absolute; top: -14px; bottom: -14px; }')).toHaveLength(1);
    expect(tapOverlays('.a:before { min-height: 48px; }')).toHaveLength(1);
    expect(tapOverlays('.a::before { min-height: 3rem; }')).toHaveLength(1);
    expect(tapOverlays('.a::after { height: 2.75em; }')).toHaveLength(1);
    expect(tapOverlays('.a::before { content: ""; position: absolute; inset: 0; transform: scale(2.4); }')).toHaveLength(1);
    expect(tapOverlays('.a::before { position: absolute; inset: 0; transform: scale(1.5); }')).toHaveLength(1);
    expect(tapOverlays('.a::after { margin: -14px; position: absolute; }')).toHaveLength(1);
    expect(tapOverlays('.a::after { margin-block: -10px 0; }')).toHaveLength(1);
    // A chevron drawn by a pseudo element, a chevron centred by a translate, a highlight that grows in from a smaller scale and
    // a line that ends short of its box (a calc() with a minus) are not overlays.
    expect(tapOverlays('.a::after { content: ""; width: 16px; height: 16px; background: currentColor; }')).toEqual([]);
    expect(tapOverlays('.a::after { position: absolute; top: 50%; width: 8px; height: 8px; transform: translateY(-70%) rotate(45deg); }')).toEqual([]);
    expect(tapOverlays('.a::before { position: absolute; inset: 0; transform: scaleX(0.6); }')).toEqual([]);
    expect(tapOverlays('.a::before { position: absolute; bottom: calc(100% - 22px); }')).toEqual([]);
  });

  it('keeps the sizes on the tokens: 48px, 8px apart, at most --button-max wide from 1024px', () => {
    const theme = code('app/theme.css');
    expect(theme).toMatch(/--tap:\s*48px/);
    expect(theme).toMatch(/--tap-gap:\s*var\(--space-2\)/);
    expect(theme).toMatch(/--button-max:\s*[\d.]+rem/);
    const base = rulesOf(code('app/ui/buttons.css')).find(({ selectors }) => selectors.includes('button') && selectors.includes('.btn'));
    expect(base?.body).toMatch(/min-width:\s*var\(--tap\)/);
    expect(base?.body).toMatch(/min-height:\s*var\(--tap\)/);
    for (const file of ['app/ui/buttons.css', 'app/ui/forms.css', 'app/ui/retail.css']) {
      expect(code(file), file).toMatch(/@media \(min-width: 1024px\)[\s\S]*?max-width:\s*min\(100%,\s*var\(--button-max\)\)/);
    }
  });
});

// Rule 27 (issue #1008, ADR-138): a drop-down that chooses from data is the shared picker (ItemCombobox, ADR-135 and ADR-136):
// every entry A to Z on open, typing filters. So a NEW <select> over a run-time list, a <datalist>, a SelectField over a run-time
// list or a hand-built role="combobox" fails here. The offenders that existed when the rule was made are named below, each with the
// area (the pull request of issue #1008) that converts it; the list may only shrink: a file that no longer has its offender must
// leave it, and a converted screen cannot come back. A fixed list of 7 or fewer (a constant, a status, a method) is not data and is
// not found at all. A run-time list that is short and fixed by the server or the screen is named under FIXED_RUN_TIME with why.
// JUSTIFICATION-A3: issue #1008 asks for this guard; it reuses runtimeSelects of rule 25 for the parsing.
export const PICKER_ALLOWLIST: Record<string, string> = {
  // Area 1, record pickers (customer, unit, supplier, category, party): the shared PickerWithAdd and the hand-built category list.
  'app/ui/PickerWithAdd.tsx select list': 'records',
  'areas/staff/retail/category-picker.tsx combobox': 'records',
  'areas/staff/retail/category-picker.tsx combobox #2': 'records',
  'areas/staff/retail/category-picker.tsx listbox': 'records',
  'areas/staff/retail/suppliers.tsx datalist': 'records',
  'areas/staff/imports/run.tsx datalist': 'records',
  // Area 2, branches and shops.
  'areas/staff/branch-picker.tsx select places': 'branches',
  'areas/staff/branch-picker.tsx select BranchOptions': 'branches',
  'areas/staff/top-bar.tsx select BranchOptions': 'branches',
  'areas/staff/retail/customer-payment.tsx select branches': 'branches',
  'areas/staff/retail/purchasing-ui.tsx select branches': 'branches',
  'areas/staff/retail/return-new.tsx select branches.filter((b) => b.stocks_goods !== false)': 'branches',
  'areas/staff/retail/return-new.tsx select tills': 'branches',
  'areas/staff/retail/item-page.tsx select shops': 'branches',
  'areas/staff/retail/change-item.tsx select shops': 'branches',
  'areas/staff/retail/transfer.tsx select destinations': 'branches',
  'areas/staff/lending/member-form.tsx SelectField allowed.map((b) => ({ value: b.id ?? \'\', label: branchLabel(': 'branches',
  // Area 3, packs and units of an item.
  'areas/staff/retail/goods-receive.tsx select line.packs': 'packs',
  'areas/staff/retail/purchase-order-form.tsx select line.packs': 'packs',
  'areas/staff/retail/catalogue-barcodes.tsx select packs': 'packs',
  'areas/staff/retail/price-lists.tsx select units': 'packs',
  'areas/staff/retail/unit-usual-pack.tsx select choices': 'packs',
  'areas/staff/retail/new-item-packs.tsx select choices': 'packs',
  'areas/staff/retail/new-item-packs.tsx select holdable(rows, row)': 'packs',
  'areas/staff/retail/package-ladder.tsx select rungs': 'packs',
  'areas/staff/retail/catalogue-lists.tsx select singles': 'packs',
  // Area 4, sales, buyers, price lists and the item filters of the retail reports.
  'areas/staff/retail/sale.tsx select offlineCustomers': 'sales',
  'areas/staff/retail/sale.tsx select (customers.data ?? [])': 'sales',
  'areas/staff/retail/sales.tsx select (products.data ?? [])': 'sales',
  'areas/staff/retail/customer-groups.tsx select choosable': 'sales',
  'areas/staff/retail/customer-groups.tsx select (lists.data ?? []).filter((l) => l.active)': 'sales',
  'areas/staff/retail/buyer-pricing.tsx select groupChoices': 'sales',
  'areas/staff/retail/buyer-pricing.tsx select listChoices': 'sales',
  'areas/staff/retail/advances.tsx select owing': 'sales',
  'areas/staff/retail/usage-history.tsx select (products.data ?? [])': 'sales',
  // Area 5, lending products and officers.
  'areas/staff/insights/page.tsx select products': 'lending',
  'areas/staff/insights/page.tsx select officers': 'lending',
  'areas/staff/lending/application-form.tsx SelectField (products.data ?? []).map((p) => ({ value: p.id ?? \'\', label': 'lending',
  'areas/staff/lending/existing-loans.tsx SelectField (products.data ?? []).map((p) => ({ value: p.id ?? \'\', label': 'lending',
  'areas/staff/lending/existing-loans-import.tsx select (products.data ?? [])': 'lending',
  'areas/staff/lending/investment-new.tsx select active': 'lending',
  'areas/staff/lending/member-savings.tsx select active': 'lending',
};

/** Why a run-time list is not data a person searches (a short list the screen or the server fixes). */
export const FIXED_RUN_TIME: Record<string, string> = {
  'areas/staff/lending/form-fields.tsx select options': 'the SelectField wrapper: its callers are guarded one by one as SelectField keys',
  'areas/staff/lending/collateral-page.tsx SelectField options.map((o) => ({ value: o, label: EVENT_WORDS[o] }))': 'the few events a piece of collateral can have, fixed by its state',
  'areas/staff/retail/analytics-ui.tsx select options': 'Choice: every caller passes a fixed list of rows to show, a target or a grouping',
  'areas/staff/reports/page.tsx select p.values': 'a report parameter that is an enum: the values come with the report, 7 or fewer',
  'areas/staff/reports/page.tsx select entry.formats': 'the file types of a report: PDF, CSV and the like',
  'areas/staff/two-step/page.tsx select graceChoices(choice.graceDays)': 'a fixed set of days to set up two-step sign in',
  'areas/staff/retail/item-by-shop.tsx Choice figures': 'the fixed FIGURES list, less the money and stock figures the user may not see',
};

/** The expression of the first `options={...}` of `tag`, braces balanced; '' when there is none. */
function optionsExpr(tag: string): string {
  const at = tag.search(/\boptions=\{/);
  if (at < 0) return '';
  const open = tag.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < tag.length; i++) {
    if (tag[i] === '{') depth++;
    else if (tag[i] === '}' && --depth === 0) return tag.slice(open + 1, i).trim();
  }
  return '';
}

/** The tags of `source` that start `<name` (SelectField, Choice), each to its own closing `/>`, braces balanced so a `/>` inside a prop does not end it. */
function tagsOf(source: string, name: string): string[] {
  return [...source.matchAll(new RegExp(`<${name}\\b`, 'g'))].map((m) => {
    let depth = 0;
    for (let i = m.index; i < source.length; i++) {
      const c = source[i];
      // A quoted prop (label="Qty > 0") is skipped whole at the top of the tag.
      if (depth === 0 && (c === '"' || c === "'")) { i = source.indexOf(c, i + 1); if (i < 0) break; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (depth === 0 && c === '/' && source[i + 1] === '>') return source.slice(m.index, i + 2);
      else if (depth === 0 && c === '>' && source[i - 1] !== '=') return source.slice(m.index, i + 1);
    }
    return source.slice(m.index);
  });
}

/** Every select of `source`: its opening tag alone when it is self-closing, else the text up to its closing tag. */
const selectBodies = (source: string) => tagsOf(source, 'select').map((tag, i) => {
  if (/\/>$/.test(tag)) return tag;
  const start = [...source.matchAll(/<select\b/g)][i]?.index ?? 0;
  const end = source.indexOf('</select>', start);
  return source.slice(start, end < 0 ? source.length : end);
});

/** An options expression that reads data: a lowercase name or call, or an array literal that spreads or maps one. */
const readsData = (expr: string) => (/^\[/.test(expr) ? /\.\.\.[a-z]|\b[a-z]\w*(?:\.\w+)*\??\.map\(/.test(expr) : expr !== '' && !CONSTANT_OPTIONS.test(expr) && /^\(?[a-z(]/.test(expr));

/** Every drop-down of `source` that chooses from data, as a key: `select <list>`, `datalist`, `SelectField <options>`, `Choice <options>` or `combobox`. */
export function dataPickers(source: string): string[] {
  const selects = runtimeSelects(source).map(({ list }) => `select ${list}`);
  // The branch choices are options a component draws (BranchOptions), so the list is not in the select itself.
  // Any capitalised component inside a select draws its options (BranchOptions, CustomerOptions), so each is a data source by name.
  const branches = selectBodies(source).flatMap((body) => [...body.slice(1).matchAll(/<([A-Z]\w*)\b/g)].map(([, name]) => `select ${name}`));
  const datalists = [...source.matchAll(/<datalist\b/g)].map(() => 'datalist');
  // The two wrappers that draw a select from `options`: each caller is read, so the wrapper itself is not exempt unread.
  const wrapped = (name: string) => tagsOf(source, name)
    .map((tag) => optionsExpr(tag))
    .filter(readsData)
    .map((expr) => `${name} ${expr.replace(/\s+/g, ' ').slice(0, 60)}`);
  // A hand-built combobox or listbox: the role in any of its spellings, or a button that says it opens a listbox.
  const boxes = [
    ...[...source.matchAll(/role=(?:"combobox"|'combobox'|\{\s*['"`]combobox['"`]\s*\})|aria-haspopup=(?:"(?:listbox|true)"|'(?:listbox|true)'|\{\s*(?:['"`](?:listbox|true)['"`]|true)\s*\})/g)].map(() => 'combobox'),
    ...[...source.matchAll(/role=(?:"listbox"|'listbox'|\{\s*['"`]listbox['"`]\s*\})/g)].map(() => 'listbox'),
    // A third-party picker: react-select, or a Listbox or Combobox of Headless UI.
    ...[...source.matchAll(/from ['"](?:react-select[^'"]*|@headlessui\/react)['"]/g)].map(() => 'library picker'),
  ];
  return [...selects, ...branches, ...datalists, ...wrapped('SelectField'), ...wrapped('Choice'), ...boxes];
}

/** The offenders in `found` that no list names: each is a new drop-down over data. */
export const unlisted = (found: string[], ...lists: Record<string, string>[]) => found.filter((key) => !lists.some((list) => key in list));

/** The listed keys `found` no longer holds: each is a converted screen whose line must go. */
export const stale = (found: string[], ...lists: Record<string, string>[]) => lists.flatMap((list) => Object.keys(list)).filter((key) => !found.includes(key));

/** The lines the allowlist holds, exactly: each conversion pull request lowers it, so a builder cannot add a line to pass. */
export const PICKER_ALLOWLIST_CEILING = 42;
/** The lines of FIXED_RUN_TIME: a new fixed list is a reviewed change to this number. */
export const FIXED_RUN_TIME_SIZE = 7;

describe('design guard, one picker for data lists (issue #1008)', () => {
  const sources = components.map((f) => relative(SRC, f)).filter((f) => f !== 'app/ui/ItemCombobox.tsx');
  // A second offender of the same kind in a file is its own key ("... #2"), so a new one beside a listed one is still caught.
  const keysOf = (file: string, source: string) => {
    const seen = new Map<string, number>();
    return dataPickers(source).map((key) => {
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      return `${file} ${key}${n > 1 ? ` #${n}` : ''}`;
    });
  };
  const found = (file: string) => keysOf(file, readFileSync(join(SRC, file), 'utf8'));

  it('finds a select of data, a datalist, a SelectField or Choice of data and a hand-built combobox, and passes fixed lists', () => {
    expect(dataPickers('<select>{products.map((p) => <option />)}</select>')).toEqual(['select products']);
    expect(dataPickers('<select>{STATUSES.map((p) => <option />)}</select>')).toEqual([]);
    expect(dataPickers('<datalist id="x" />')).toEqual(['datalist']);
    expect(dataPickers('<SelectField name="a" options={(products.data ?? []).map((p) => ({ value: p.id }))} />')).toEqual(['SelectField (products.data ?? []).map((p) => ({ value: p.id }))']);
    expect(dataPickers('<SelectField name="a" options={GENDERS} />')).toEqual([]);
    expect(dataPickers('<SelectField name="a" options={[{ value: "", label: "All" }, ...products.map((p) => ({ value: p.id }))]} />').length).toBe(1);
    expect(dataPickers('<SelectField name="a" options={[{ value: "a", label: "A" }]} />')).toEqual([]);
    expect(dataPickers('<SelectField name="a" hint={<Hint />} options={suppliers.map((p) => p)} />')).toEqual(['SelectField suppliers.map((p) => p)']);
    expect(dataPickers('<Choice id="x" options={customers.map((c) => c)} />')).toEqual(['Choice customers.map((c) => c)']);
    expect(dataPickers('<Choice id="x" options={ROWS} />')).toEqual([]);
    expect(dataPickers('<input role="combobox" />')).toEqual(['combobox']);
    expect(dataPickers("<input role={'combobox'} />")).toEqual(['combobox']);
    expect(dataPickers("<button aria-haspopup='listbox' />")).toEqual(['combobox']);
    expect(dataPickers('<select className="x" value={b}>\n  <BranchOptions me={me} />\n</select>')).toEqual(['select BranchOptions']);
    // A self-closing select does not borrow the next select's options, and any capitalised child names its source.
    expect(dataPickers('<select {...p} /><select><CustomerOptions /></select>')).toEqual(['select CustomerOptions']);
    expect(dataPickers('<ul role="listbox" />')).toEqual(['listbox']);
    expect(dataPickers("<button aria-haspopup={true} />")).toEqual(['combobox']);
    expect(dataPickers("import Select from 'react-select';")).toEqual(['library picker']);
    // A > inside a quoted prop does not end the tag before its options.
    expect(dataPickers('<SelectField label="Qty > 0" options={suppliers.map((s) => s)} />')).toEqual(['SelectField suppliers.map((s) => s)']);
  });

  it('names a new offender and a stale line, on synthetic input', () => {
    const offenders = keysOf('a.tsx', '<select>{suppliers.map((s) => <option />)}</select><select>{suppliers.map((s) => <option />)}</select>');
    expect(offenders).toEqual(['a.tsx select suppliers', 'a.tsx select suppliers #2']);
    // One listed, one new beside it: the second is caught.
    expect(unlisted(offenders, { 'a.tsx select suppliers': 'records' })).toEqual(['a.tsx select suppliers #2']);
    // A listed line whose offender is gone is stale, in either list.
    expect(stale(offenders, { 'a.tsx select suppliers': 'records', 'b.tsx select units': 'packs' }, { 'c.tsx select roles': 'fixed' })).toEqual(['b.tsx select units', 'c.tsx select roles']);
    expect(stale(offenders, { 'a.tsx select suppliers': 'records' })).toEqual([]);
  });

  it.each(sources)('%s adds no drop-down over data outside the shared picker', (file) => {
    expect(unlisted(found(file), PICKER_ALLOWLIST, FIXED_RUN_TIME)).toEqual([]);
  });

  it('keeps every listed offender in use (a converted one leaves the list) and gives each a reason', () => {
    const all = sources.flatMap(found);
    expect(stale(all, PICKER_ALLOWLIST, FIXED_RUN_TIME), 'listed but no longer found: remove these lines').toEqual([]);
    for (const [key, area] of Object.entries(PICKER_ALLOWLIST)) expect(area.trim().length, `${key} names no area`).toBeGreaterThan(2);
    for (const [key, why] of Object.entries(FIXED_RUN_TIME)) expect(why.trim().length, `${key} gives no reason`).toBeGreaterThan(20);
  });

  // Exact, not "at most": a pull request that removes a line lowers the constant in the same diff, and one that adds a line has to
  // raise it, which a reviewer sees.
  it('holds exactly the lines the constants say: a conversion lowers them, nothing adds one unseen', () => {
    expect(Object.keys(PICKER_ALLOWLIST).length).toBe(PICKER_ALLOWLIST_CEILING);
    expect(Object.keys(FIXED_RUN_TIME).length).toBe(FIXED_RUN_TIME_SIZE);
  });
});

// Rule 33 (issue #1021): every amount a person types (a price, a cost, an amount, a total, a limit, a balance, a
// principal, a fee or a deposit) is the shared grouped money input, `MoneyInput` or its bare `MoneyAmountInput`
// (both in `app/ui/MoneyInput.tsx`): a raw `<input>`, a `Field` drawn without a `control` (which falls back to
// Field's own plain, ungrouped input), or one whose `control` still draws a raw `<input>` of its own, may not carry
// a name that reads as money, whatever its own keypad or type, or none at all, or how long a free text it takes: a
// raw text box and a `type="number"` box are exactly as unconverted as one already wearing a numeric keypad. A
// date, a checkbox, a radio and the other kinds a money box never is are excluded outright, and so is a `maxLength`
// well past an amount's own digit cap (a reason, a note), so an id or a label that merely contains a money word (a
// date's own id, a checkbox whose handler takes an amount as a plain argument, a reason a price changed) is not
// mistaken for one. A quantity, a term, a count, a day or a code is not money and is not found. The offenders that
// existed when the rule was made are named below, each with why, in three groups: 21 are a lending, onboarding,
// platform billing or add-on/plan price in the tenant's, loan's or business's own currency, which may take cents
// (KES, TZS, USD), and the shared input groups UGX whole shillings only until it learns the other currencies'
// exponents (the owner's scope decision on #1021, 5 Dec 2026, moves these 21 to #1029, which adds that and empties
// the allowlist of them; none of them may use the UGX-only input meanwhile, and two of them, an add-on and a plan
// monthly price, were wrongly converted in an earlier round of this same pull request and are reverted); 2 are a
// field whose id merely contains a money word though it
// holds a quantity (a month count, a quantity break); 1 is converted, groups live through the shared
// grouped() and nextCaret() rather than the full component, since its own validation still needs the raw typed
// text the component's keystroke rejection would make unreachable. A stock count's own running total (found
// through its own aria-describedby, a quantity, not an amount) is no longer found at all, not merely allowlisted:
// it is drawn by the named CountInput component (review verdict on head defec3d, must-fix 1), never a raw <input>,
// so the pin falls by 2 the moment that conversion lands, same as any other. The list may only shrink.
// JUSTIFICATION-A3: issue #1021 point 4 asks for this guard; no existing test checks a money field's input component.
// Review finding 6: a field's own id does not always say money ("paid-${order.id}"), so a <label htmlFor> naming the
// same target is read too, not only the input's own attributes.
// Review round 2, finding 3: a numeric or decimal keypad was required to match, so a raw text box or a
// `type="number"` box over a money word, never wearing one, passed the guard unseen. Dropped the keypad as a gate;
// a date, a checkbox and the other types a money box never is are excluded instead, which the broader match needs.
// Review round 3, finding 6: that broader match caught three free-text "reason the price changed" fields; review
// round 5, finding 5: excluding free text on a `maxLength` alone (as that fix first did) is a loophole a money box
// could be given by accident, unlisted and uncapped by the ceiling, so a long `maxLength` excludes a field only
// together with a word that says it is a reason or a note, never on its own. Review round 3, finding 7: a `Field`
// with `control` no longer passes outright; its control body is read for a raw `<input>` still drawn there, over
// the Field's own money word.
const MONEY_WORD = /\b(?:price|amount|cost|total|limit|balance|principal|fee|deposit|collected)\b/i;
const REASON_WORD = /\b(?:reason|why|note)\b/i;
const NOT_AN_AMOUNT_TYPE = /\btype=(?:"(?:checkbox|radio|date|hidden|file|color|range)"|'(?:checkbox|radio|date|hidden|file|color|range)')/;
const LABEL_FOR = /<label\b[^>]*\bhtmlFor=(?:"([^"]*)"|'([^']*)'|\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\})[^>]*>([\s\S]*?)<\/label>/g;
// A maxLength this long holds more than any amount needs (MoneyAmountInput's own safe-integer cap is 15 digits),
// but only a reason or a note needs it; paired with REASON_WORD below, never alone.
const FREE_TEXT = /\bmaxLength=\{(\d+)\}/;

/** The `htmlFor` targets of `source` whose own label words match `word`, each normalised (its whitespace removed) so
 * it compares equal to the same expression written as a tag's `id`. */
function labelTargets(source: string, word: RegExp): Set<string> {
  const targets = new Set<string>();
  for (const m of source.matchAll(LABEL_FOR)) {
    const target = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\s+/g, '');
    if (target && word.test(m[4] ?? '')) targets.add(target);
  }
  return targets;
}

/** A tag's own `id` attribute, normalised the same way as `labelTargets`'s targets; '' when it has none. */
function tagIdTarget(tag: string): string {
  const m = /\bid=(?:"([^"]*)"|'([^']*)'|\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\})/.exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/\s+/g, '');
}

/** A tag's own `control={...}` value, brace-depth aware so a nested `{...p}` does not end it early; `null` when the
 * tag carries no `control` (so it falls back to Field's own plain, ungrouped input, matched on its own attributes). */
function controlBody(tag: string): string | null {
  const marker = 'control={';
  const start = tag.indexOf(marker);
  if (start < 0) return null;
  const bodyStart = start + marker.length;
  let depth = 1;
  for (let i = bodyStart; i < tag.length; i++) {
    if (tag[i] === '{') depth++;
    else if (tag[i] === '}') { depth--; if (depth === 0) return tag.slice(bodyStart, i); }
  }
  return tag.slice(bodyStart);
}

// A generous margin over MoneyAmountInput's own MAX_DIGITS (15): a maxLength this long, on a field also worded as a
// reason or a note, is free text, never an amount, whatever money word sits in its own label or id; the length
// alone proves nothing, so it is never read without that word too.
const MAX_FIELD_LENGTH = 20;

/** Every raw `<input>` or `Field` of `source` that names an amount, in its own attributes or in a `<label htmlFor>`
 * naming the same id, bar a type a money box never is (a date, a checkbox, a radio and the like) or free text (a
 * `maxLength` past MoneyAmountInput's own digit cap, together with a word that says it is a reason or a note, never
 * the length alone): a label-less `Field` on its own attributes, one with a `control` on whether that control still
 * draws a raw `<input>` rather than the shared component. A key in the order found. */
export function moneyFields(source: string): string[] {
  const moneyLabels = labelTargets(source, MONEY_WORD);
  const reasonLabels = labelTargets(source, REASON_WORD);
  const named = (tag: string) => (MONEY_WORD.test(tag) || moneyLabels.has(tagIdTarget(tag))) && !NOT_AN_AMOUNT_TYPE.test(tag);
  const notFreeText = (tag: string) => {
    const maxLength = Number(FREE_TEXT.exec(tag)?.[1] ?? 0);
    if (maxLength === 0 || maxLength <= MAX_FIELD_LENGTH) return true;
    return !(REASON_WORD.test(tag) || reasonLabels.has(tagIdTarget(tag)));
  };
  const inputOffender = (tag: string) => named(tag) && notFreeText(tag);
  const fieldOffender = (tag: string) => {
    const body = controlBody(tag);
    return body === null ? named(tag) && notFreeText(tag) : named(tag) && /<input\b/.test(body);
  };
  const numbered = (tagName: string, tags: string[], offender: (tag: string) => boolean) => {
    let n = 0;
    return tags.filter(offender).map(() => `${tagName} #${++n}`);
  };
  return [
    ...numbered('input', tagsOf(source, 'input'), inputOffender),
    ...numbered('Field', tagsOf(source, 'Field'), fieldOffender),
  ];
}

// Each left field is a real amount (never a false alarm the rule already passes over): the reason says why it is
// not the shared UGX input. The owner's scope decision on #1021 (5 Dec 2026): every currency-variable amount
// stays allowlisted, moved to #1029, which adds a `currency` prop and converts them, emptying the allowlist of
// them; none of them may use the UGX-only input meanwhile. The others are either not money at all, or money that
// still needs its own raw text for a reason #1029 does not touch.
export const MONEY_INPUT_ALLOWLIST: Record<string, string> = {
  // Review round 6: the owner's own scope decision names "add-on and plan prices" as deferred, alongside lending and
  // platform business settings; both were wrongly converted to the UGX-only input in an earlier round and are
  // reverted here. price-monthly is now plans.tsx's first money-worded input (ahead of price-annual, a quantity,
  // renumbered to #2 below).
  'areas/platform/addon.tsx input #1': 'the AI add-on\'s monthly price, in the tenant\'s own currency, which may have cents; moved to #1029',
  'areas/platform/plans.tsx input #1': 'a plan\'s monthly price, in the tenant\'s own currency, which may have cents; moved to #1029',
  'areas/platform/business.tsx input #1': 'what a business paid, in the business\'s own currency (business.currency), which may have cents; moved to #1029',
  'areas/staff/lending/actions.tsx input #1': 'a loan repayment, in the loan\'s own currency (loan.currency), which may have cents; moved to #1029',
  'areas/staff/lending/collect.tsx input #1': 'a payment link amount, in the loan\'s own currency, which may have cents; moved to #1029',
  // The amounts of an existing loan are the lending forms' TextField, as on a loan application (issue #1407), which this guard does not
  // read; they stay in the loan's own currency, which may have cents, and move with #1029.
  'areas/staff/lending/investment-new.tsx input #1': 'an investment amount, in the product\'s own currency, which may have cents; moved to #1029',
  'areas/staff/lending/savings-forms.tsx input #1': 'a savings deposit or withdrawal, in the account\'s own currency, which may have cents; moved to #1029',
  'areas/staff/lending/savings-products.tsx Field #1': 'the lowest balance that earns interest, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/lending/savings-products.tsx Field #2': 'the first deposit a savings product asks for, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/lending/savings-products.tsx Field #3': 'the balance a savings product always keeps, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/lending/savings-products.tsx Field #4': 'the fee a savings product charges per withdrawal, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/setup-helper/setup-helper.tsx Field #1': 'an item\'s selling price typed from a paper list, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/setup-helper/setup-helper.tsx Field #2': 'an item\'s buying price typed from a paper list, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/setup-helper/setup-helper.tsx Field #3': 'a loan\'s amount lent, typed from a paper register, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/setup-helper/setup-helper.tsx Field #4': 'a loan\'s total to repay, typed from a paper register, in the tenant currency, which may have cents; moved to #1029',
  'areas/staff/setup-helper/setup-helper.tsx Field #5': 'one of a loan\'s past payments, typed from a paper register, in the tenant currency, which may have cents; moved to #1029',
  // These two keep the word "price" in an id from an earlier refactor, but hold a quantity, not an amount.
  'areas/staff/retail/price-lists.tsx input #1': 'price-min is "From how many", a quantity break, not an amount',
  'areas/platform/plans.tsx input #2': 'price-annual is "Months charged for a year", a month count, not an amount',
  // Converted (the owner's scope decision on #1021): groups live through the shared grouped()/nextCaret() (a valid
  // whole number) and groupDigitRuns()/nextCaretKept() (an invalid entry, review verdict on head 793a6e2 must-fix
  // 1), not the full MoneyAmountInput component, since readReceived (sale-change-state.ts) must still see the raw
  // typed text, a leading "-" or "+", a decimal point and a letter included, to give its own plain-words error for
  // each; the component's own keystroke rejection would make that text unreachable. Still a raw <input>, so still found
  // (drawn by ReceivedBox, the shared Field's control since issue #1153: its error on leave or send, never on each key).
  'areas/staff/retail/sale-change.tsx input #1': 'amount received groups live but keeps its own raw text for readReceived\'s own negative, decimal and non-numeric errors',
  'areas/staff/lending/renew.tsx Field #1': 'what is collected now on a renewal, in the loan\'s own currency, which may have cents; moved to #1029',
  'areas/staff/lending/waive-item.tsx Field #1': 'the amount of a loan waived, in the loan\'s own currency, which may have cents; moved to #1029',
};

describe('design guard, one money input for every amount (issue #1021)', () => {
  const sources = components.map((f) => relative(SRC, f)).filter((f) => f !== 'app/ui/MoneyInput.tsx');
  const found = (file: string) => moneyFields(code(file)).map((key) => `${file} ${key}`);

  it('finds a raw input or a label-less Field over a money word, whatever its keypad or type, and passes a quantity or a grouped one', () => {
    expect(moneyFields('<input id="pay-amount" inputMode="numeric" value={v} onChange={f} />')).toEqual(['input #1']);
    expect(moneyFields('<input id="qty-0" inputMode="decimal" value={v} onChange={f} />')).toEqual([]);
    // Review round 2, finding 3: a raw box over a money word is found whether or not it wears a numeric keypad,
    // and a type="number" box is exactly as unconverted.
    expect(moneyFields('<input id="price-amount" value={v} onChange={f} />')).toEqual(['input #1']);
    expect(moneyFields('<input id="price-amount" type="number" value={v} onChange={f} />')).toEqual(['input #1']);
    // A date, a checkbox and the other types a money box never is are excluded, even over a money word: a date's own
    // id kept from an old refactor, or a checkbox whose onChange merely passes an amount as a plain argument.
    expect(moneyFields('<input id="price-from" type="date" value={v} onChange={f} />')).toEqual([]);
    expect(moneyFields('<input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked, entry.amount)} />')).toEqual([]);
    expect(moneyFields('<Field id="sp-fee" label="Fee per withdrawal" inputMode="decimal" value={v} onChange={f} />')).toEqual(['Field #1']);
    expect(moneyFields('<Field id="sp-fee" label="Fee per withdrawal" inputMode="decimal" control={(p) => <MoneyAmountInput {...p} />} />')).toEqual([]);
    // Review round 3, finding 7: a control that still draws a raw <input> is found, brace depth kept past its own
    // {...p} so the control value is not cut short there.
    expect(moneyFields('<Field label="Price" control={(p) => <input {...p} />} />')).toEqual(['Field #1']);
    expect(moneyFields('<MoneyAmountInput id="price-sell" value={v} onChange={f} />')).toEqual([]);
    // Review round 3, finding 6: a maxLength well past an amount's own digit cap, together with a word that says the
    // field is a reason or a note, is free text, not an amount, whatever its label or id otherwise says.
    expect(moneyFields('<input id="price-reason" maxLength={300} value={v} onChange={f} />')).toEqual([]);
    expect(moneyFields('<Field label="Why a price changed" maxLength={300} value={v} onChange={f} />')).toEqual([]);
    // Review round 5, finding 5: the maxLength alone proved nothing, so a money box given a long one by accident,
    // with no word to say it is a reason or a note, is still found.
    expect(moneyFields('<input id="sale-amount" maxLength={50} value={v} onChange={f} />')).toEqual(['input #1']);
    expect(moneyFields('<input id="el-term" inputMode="numeric" value={v} onChange={f} />')).toEqual([]);
    expect(moneyFields('<input id="a" inputMode="numeric" value={v} /><input id="b-amount" inputMode="numeric" value={v} />')).toEqual(['input #1']);
    // Review finding 6: an id that does not itself say money is still found through its own <label>.
    expect(moneyFields('<label htmlFor={`paid-${o.id}`}>Amount paid now</label><input id={`paid-${o.id}`} inputMode="numeric" value={v} onChange={f} />')).toEqual(['input #1']);
    expect(moneyFields('<label htmlFor="other-amount">Amount</label><input id="qty-0" inputMode="decimal" value={v} onChange={f} />')).toEqual([]);
  });

  it.each(sources)('%s uses the shared money input for every amount, whatever its keypad or type', (file) => {
    expect(unlisted(found(file), MONEY_INPUT_ALLOWLIST)).toEqual([]);
  });

  it('keeps every listed field in use (a converted one leaves the list) and gives each a reason', () => {
    const all = sources.flatMap(found);
    expect(stale(all, MONEY_INPUT_ALLOWLIST), 'listed but no longer found: remove these lines').toEqual([]);
    for (const [key, why] of Object.entries(MONEY_INPUT_ALLOWLIST)) expect(why.trim().length, `${key} gives no reason`).toBeGreaterThan(15);
  });

  // Review round 5 (the owner's scope decision on #1021): pinned on the literal count alone, not a named constant
  // a pull request could bump in the same diff as adding a line; a conversion that removes a line must lower this
  // number in the same change, and adding a line without converting anything fails here until it does.
  it('holds exactly 21 listed fields: a conversion lowers this number, nothing adds a line without it', () => {
    expect(Object.keys(MONEY_INPUT_ALLOWLIST).length).toBe(21);
  });

  // Review round 6, should-fix 4: nothing stopped MoneyAmountInput being dropped into a file #1029 owns, which
  // happened once already in this pull request (addon.tsx, plans.tsx, review round 6 finding 1); a file named
  // "moved to #1029" above may not draw the UGX-only component at all, until #1029 gives it a currency.
  it('draws neither MoneyAmountInput nor MoneyInput in a file moved to #1029', () => {
    const deferred = [...new Set(Object.entries(MONEY_INPUT_ALLOWLIST)
      .filter(([, why]) => why.includes('#1029'))
      .map(([key]) => key.replace(/ (?:input|Field) #\d+$/, '')))];
    expect(deferred.length).toBeGreaterThan(5);
    for (const file of deferred) {
      expect(code(file), file).not.toMatch(/<MoneyAmountInput\b|<MoneyInput\b/);
    }
  });

  // Review round 8, nice-to-have 3: the check above only reads files already named in the allowlist, so a currency-
  // variable file never yet converted (and so never allowlisted) could still pick up the UGX-only component unseen.
  // Every lending and platform screen is currency-variable until #1029 (ADR-141 decision 3), so this bans the
  // component across both directories outright, not only in the files already found and listed.
  it('draws neither MoneyAmountInput nor MoneyInput anywhere under lending or platform before #1029', () => {
    for (const file of sources.filter((f) => f.startsWith('areas/staff/lending/') || f.startsWith('areas/platform/'))) {
      expect(code(file), file).not.toMatch(/<MoneyAmountInput\b|<MoneyInput\b/);
    }
  });

  // Issue #1021 point 3, review round 7 must-fix 4 (evidence), round 8 must-fix 3 (a standing guard, not only a
  // one-off grep in a pull request body) and a later review's must-fix 3 (the brace was only caught directly after
  // a `>`, so text before it in the same JSX child, such as "Still owes {s.balance_minor}", slipped through): a
  // `_minor` value is in the smallest unit the server keeps it in, never what a person should read. Flags a bare
  // property or variable access ending in "_minor" sitting inside a JSX text child ("{row.cost_minor}", "Still owes
  // {row.cost_minor}"), which every real display already avoids by passing it as a prop to a formatting component
  // ("minor={g.cost_minor}") or wrapping it in a call ("{money(x)}", "{moneyOrNone(x)}", "{invoiceSentence(x)}" and
  // the rest): the brace is only flagged when the nearest of `> = ( ) , { } [ ] : ;` before it, however much plain
  // text sits in between, is a `>` (the start of a JSX child), never an `=` (a prop), a `(` or `,` (a call's or an
  // object literal's argument), a destructuring `{` or the like. Review verdict on head 793a6e2, should-fix 4: a
  // chain ending in `.toLocaleString()` or wrapped in a bare `String(...)` is still a `_minor` value shown with no
  // currency handling at all (no exponent, no symbol), so both are now flagged by name, the same way the bare
  // identifier is; a chain ending in any other call ("{n.someOtherCall()}") is still let through unflagged, since
  // telling a real formatter from a non-money transform needs either a maintained list of formatter names (which
  // this guard's own design deliberately avoids) or a real parser, and a non-`_minor`-named bare display
  // ("{total}") is not found at all: a plain identifier carries no signal that it is money rather than any other
  // number, so flagging it blind would be mostly false alarms on ordinary counts, not a sound guard. Both gaps are
  // named here rather than guessed at, per ADR-141 decision 6.
  const MINOR_IDENT = /\{\s*([A-Za-z0-9_$][A-Za-z0-9_$.?[\]]*_minor)\s*\}/g;
  const MINOR_LOCALE_STRING = /\{\s*([A-Za-z0-9_$][A-Za-z0-9_$.?[\]]*_minor)\.toLocaleString\([^)]*\)\s*\}/g;
  const MINOR_STRING_CALL = /\{\s*String\(\s*([A-Za-z0-9_$][A-Za-z0-9_$.?[\]]*_minor)\s*\)\s*\}/g;
  const BARE_MINOR_BOUNDARY = new Set('>=(),{}[]:;');
  /** The nearest of `BARE_MINOR_BOUNDARY` before `at` in `src`, or null when none comes before it. */
  function nearestBoundary(src: string, at: number): string | null {
    for (let i = at - 1; i >= 0; i--) if (BARE_MINOR_BOUNDARY.has(src[i] ?? '')) return src[i] ?? null;
    return null;
  }
  /** Every `_minor` value `src` shows as a bare JSX child: the plain identifier, `.toLocaleString()` on it, or
   * `String(...)` around it, none of which converts minor units into what a person should read. */
  function bareMinorDisplays(src: string): string[] {
    const atChildStart = (re: RegExp) => [...src.matchAll(re)].filter((m) => nearestBoundary(src, m.index ?? 0) === '>').map((m) => m[1] ?? '');
    return [...atChildStart(MINOR_IDENT), ...atChildStart(MINOR_LOCALE_STRING), ...atChildStart(MINOR_STRING_CALL)];
  }
  it('renders no _minor value as a bare JSX child, unwrapped by a formatter', () => {
    expect(bareMinorDisplays('<p>{s.balance_minor}</p>')).toEqual(['s.balance_minor']);
    expect(bareMinorDisplays('<p>{x_minor.toLocaleString()}</p>')).toEqual(['x_minor']);
    expect(bareMinorDisplays('<p>{String(x_minor)}</p>')).toEqual(['x_minor']);
    expect(bareMinorDisplays('<p>{money(x_minor)}</p>')).toEqual([]);
    // Not a bare JSX child: a String(...) call built into a plain object literal's value, the same shape
    // restock.tsx's own lineOf already uses; no lone "{String(" sits anywhere in it.
    expect(bareMinorDisplays("const lineOf = (p) => ({ product: p, cost: p.cost_minor !== undefined ? String(p.cost_minor) : '' });")).toEqual([]);
    for (const file of sources) {
      expect(bareMinorDisplays(code(file)), file).toEqual([]);
    }
  });
});

describe('design guard, an item name in a search list is never cut (issue #1068)', () => {
  // The classes of an item search or picker row (ItemCombobox, and PickerRow and every renderOption inside it). Two colours of one
  // roll differ only at the end of the name, so a cut name sold the wrong colour: no ellipsis, no line clamp, no nowrap, and no
  // fixed or capped row height, which drew a wrapped name over the next row.
  // Issue #1072: the figures line (.cb-meta) and a name drawn as a strong under the picker (.ip-box ... strong) are item rows too.
  const ITEM_ROW = /\.(?:pr-name|cb-text|cb-meta|cb-option|cb-list|ip-local)(?![\w-])|\.ip-box(?![\w-])[^,]*\sstrong(?![\w-])/;
  // Issue #1072: a clamp spelled as display: -webkit-box and a logical block-size cut a name too; pre-wrap and pre-line wrap, so they pass.
  const CUTS =
    /(?<![\w-])(?:text-overflow\s*:\s*ellipsis|(?:-webkit-)?line-clamp\s*:|display\s*:\s*-webkit-box|white-space\s*:\s*(?:nowrap|pre(?![\w-]))|(?:max-)?(?:height|block-size)\s*:)/;
  /** The selectors of `css` that draw an item row and cut its name or fix its height, each with what it does. */
  const cutNames = (css: string) =>
    rulesOf(css).flatMap(({ selectors, body }) => {
      const cut = body.match(CUTS)?.[0];
      return cut ? selectors.filter((s) => ITEM_ROW.test(s)).map((s) => `${s} { ${cut} }`) : [];
    });

  it('finds an ellipsis, a line clamp, a nowrap or a fixed height on an item row, and passes a min-height or another list', () => {
    expect(cutNames('.ip-box .pr-name { overflow: hidden; text-overflow: ellipsis; }')).toEqual(['.ip-box .pr-name { text-overflow: ellipsis }']);
    expect(cutNames('.cb-text strong { -webkit-line-clamp: 1; }')).toEqual(['.cb-text strong { -webkit-line-clamp: }']);
    expect(cutNames('.cb-text { line-clamp: 2; }')).toEqual(['.cb-text { line-clamp: }']);
    expect(cutNames('@media (min-width: 720px) { .pr-name { white-space: nowrap; } }')).toEqual(['.pr-name { white-space: nowrap }']);
    expect(cutNames('.ip-local .cb-option { height: 56px; }')).toEqual(['.ip-local .cb-option { height: }']);
    expect(cutNames('.cb-option { max-height: 72px; }')).toEqual(['.cb-option { max-height: }']);
    expect(cutNames('.ip-local .cb-option { min-height: 56px; }')).toEqual([]);
    expect(cutNames('.shop-chip-name { text-overflow: ellipsis; white-space: nowrap; }')).toEqual([]);
    expect(cutNames('.cb-option-wide { height: 10px; }')).toEqual([]);
    // Issue #1072: the wider net.
    expect(cutNames('.ip-box strong { text-overflow: ellipsis; }')).toEqual(['.ip-box strong { text-overflow: ellipsis }']);
    expect(cutNames('.cb-option strong { white-space: nowrap; }')).toEqual(['.cb-option strong { white-space: nowrap }']);
    expect(cutNames('.cb-meta { white-space: nowrap; }')).toEqual(['.cb-meta { white-space: nowrap }']);
    expect(cutNames('.cb-text strong { display: -webkit-box; }')).toEqual(['.cb-text strong { display: -webkit-box }']);
    expect(cutNames('.ip-local .cb-option { block-size: 56px; }')).toEqual(['.ip-local .cb-option { block-size: }']);
    expect(cutNames('.cb-option { max-block-size: 72px; }')).toEqual(['.cb-option { max-block-size: }']);
    expect(cutNames('.cb-text { white-space: pre; }')).toEqual(['.cb-text { white-space: pre }']);
    expect(cutNames('.cb-text { white-space: pre-wrap; }')).toEqual([]);
    expect(cutNames('.cb-text { white-space: pre-line; }')).toEqual([]);
    expect(cutNames('.ip-local .cb-option { min-block-size: 56px; }')).toEqual([]);
    expect(cutNames('.ip-box .cb-pop { max-height: 80vh; }')).toEqual([]);
    expect(cutNames('.ip-box .strong-badge { height: 10px; }')).toEqual([]);
  });

  it('cuts no item name in any stylesheet', () => {
    for (const file of allStylesheets) expect(cutNames(readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), relative(SRC, file)).toEqual([]);
  });

  it('draws the windowed list from measured rows, never from one fixed row height', () => {
    const picker = code('app/ui/ItemCombobox.tsx');
    // The spacers above and below the drawn rows are the sums of the rows' heights, not a count times ROW_PX.
    expect(picker).not.toMatch(/padding(?:Top|Bottom)\s*:[^,}]*\*\s*ROW_PX/);
    expect(picker).toMatch(/new ResizeObserver/);
  });
});

// Issue #1142 (ADR-169, docs/ui-rules.md rule 49): a report or list page is only the report or the list. Its entry form lives on
// its own page, opened by the one main button (`AddButton`) in the bar at the bottom (issue #1506, ADR-229), so nothing about entering stands above the period.
const LIST_PAGES: Record<string, string[]> = {
  'areas/staff/retail/expenses.tsx': ['ExpensesScreen', 'ExpensesReportScreen'],
  'areas/staff/retail/savings.tsx': ['SavingsScreen'],
  'areas/staff/retail/banking.tsx': ['BankingScreen', 'BankingReportScreen'],
  'areas/staff/retail/withdrawals.tsx': ['WithdrawalsScreen'],
  'areas/staff/retail/advances.tsx': ['AdvancesScreen'],
};

/** The source of `export function name(` up to the next top level export. */
function bodyOf(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  if (start < 0) return '';
  const next = source.indexOf('\nexport ', start + 1);
  return source.slice(start, next < 0 ? undefined : next);
}

// The source scan below reads only what a screen's own body names; money-pages.dom.test.tsx (review of #1143) renders every list
// and report page with records and checks the drawn page, so a form reached through a child component is caught too.
describe('design guard, a report page is only a report (issue #1142)', () => {
  it('finds a form drawn on a list page, and passes one that only links to the form page', () => {
    const offends = (body: string) => /<form\b|<\w+Form\b/.test(body);
    expect(offends('export function XScreen() { return <Gate><SavingsForm branchId={b} /><SavingsRecords /></Gate>; }')).toBe(true);
    expect(offends('export function XScreen() { return <Gate><SavingsRecords /><AddButton screen="recordSavings" to={ADD} label="Add savings" /></Gate>; }')).toBe(false);
  });

  for (const [file, screens] of Object.entries(LIST_PAGES)) {
    const source = readFileSync(join(SRC, file), 'utf8');
    for (const name of screens) {
      it(`${name} draws no entry form and offers the button that opens it instead`, () => {
        const body = bodyOf(source, name);
        expect(body, `${name} is in ${file}`).not.toBe('');
        expect(body).not.toMatch(/<form\b|<\w+Form\b/);
        expect(body).toMatch(/<AddButton\b/);
      });
    }
  }

  // Issue #1506 (ADR-229): one main button, one place. The add button is drawn in the ActionBar by screen-link.tsx alone, and no page
  // brings back a floating round button or a bar of its own.
  it('draws every add button in the one bar, and has no round button and no second bar', () => {
    const link = readFileSync(join(SRC, 'areas/staff/retail/screen-link.tsx'), 'utf8');
    for (const name of ['AddLink', 'AddHere']) expect(bodyOf(link, name)).toMatch(/return <ActionBar><(?:Link|button)[^>]*rt-primary/);
    const own = /add-fab|sale-bar-action|mf-savebar(?!-note)/;
    expect([...components, ...allStylesheets].filter((f) => own.test(code(relative(SRC, f)))).map((f) => relative(SRC, f))).toEqual([]);
  });
});

// Issue #1159 (ADR-169 decision 6, docs/ui-rules.md rule 50): one compact header on every drill-down list. The trail is one line
// with All as its first crumb and no Start again; Group by is a small icon opening a sheet, never an inline <details> card; the
// report's icons are 48px targets from the tokens.
describe('design guard, the compact report header (issue #1159)', () => {
  it('keeps the breadcrumb on one line, All first, with no Start again and no inline Group by card', () => {
    const drill = readFileSync(join(SRC, 'areas/staff/retail/drill-ui.tsx'), 'utf8');
    expect(drill).not.toContain('Start again');
    expect(drill).toMatch(/onClick=\{onRoot\}>All</);
    const chain = readFileSync(join(SRC, 'areas/staff/retail/list-chain.tsx'), 'utf8');
    expect(chain).not.toMatch(/<details[^>]*rt-groupby/);
    expect(chain).toMatch(/<Sheet\b/);
    const css = readFileSync(join(SRC, 'app/ui/retail.css'), 'utf8');
    const trail = css.slice(css.indexOf('.rt-group-trail ol {'), css.indexOf('}', css.indexOf('.rt-group-trail ol {')));
    expect(trail).toMatch(/flex-wrap:\s*nowrap/);
    expect(trail).toMatch(/overflow-x:\s*auto/);
    // Review of #1162: the back arrow and All, two 48px targets side by side, stand the tap gap apart.
    const line = css.slice(css.indexOf('.rt-trail-line {'), css.indexOf('}', css.indexOf('.rt-trail-line {')));
    expect(line).toMatch(/gap:\s*var\(--tap-gap\)/);
  });

  it('draws the report icons as 48px targets', () => {
    const kit = readFileSync(join(SRC, 'app/ui/kit.css'), 'utf8');
    const tool = kit.slice(kit.indexOf('.report-tool {'), kit.indexOf('}', kit.indexOf('.report-tool {')));
    expect(tool).toMatch(/min-width:\s*var\(--tap\)/);
    expect(tool).toMatch(/min-height:\s*var\(--tap\)/);
    expect(tool).not.toMatch(HEX);
    // Every icon-only report control is named for a screen reader.
    for (const file of ['areas/staff/retail/drill-ui.tsx', 'areas/staff/retail/list-chain.tsx', 'areas/staff/retail/expenses.tsx']) {
      const src = readFileSync(join(SRC, file), 'utf8');
      for (const m of src.matchAll(/<button[^>]*className="btn-ghost report-tool[^"]*"[^>]*>/gs)) expect(m[0], file).toMatch(/aria-label=/);
    }
  });
});

// Rule 64 (issue #1810): what shows, hides or groups at once is the one rounded switch (SettingRow type="switch"), never a tick.
describe('a tick that acts at once', () => {
  /** The words right after or around a tick, or in its `title`. */
  const ticks = (text: string) => [...text.matchAll(/<input\b[^>]*type="checkbox"(?:[^>]|=>)*\/>([^<]*)/g)].map((m) => (m[1] as string).trim());
  /** These wait for the button under them. */
  const WAITS = ['Show the prices on the delivery note'];
  const acts = (words: string) => /^\{?[^a-z]*(Show|Hide|Include|Only|Group by)\b/.test(words) && !WAITS.includes(words);

  it('is found by its words', () => {
    expect(ticks('<label><input type="checkbox" checked={a} onChange={(e) => set(e.target.checked)} />\n  Show closed shops\n</label>').filter(acts)).toEqual(['Show closed shops']);
    expect(ticks('<input type="checkbox" checked={a} /> I agree').filter(acts)).toEqual([]);
  });
  it('is on no page', () => {
    expect(components.flatMap((path) => ticks(readFileSync(path, 'utf8')).filter(acts).map((words) => `${relative(SRC, path)}: ${words}`))).toEqual([]);
  });
});

// Issue #1876 (ui-rules rule 59): Filter and Export say their word where there is room, and never at the cost of the shop's name.
describe('a control that says its word', () => {
  const text = (file: string) => readFileSync(join(SRC, file), 'utf8');
  it('draws the words in the buttons, and keeps their names for a screen reader', () => {
    const exporting = text('app/ui/ExportButton.tsx');
    expect(exporting).toContain('aria-label="Export"');
    expect(exporting).toContain('<span className="report-tool-word">Export</span>');
    expect(text('app/ui/ListHeader.tsx')).toContain('<span className="lh-filter-word">Filter</span>');
  });
  it('hides a word with display or visibility in one place only: Filter and Export on a phone, beside the days and the By shop or By day button', () => {
    const third = /\.page-title:has\(\[data-tour='days-or-steps'\]\) :is\(\.lh-filter-word, \.report-tool-word\) \{[^}]*\}/g;
    const styles = ['app/ui/list-header.css', 'app/ui/kit.css'].map(text).join('\n');
    expect(styles.match(third)).toHaveLength(1);
    const all = styles.replace(third, '');
    for (const word of ['lh-filter-word', 'report-tool-word']) {
      for (const m of all.matchAll(new RegExp(`\\.${word}(?:\\s*,[^{}]*)?\\s*\\{([^}]*)\\}`, 'g'))) expect(m[1], word).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    }
  });
  it("shows Export's word in the phone's bar only by a width in rem, so large text leaves the shop's name its room", () => {
    const rule = (selector: string) => new RegExp(`${selector.replace(/[.()>:-]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`).exec(text('app/ui/kit.css'))?.[1] ?? '';
    const word = rule('.staff-bar-list .report-tool-word');
    const sign = rule('.staff-bar-list .report-tool:has(> .report-tool-word) > svg');
    expect(word).toMatch(/max-width:\s*clamp\(0px,\s*\(100vw - (\d+(?:\.\d+)?)rem\)/);
    // The sign takes over at the same width, so one of the two is always drawn.
    expect(sign).toContain(`(${/100vw - (\d+(?:\.\d+)?rem)/.exec(word)?.[1]} - 100vw)`);
  });
  it('keeps the account menu the round picture, as other apps have it', () => {
    const bar = text('areas/staff/top-bar.tsx');
    expect(bar).toContain('aria-label={`Menu for ');
    expect(bar).toContain('<span className="avatar">{icons.user}</span>');
    expect(bar).not.toContain('top-menu-word');
  });
});
