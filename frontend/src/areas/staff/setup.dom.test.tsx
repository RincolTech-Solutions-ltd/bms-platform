// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantSettings } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { icons } from '../../components/icons';
import { StaffContext } from './context';
import { DoneToast } from './retail/toast';

// After a logo or colour is saved on the set-up screen, the admin is told the app has a new icon and how it reaches a phone (issue
// #453, ADR-066), with the iPhone steps one tap away; this device stores the new icon version. Fabricated business and logo.

const settings = { version: 1, display_name: 'Test Traders', display_name_set: true, setup_dismissed: true } as Record<string, unknown>;
const client = {
  GET: vi.fn(async (path: string) =>
    path === '/api/v1/branding'
      ? {
          data: {
            display_name: 'Test Traders',
            logo_url: settings.logo_document_id ? `/api/v1/branding/logo?v=${String(settings.logo_document_id)}` : null,
            theme_primary: settings.theme_primary ?? null,
          },
        }
      : { data: { items: [] } },
  ),
  PUT: vi.fn(async () => {
    settings.logo_document_id = '00000000-0000-4000-8000-0000000000a1';
    return { data: settings };
  }),
  DELETE: vi.fn(async () => {
    delete settings.logo_document_id;
    return { data: settings };
  }),
  PATCH: vi.fn(async (_path: string, init: { body: Record<string, unknown> }) => {
    Object.assign(settings, init.body);
    return { data: settings };
  }),
};

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: new Proxy({}, { get: (_t, name: string) => (client as Record<string, unknown>)[name] }),
  fetchSettings: async () => ({ ...settings }),
}));
vi.mock('../../app/branding', async (original) => ({
  ...(await original<typeof import('../../app/branding')>()),
  useShellBrand: () => ({ name: 'Test Traders', logoSrc: '/logo.png', themePrimary: null, themeText: null }),
  useTenantHost: () => true,
}));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a href="#test">{children}</a>,
}));

const { Setup, brandDone, hasRetail, reportsWording } = await import('./setup');
const { ICON_VERSION_KEY, NewLogoCard } = await import('../../install/NewIcon');
const { hashId } = await import('../../app/ui/useHashSection');

const REAL_AGENT = navigator.userAgent;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

beforeEach(() => {
  delete settings.logo_document_id;
  delete settings.theme_primary;
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'userAgent', { value: REAL_AGENT, configurable: true });
});

function show({ card = false, modules, permissions = ['core.settings.manage'], extra, owner = false }: { card?: boolean; modules?: string[]; permissions?: string[]; extra?: ReactNode; owner?: boolean } = {}) {
  const me = mockMe('owner');
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: { ...me, permissions, modules: modules ?? me.modules, is_owner: owner }, branch: null, chooseBranch: () => {} }}>
        {card && <NewLogoCard />}
        <Setup />
        {extra}
      </StaffContext.Provider>
      <DoneToast />
    </QueryClientProvider>,
  );
}

/** Whether a person sees it: it is in no folded row and no folded part. A query by text or test id finds hidden elements too. */
const inSight = (el: Element) => el.closest('[hidden], details:not([open])') === null;

/** Opens one row of the page; what is in it is in the page all the time, and is shown and named once it is open. */
const openRow = (label: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }));

async function uploadLogo() {
  const input = (await screen.findByLabelText(/(Upload a|Replace the) logo/)) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
  await screen.findByText(/Logo saved/);
}

describe('the About row (#1097, FR-TEN-13)', () => {
  it('is the last thing on Business set-up, with the version line', async () => {
    show();
    // The title is there while the settings load (issue #1505), so the row says when they are in.
    const about = await screen.findByRole('region', { name: 'About this app' });
    expect(within(about).getByText('Version 0.1.0 (dev build)')).toBeTruthy();
    const main = screen.getByRole('main');
    expect(main.lastElementChild).toBe(about);
  });
});

describe('the set-up note on the new icon', () => {
  it('is not there before a logo is saved', async () => {
    show();
    await screen.findByRole('region', { name: 'About this app' });
    expect(screen.queryByTestId('new-icon-note')).toBeNull();
  });

  it('appears after a save and reveals the iPhone steps', async () => {
    show();
    await uploadLogo();
    const note = await screen.findByTestId('new-icon-note');
    expect(inSight(note)).toBe(true);
    expect(note.textContent).toContain('Your app has a new icon. Android phones update it by themselves, usually within a day.');
    expect(note.textContent).toContain('On an iPhone, press and hold Test Traders on the home screen, then remove it and add it again.');
    fireEvent.click(screen.getByRole('button', { name: 'Show me how on an iPhone' }));
    expect(screen.getByTestId('ios-install-steps')).toBeTruthy();
  });

  it('goes when the logo is removed', async () => {
    show();
    await uploadLogo();
    await screen.findByTestId('new-icon-note');
    openRow('Logo');
    fireEvent.click(screen.getByRole('button', { name: 'Remove the logo' }));
    await screen.findByText('Logo removed');
    await waitFor(() => expect(screen.queryByTestId('new-icon-note')).toBeNull());
  });

  it('appears after a colour save while a logo is set', async () => {
    settings.logo_document_id = '00000000-0000-4000-8000-0000000000a0';
    show();
    fireEvent.change(await screen.findByLabelText('Colour code'), { target: { value: '#0D5C75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Settings saved');
    expect(screen.getByRole('button', { name: /^Logo/ }).getAttribute('aria-expanded')).toBe('false');
    expect(inSight(await screen.findByTestId('new-icon-note'))).toBe(true);
  });

  it('stores the new icon version on this device, so its own installed app shows no card', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    Object.defineProperty(navigator, 'userAgent', { value: IPHONE, configurable: true });
    settings.logo_document_id = 'doc-1';
    localStorage.setItem(ICON_VERSION_KEY, '/api/v1/branding/logo?v=doc-1|');
    show({ card: true });
    await uploadLogo();
    await screen.findByTestId('new-icon-note');
    expect(localStorage.getItem(ICON_VERSION_KEY)).toBe('/api/v1/branding/logo?v=00000000-0000-4000-8000-0000000000a1|');
    expect(screen.queryByTestId('new-logo-card')).toBeNull();
  });
});

// ADR-071, issue #466: a lending business sets the day the app became its register; existing loans come in only from before it.
describe('the end of the financial year (ADR-090)', () => {
  it('is June until the Owner chooses another month, saved as financial_year_end_month', async () => {
    delete settings.financial_year_end_month;
    show({ owner: true });
    const select = (await screen.findByLabelText('The month your financial year ends in')) as HTMLSelectElement;
    expect(select.value).toBe('6');
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: '12' } });
    await waitFor(() => expect(settings.financial_year_end_month).toBe(12));
    expect(await screen.findByText('Year end set to December')).toBeTruthy();
    expect(screen.queryByText('The financial year ends on the last day of December.')).toBeNull();
  });

  it('is shown to another administrator, who cannot change it', async () => {
    show();
    const select = (await screen.findByLabelText('The month your financial year ends in')) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
  });
});

describe('the go-live date', () => {
  it('is offered to a lending business and saved as go_live_date', async () => {
    client.PATCH.mockClear();
    show({ modules: ['lending'] });
    const input = (await screen.findByLabelText(/The day the app became your register/)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2026-03-01' } });
    fireEvent.blur(input);
    await screen.findByText('Go live date saved');
    expect(client.PATCH).toHaveBeenCalledWith('/api/v1/settings', expect.objectContaining({ body: { go_live_date: '2026-03-01' } }));
  });

  it('is not offered to a business without lending', async () => {
    show({ modules: ['retail'] });
    await screen.findByRole('region', { name: 'About this app' });
    expect(screen.queryByLabelText(/The day the app became your register/)).toBeNull();
  });
});

// Issue #514: an item of the checklist is Done when its value is saved, the business name given at onboarding included.
// JUSTIFICATION-A3: a new block of tests for the fix, no new mechanism.
describe('the set-up checklist', () => {
  // Each test starts from the same settings: the whole object is restored, so no logo or colour leaks into the next test.
  let saved: Record<string, unknown> = {};
  beforeEach(() => {
    saved = { ...settings };
  });
  afterEach(() => {
    for (const k of Object.keys(settings)) delete settings[k];
    Object.assign(settings, saved);
  });

  function status(label: string): string | undefined {
    const item = screen.getAllByRole('listitem').find((li) => li.textContent?.startsWith(`${label}:`));
    return item?.querySelector('strong')?.textContent ?? undefined;
  }

  it('shows Done for a name, logo, colour and footer that are already set', async () => {
    Object.assign(settings, {
      setup_dismissed: false,
      display_name_set: false,
      logo_document_id: '00000000-0000-4000-8000-0000000000a2',
      theme_primary: '#7A0019',
      receipt_footer: 'Thank you for coming',
    });
    show();
    await screen.findByRole('heading', { name: 'Checklist' });
    for (const label of ['Business name', 'Logo', 'Theme colour', 'Receipt footer']) expect(status(label)).toBe('Done');
  });

  it('shows To do for no logo, the usual colour and a blank footer', async () => {
    Object.assign(settings, { setup_dismissed: false, receipt_footer: '   ' });
    show();
    await screen.findByRole('heading', { name: 'Checklist' });
    expect(status('Business name')).toBe('Done');
    for (const label of ['Logo', 'Theme colour', 'Receipt footer']) expect(status(label)).toBe('To do');
  });

  it('judges each item from the saved settings', () => {
    const base = { version: 1, display_name_set: false } as TenantSettings;
    expect(brandDone(base)).toEqual({ name: false, logo: false, colour: false, footer: false });
    expect(brandDone({ ...base, display_name: 'Test Shop 01' }).name).toBe(true);
    expect(brandDone({ ...base, display_name: '  ' }).name).toBe(false);
    expect(brandDone({ ...base, display_name_set: true }).name).toBe(true);
    expect(brandDone({ ...base, theme_primary: '#0D5C75' }).colour).toBe(true);
    expect(brandDone({ ...base, receipt_footer: ' \n' }).footer).toBe(false);
  });
});

// Issue #468: the page explains its fields in plain words and speaks only of the modules the business has on.
describe('the set-up hints and module wording', () => {
  it('explains the receipt footer and previews the bottom of a receipt', async () => {
    show();
    await screen.findByRole('region', { name: 'About this app' });
    openRow('Receipt footer');
    const footer = screen.getByRole('textbox', { name: 'Receipt footer' }) as HTMLTextAreaElement;
    expect(footer.getAttribute('aria-describedby')).toBe('footer-hint');
    expect(document.getElementById('footer-hint')?.textContent).toContain('A short line printed at the bottom of every receipt');
    expect(footer.placeholder).not.toBe('');
    expect(screen.queryByTestId('footer-preview')).toBeNull();
    fireEvent.change(footer, { target: { value: 'Thank you, call 0700 000000' } });
    expect(screen.getByRole('group', { name: 'Bottom of a receipt' }).textContent).toContain('Thank you, call 0700 000000');
  });

  it('explains the business name and the theme colour', async () => {
    show();
    await screen.findByRole('region', { name: 'About this app' });
    openRow('Business name');
    openRow('Theme colour');
    const name = screen.getByRole('textbox', { name: 'Business name' });
    expect(name.getAttribute('aria-describedby')).toBe('name-hint');
    expect(document.getElementById('name-hint')?.textContent).toContain('on the app, receipts and text messages');
    expect(document.getElementById('colour-hint')?.textContent).toBe(
      "The colour of the app's top bar and buttons. The app picks white or dark text for it; colours where neither is readable are refused.",
    );
    expect(screen.getByLabelText('Pick a colour').getAttribute('aria-describedby')).toBe('colour-hint');
    const hex = screen.getByRole('textbox', { name: 'Colour code' });
    expect(hex.getAttribute('aria-describedby')).toBe('colour-hint');
    fireEvent.change(hex, { target: { value: '#12' } });
    expect(hex.getAttribute('aria-describedby')).toBe('colour-hint colour-problem');
  });

  it('keeps lending words off a retail-only business', async () => {
    show({ modules: ['retail'] });
    const reports = await screen.findByLabelText(/Let staff run reports/);
    expect(document.getElementById(reports.getAttribute('aria-describedby') ?? '')?.textContent).toContain('sales, stock, profit and others');
    expect(document.body.textContent).not.toContain('portfolio at risk');
    expect(document.body.textContent).toContain('new orders, low stock, credit to collect');
  });

  it('keeps retail words off a lending-only business', async () => {
    show({ modules: ['lending'] });
    const reports = await screen.findByLabelText(/Let staff run reports/);
    expect(document.getElementById(reports.getAttribute('aria-describedby') ?? '')?.textContent).toContain('portfolio at risk and others');
    expect(document.body.textContent).not.toMatch(/low stock|sales, stock/);
    expect(screen.queryByRole('group', { name: 'Notifications' })).toBeNull();
  });

  it('names both when both modules are on', async () => {
    show({ modules: ['lending', 'retail'] });
    await screen.findByLabelText(/Let staff run reports/);
    expect(document.body.textContent).toContain('portfolio at risk');
    expect(document.body.textContent).toContain('low stock');
  });

  it('words the reports for the modules on, neutrally for none, and both when /me has no module list', () => {
    expect(reportsWording(['lending', 'retail'])).toBe('sales, stock, profit, portfolio at risk and others');
    expect(reportsWording(undefined)).toBe(reportsWording(['lending', 'retail']));
    expect(reportsWording([])).toBe('and others');
    expect(hasRetail(undefined)).toBe(true);
    expect(hasRetail(['lending'])).toBe(false);
  });
});

// Issue #483: no two items of the set-up menu draw the same picture. The other set-up pages are rows in groups, with no picture (#1515).
// The arrow at the end of a row says that it opens, on every row alike.
const repeated = (root: ParentNode) => {
  const drawings = [...root.querySelectorAll('svg')].filter((svg) => !svg.closest('.list-row-chevron')).map((svg) => svg.outerHTML);
  return drawings.filter((svg, i) => drawings.indexOf(svg) !== i);
};

// Everything the page renders, with the checklist and every section shown, as `show` draws it: the page's <main> and anything
// beside it.
async function wholePage(extra?: ReactNode) {
  const { container } = show({ modules: ['lending', 'retail'], permissions: ['core.settings.manage', 'core.branches.read', 'core.users.read', 'core.referrals.read'], card: true, extra });
  await screen.findByRole('link', { name: /^Referrals/ });
  await screen.findByRole('heading', { name: 'Checklist' });
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Business set-up');
  return container;
}

describe('the set-up menu icons', () => {
  beforeEach(() => {
    settings.setup_dismissed = false;
  });
  afterEach(() => {
    settings.setup_dismissed = true;
  });

  it('catches one picture drawn twice beside the page', async () => {
    const container = await wholePage(<>{icons.settings}{icons.settings}</>);
    expect(repeated(container)).toHaveLength(1);
  });

  it('draws no picture twice', async () => {
    expect(repeated(await wholePage())).toEqual([]);
  });

  it('lists the other set-up pages as rows in groups, each with a line about it (#1515)', async () => {
    await wholePage();
    const rows = (group: string) => within(screen.getByRole('list', { name: group })).getAllByRole('listitem').map((row) => {
      expect(row.querySelector('.list-row-meta')?.textContent).not.toBe('');
      return row.querySelector('.list-row-title')?.textContent;
    });
    expect(rows('People and shops')).toEqual(['Branches', 'Staff', 'Approval rules']);
    expect(rows('Signing in')).toEqual(['Two-step sign-in', 'Your two-step sign-in']);
    expect(rows('Messages')).toEqual(['Notifications for the business', 'Text messages']);
    expect(rows('Plan and data')).toEqual(['Referrals', 'Close the business']);
  });
});

describe('what goes wrong is told where it was pressed (review of #1564)', () => {
  const refuse = (detail: string) => client.PATCH.mockResolvedValueOnce({ error: { code: 'x', detail } } as never);
  const alert = async (words: RegExp) => {
    const el = (await screen.findByText(words)).closest('[role=alert]') as HTMLElement;
    expect(inSight(el)).toBe(true);
    return el;
  };

  it('a refused Save is right above the bar, has the focus, and is told again at the next refusal', async () => {
    show();
    fireEvent.change(await screen.findByLabelText('Business name', { selector: 'input' }), { target: { value: 'Another name' } });
    refuse('The server said no.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const first = await alert(/The server said no/);
    expect(first.nextElementSibling?.classList.contains('action-bar')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.getByRole('button', { name: /^Business name/ }).textContent).toContain('Not saved yet');
    await act(async () => { await new Promise((done) => setTimeout(done)); await new Promise((done) => setTimeout(done)); });
    screen.getByRole('button', { name: 'Undo' }).focus();
    refuse('The server said no again.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const second = await alert(/no again/);
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByText(/no again/)).toBeNull();
  });

  it('a refused date is told in its own row, which stays open', async () => {
    show({ owner: true });
    const select = await screen.findByLabelText('The month your financial year ends in');
    refuse('That month cannot be used.');
    fireEvent.change(select, { target: { value: '3' } });
    const words = await alert(/That month cannot be used/);
    expect(words.closest('.fold-row')).toBe(select.closest('.fold-row'));
  });

  it('a refused switch is told in its own line', async () => {
    show();
    refuse('Reports cannot be changed now.');
    fireEvent.click(await screen.findByLabelText(/Let staff run reports/));
    expect((await alert(/Reports cannot be changed now/)).closest('li')?.id).toBe('reports');
  });

  it('a refused logo is told in the Logo row', async () => {
    show();
    const input = await screen.findByLabelText(/Upload a logo/);
    client.PUT.mockResolvedValueOnce({ error: { code: 'x', detail: 'That picture is too small.' } } as never);
    fireEvent.change(input, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
    expect((await alert(/That picture is too small/)).closest('.fold-row')).toBe(input.closest('.fold-row'));
  });

  it('a colour suggested from the logo opens the Theme colour row with its preview, not yet saved', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })));
    const pixels = new Uint8ClampedArray(64 * 64 * 4).map((_, i) => [122, 0, 25, 255][i % 4] as number);
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData: () => ({ data: pixels }) } as never);
    try {
      show();
      await uploadLogo();
      expect(inSight(await screen.findByText(/Suggested from your logo/))).toBe(true);
      expect(inSight(screen.getByText('Preview of text on your colour'))).toBe(true);
      expect(screen.getByRole('button', { name: /^Theme colour/ }).textContent).toContain('Not saved yet');
    } finally {
      canvas.mockRestore();
    }
  });
});

describe('the rows of the business (issue #1515)', () => {
  it('say what is set, and open in place', async () => {
    settings.receipt_footer = 'Thank you';
    try {
      show();
      const row = await screen.findByRole('button', { name: /^Business name/ });
      expect(row.textContent).toContain('Test Traders');
      expect(row.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('textbox', { name: 'Business name' })).toBeNull();
      fireEvent.click(row);
      expect(screen.getByRole('textbox', { name: 'Business name' })).toBeTruthy();
      expect(screen.getByRole('button', { name: /^Logo/ }).textContent).toContain('None yet');
      expect(screen.getByRole('button', { name: /^Theme colour/ }).textContent).toContain('Usual colour');
      expect(screen.getByRole('button', { name: /^Receipt footer/ }).textContent).toContain('Written');
    } finally {
      delete settings.receipt_footer;
    }
  });

  it('show Save only once something is typed, and Undo puts back what was saved', async () => {
    show();
    const name = (await screen.findByLabelText('Business name', { selector: 'input' })) as HTMLInputElement;
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(name, { target: { value: 'Another name' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect((screen.getByLabelText('Business name', { selector: 'input' }) as HTMLInputElement).value).toBe('Test Traders');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('hold the theme colour open while its code is wrong, so the reason is in sight', async () => {
    show();
    fireEvent.change(await screen.findByLabelText('Colour code'), { target: { value: '#12' } });
    expect(screen.getByRole('button', { name: /^Theme colour/ }).getAttribute('aria-expanded')).toBe('true');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// JUSTIFICATION-A3: the Business set-up test issue #768 asks for.
// Issue #768, ADR-115: off by default, only for the Owner, with one plain line saying what turning it on gives away.
describe('the salespeople savings setting', () => {
  it('is off until the owner turns it on, and says a salesperson can then work out the profit', async () => {
    delete settings.salespeople_see_savings_amount;
    client.PATCH.mockClear();
    show({ modules: ['retail'], owner: true });
    const box = (await screen.findByLabelText('Salespeople can see and change the savings amount')) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const hint = document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent?.replace(/\s+/g, ' ');
    expect(hint).toContain("A salesperson who sees the savings amount can work out the day's profit from it.");
    // Issue #799: the switch reaches everyone who sells, and the whole month.
    expect(hint).toContain("Anyone who sells at a shop can then open its Savings, change the amount, save it and see the savings of every month");
    expect(hint).toContain('including days saved before you turned this on');
    fireEvent.click(box);
    await screen.findByText('Salespeople can now see and change the savings amount');
    expect(client.PATCH).toHaveBeenCalledWith('/api/v1/settings', expect.objectContaining({ body: { salespeople_see_savings_amount: true } }));
  });

  it('is not shown to an administrator who is not the owner', async () => {
    show({ modules: ['retail'] });
    await screen.findByLabelText('The month your financial year ends in');
    expect(screen.queryByLabelText('Salespeople can see and change the savings amount')).toBeNull();
  });

  it('is not shown to a business without retail', async () => {
    show({ modules: ['lending'], owner: true });
    await screen.findByLabelText(/The day the app became your register/);
    expect(screen.queryByLabelText('Salespeople can see and change the savings amount')).toBeNull();
  });
});

// JUSTIFICATION-A3: the DOM test the #783 follow-up asks for (a section link with a cold settings cache).
describe('a link to a section of Set-up (issue #783)', () => {
  it('scrolls to the Reports section and puts the cursor on its switch once the settings have loaded', async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    } as never;
    window.location.hash = '#reports';
    try {
      // A cold cache: the page waits for the settings, and the section is not there yet.
      show({ modules: ['retail'] });
      expect(screen.getByText('Loading')).toBeTruthy();
      expect(document.getElementById('reports')).toBeNull();
      const box = await screen.findByLabelText(/Let staff run reports/);
      await waitFor(() => expect(document.activeElement).toBe(box));
      expect(scrolled).toEqual(['reports']);
    } finally {
      Element.prototype.scrollIntoView = original;
      window.location.hash = '';
    }
  });

  // JUSTIFICATION-A3: the cases the review of #784 asks for (a malformed hash, a new hash after load).
  it('shows the page for a malformed hash, and follows a new hash after the page has loaded (review of #784)', async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    } as never;
    window.location.hash = '#50%';
    try {
      show({ modules: ['retail'] });
      const box = await screen.findByLabelText(/Let staff run reports/);
      expect(scrolled).toEqual([]);
      window.location.hash = '#reports';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await waitFor(() => expect(document.activeElement).toBe(box));
      expect(scrolled).toEqual(['reports']);
    } finally {
      Element.prototype.scrollIntoView = original;
      window.location.hash = '';
    }
  });

  it('reads a malformed hash as typed, and a well formed one decoded', () => {
    expect(hashId('#%E0')).toBe('%E0');
    expect(hashId('#50%')).toBe('50%');
    expect(hashId('#reports')).toBe('reports');
    expect(hashId('#rule%20one')).toBe('rule one');
  });

  it('stays at the top with no section in the address', async () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView as never;
    try {
      show({ modules: ['retail'] });
      await screen.findByLabelText(/Let staff run reports/);
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe('Your data (issue #1241, ADR-188)', () => {
  it('is its own headed section, #your-data, for whoever may make the copy, outside the settings form', async () => {
    show({ permissions: ['core.settings.manage', 'core.data_export.run'] });
    const heading = await screen.findByRole('heading', { name: 'Your data', level: 2 });
    const section = heading.closest('section') as HTMLElement;
    expect(section.id).toBe('your-data');
    expect(screen.getByRole('region', { name: 'Your data' })).toBe(section);
    expect(within(section).getByText('Download all my data')).toBeTruthy();
  });

  it('opens alone, with no settings read, for a holder of core.data_export.run who may not read the settings', async () => {
    show({ permissions: ['core.data_export.run'] });
    const heading = await screen.findByRole('heading', { name: 'Your data', level: 2 });
    expect((heading.closest('section') as HTMLElement).id).toBe('your-data');
    expect(screen.queryByText('Could not load the settings.')).toBeNull();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('is not there without core.data_export.run', async () => {
    show();
    await screen.findByRole('region', { name: 'About this app' });
    expect(screen.queryByRole('heading', { name: 'Your data' })).toBeNull();
  });
});
