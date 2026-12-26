// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { says } from '../../components/amounts-test-kit';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../api/retail-mock';
import { StaffContext } from './context';

// Issue #1436, step 3: a buyer's credit limit, who needs a second person, who must use two-step sign-in and a customer group, open here
// while a colleague changes the same record. The stand-in server keeps one record with its version and refuses a save over an older
// one; the app reads it again under the open form. Every name, number and amount is invented.

vi.setConfig({ testTimeout: 20000 });

type Row = Record<string, unknown> & { version: number };
let kept: Row;
let sent: { version: number; body: Record<string, unknown> }[] = [];
/** The save goes through and its answer is lost on the way. */
let loseAnswer = false;
const refused = () => Object.assign(new Error('Someone else changed this.'), { code: 'version_conflict', status: 409 });
const read = async () => structuredClone(kept);
const save = async (version: number, body: Record<string, unknown>, apply: (row: Row) => Partial<Row> = () => body) => {
  sent.push({ version, body });
  if (version !== kept.version) throw refused();
  kept = { ...kept, ...apply(kept), version: kept.version + 1 };
  if (loseAnswer) throw new TypeError('Failed to fetch');
  return structuredClone(kept);
};

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>, useRouter: () => null };
});
vi.mock('../../api/retail', async (original) => {
  const real = await original<typeof import('../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      customerAccount: () => read(),
      setCustomerAccount: (_id: string, version: number, body: { credit_limit_minor?: number; terms_days?: number }) => save(version, body, () => ({ credit_limit_minor: body.credit_limit_minor, terms_days: body.terms_days })),
      customerBalance: async () => ({ open_sales: [] }), listAccountPayments: async () => ({ items: [] }), customerStatement: async () => ({ entries: [] }), listCustomerPage: async () => ({ items: [] }),
      listCustomerGroups: async () => [await read()],
      updateCustomerGroup: (_id: string, version: number, body: { name: string; price_list_id?: string; active: boolean }) => save(version, body, () => ({ ...body, price_list_id: body.price_list_id })),
      listCategories: async () => [await read()],
      updateCategory: (_id: string, version: number, body: Record<string, unknown>) => save(version, body),
      listExpenseCategories: async () => [await read()],
      updateExpenseCategory: (_id: string, body: Record<string, unknown>, version: number) => save(version, body),
      listPriceLists: async () => [{ id: 'l1', name: 'Test Trade List', active: true, version: 1 }, { id: 'l2', name: 'Test Season List', active: true, version: 1 }],
    },
  };
});
vi.mock('../../api/approval-rules', async (original) => ({
  ...(await original<typeof import('../../api/approval-rules')>()),
  approvalRules: {
    get: () => read(),
    save: (version: number, changes: { action_type: string; on: boolean; threshold_minor?: number }[], proof: object) =>
      save(version, { changes, ...proof }, (row) => ({ rules: (row.rules as { action_type: string }[]).map((r) => ({ ...r, ...changes.find((c) => c.action_type === r.action_type) })) })),
  },
}));
vi.mock('../../api/two-step', async (original) => {
  const real = await original<typeof import('../../api/two-step')>();
  return { ...real, twoStep: { settings: () => read(), save: (version: number, choice: Parameters<typeof real.bodyOf>[0], current: Parameters<typeof real.bodyOf>[1], proof: object) => save(version, real.bodyOf(choice, current, proof)) } };
});
vi.mock('../../api/users', async (original) => ({ ...(await original<typeof import('../../api/users')>()), users: { roles: async () => [{ key: 'cashier', name: 'Cashier' }, { key: 'accountant', name: 'Accountant' }] } }));

vi.mock('../../api/insights', async (original) => {
  const real = await original<typeof import('../../api/insights')>();
  return { ...real, insights: { ...real.insights, digestSettings: () => read(), updateDigest: (body: Record<string, unknown>, version: number) => save(version, body).catch((e: Error & { code?: string }) => { throw e.code ? Object.assign(e, { code: 'version_mismatch', status: 412 }) : e; }) } };
});
vi.mock('../../api/client', async (original) => {
  const real = await original<typeof import('../../api/client')>();
  const patch = async (path: string, { params, body }: { params: { header: { 'If-Match': string } }; body: Record<string, unknown> }) => {
    try {
      return { data: await save(Number(params.header['If-Match'].replaceAll('"', '')), body), response: new Response() };
    } catch (e) {
      if (!(e as { code?: string }).code) throw e;
      return { error: { code: 'version_conflict', detail: `Changed: ${path}` }, response: new Response(null, { status: 409 }) };
    }
  };
  const api = new Proxy(real.api, { get: (target, name) => (name === 'PATCH' ? patch : name === 'GET' ? async () => ({ data: { items: [] }, response: new Response() }) : Reflect.get(target, name)) });
  return { ...real, api, fetchSettings: () => read() };
});

const { AccountScreen } = await import('./retail/account');
const { CustomerGroups } = await import('./retail/customer-groups');
const { ApprovalRulesScreen } = await import('./approval-rules/page');
const { TwoStepPolicyScreen } = await import('./two-step/page');
const { Setup } = await import('./setup');
const { DigestSettings } = await import('./insights/page');
const { CategoriesPage } = await import('./retail/catalogue-lists');
const { ExpenseListsScreen } = await import('./retail/expense-lists');

const admin = mockMe('admin');
const me = { ...admin, permissions: [...(admin.permissions ?? []), 'core.settings.manage', 'core.settings.read', 'retail.credit.manage', 'retail.pricelist.manage'], module_capabilities: { retail: ['price_lists', 'customer_accounts'] }, mfa_enabled: false };
let client: QueryClient;
function shell(ui: ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: null } as never}>{ui}</StaffContext.Provider></QueryClientProvider>);
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
/** A colleague saves, and the app reads the record again under the open form. */
async function colleague(change: Record<string, unknown>) {
  kept = { ...kept, ...change, version: kept.version + 1 };
  await act(async () => {
    await client.refetchQueries();
    await new Promise((done) => setTimeout(done, 20));
  });
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label, { selector: 'input, textarea, select' }), { target: { value } });
const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const KEPT = /while this form was open\. Nothing of yours is saved yet, and what you put in is kept\.$/;
const REFUSED = /while this form was open, so nothing was saved/;

beforeEach(() => {
  sent = [];
  loseAnswer = false;
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('a buyer\'s credit limit and terms', () => {
  it('a limit a colleague lowered stands when only the terms are changed here', async () => {
    kept = { customer_id: 'b1', name: 'Test Buyer 01', credit_limit_minor: 500000, terms_days: 30, balance_minor: 0, version: 4 };
    shell(<AccountScreen customerId="b1" me={me as never} branch={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change the limit and terms' }));
    type(/^Payment terms in days/, '14');
    await colleague({ credit_limit_minor: 100000 });
    press(/^Save$/);
    await settle();
    expect(kept.credit_limit_minor).toBe(100000);
    expect(await screen.findByText(KEPT)).toBeTruthy();
    expect(screen.getByText(says(/^Credit limit: UGX\s100,000 \(it was: UGX\s500,000\)$/))).toBeTruthy();
    expect((screen.getByLabelText(/^Payment terms in days/) as HTMLInputElement).value).toBe('14');
    press(/^Save$/);
    await waitFor(() => expect(kept.terms_days).toBe(14));
    expect(kept.credit_limit_minor).toBe(100000);
  });

  const open = async () => {
    kept = { customer_id: 'b1', name: 'Test Buyer 01', credit_limit_minor: 500000, terms_days: 30, balance_minor: 0, version: 4 };
    shell(<AccountScreen customerId="b1" me={me as never} branch={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change the limit and terms' }));
  };

  it('a limit both changed holds Save until one is chosen', async () => {
    await open();
    type(/^Credit limit/, '900,000');
    await colleague({ credit_limit_minor: 100000 });
    press(/^Save$/);
    await settle();
    expect(await screen.findByText(says(/^You: UGX\s900,000\. Saved by someone else: UGX\s100,000\.$/))).toBeTruthy();
    expect(button(/^Save$/).disabled).toBe(true);
    press(/^Show the choice/);
    expect(document.activeElement?.getAttribute('role')).toBe('alert');
    press(/^Keep mine/);
    expect(document.activeElement).toBe(button(/^Save$/));
    press(/^Save$/);
    await waitFor(() => expect(kept.credit_limit_minor).toBe(900000));
  });

  it('Use theirs leaves the colleague\'s limit as it is', async () => {
    await open();
    type(/^Credit limit/, '900,000');
    await colleague({ credit_limit_minor: 100000 });
    press(/^Save$/);
    await settle();
    press(/^Use theirs/);
    press(/^Save$/);
    await waitFor(() => expect(screen.queryByLabelText(/^Credit limit/)).toBeNull());
    expect(kept.credit_limit_minor).toBe(100000);
  });

  it('an own save whose answer was lost is saved on the next press, with nobody blamed', async () => {
    await open();
    type(/^Credit limit/, '900,000');
    loseAnswer = true;
    press(/^Save$/);
    await settle();
    loseAnswer = false;
    press(/^Save$/);
    await waitFor(() => expect(screen.queryByLabelText(/^Credit limit/)).toBeNull());
    expect(screen.queryByText(/someone else/i)).toBeNull();
    expect(kept).toMatchObject({ credit_limit_minor: 900000, version: 5 });
  });
});

describe('the approval rules', () => {
  const RULES = [
    { action_type: 'retail_sale_void', module: 'retail', label: 'Sale voids', has_amount: true, switchable: true, on: true, threshold_minor: 0 },
    { action_type: 'retail_sale_write_off', module: 'retail', label: 'Credit write-offs', has_amount: true, switchable: true, on: false, threshold_minor: 0 },
  ];
  const on = (type_: string) => (kept.rules as { action_type: string; on: boolean }[]).find((r) => r.action_type === type_)?.on;

  it('a rule a colleague switched on stays on when only another one is changed here', async () => {
    kept = { currency: 'UGX', rules: RULES, version: 4 };
    shell(<ApprovalRulesScreen />);
    fireEvent.click((await screen.findAllByRole('checkbox'))[0] as HTMLElement);
    await colleague({ rules: RULES.map((r) => (r.action_type === 'retail_sale_write_off' ? { ...r, on: true } : r)) });
    press(/^Review and save/);
    type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    await settle();
    expect(on('retail_sale_write_off')).toBe(true);
    expect(await screen.findByText(KEPT)).toBeTruthy();
    expect(screen.getByText('Credit write-offs: a second administrator when the business has two or more (it was: no second person)')).toBeTruthy();
    expect(on('retail_sale_void')).toBe(true);
    // What was chosen here is kept, over the newest rules.
    press(/^Review and save/);
    type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    await waitFor(() => expect(on('retail_sale_void')).toBe(false));
    expect(on('retail_sale_write_off')).toBe(true);
  });

  it('a rule both changed holds the save until one is chosen', async () => {
    kept = { currency: 'UGX', rules: RULES, version: 4 };
    shell(<ApprovalRulesScreen />);
    fireEvent.click((await screen.findAllByRole('checkbox'))[0] as HTMLElement);
    await colleague({ rules: RULES.map((r) => (r.action_type === 'retail_sale_void' ? { ...r, threshold_minor: 200000 } : r)) });
    press(/^Review and save/);
    type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    expect(await screen.findByText(says(/^You: no second person\. Saved by someone else: a second person from UGX\s200,000\.$/))).toBeTruthy();
    expect(button(/^Review and save/).disabled).toBe(true);
    press(/^Use theirs/);
    expect(on('retail_sale_void')).toBe(true);
    expect(screen.getByText('Nothing has changed yet.')).toBeTruthy();
  });
});

describe('who must use two-step sign-in', () => {
  it('a role a colleague added stays when only the days are changed here', async () => {
    kept = { version: 4, require_mfa_all_staff: false, require_mfa_roles: ['cashier'], mfa_grace_days: 14 };
    shell(<TwoStepPolicyScreen />);
    fireEvent.change(await screen.findByLabelText(/How long do people have/), { target: { value: '7' } });
    await colleague({ require_mfa_roles: ['accountant', 'cashier'] });
    press(/^Review and save/);
    if (screen.queryByLabelText(/^Your own password/)) type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    await settle();
    expect(kept.require_mfa_roles).toEqual(['accountant', 'cashier']);
    expect(await screen.findByText(KEPT)).toBeTruthy();
    expect(screen.getByText('Who must use it: only the roles Accountant, Cashier (it was: only the roles Cashier)')).toBeTruthy();
    press(/^Review and save/);
    if (screen.queryByLabelText(/^Your own password/)) type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    await waitFor(() => expect(kept.mfa_grace_days).toBe(7));
    expect(kept.require_mfa_roles).toEqual(['accountant', 'cashier']);
  });

  it('roles both changed hold the save until one is chosen', async () => {
    kept = { version: 4, require_mfa_all_staff: false, require_mfa_roles: ['cashier'], mfa_grace_days: 14 };
    shell(<TwoStepPolicyScreen />);
    await waitFor(() => expect((screen.getByRole('radio', { name: /Required for everyone/ }) as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('radio', { name: /Required for everyone/ }));
    await colleague({ require_mfa_roles: ['accountant', 'cashier'] });
    press(/^Review and save/);
    if (screen.queryByLabelText(/^Your own password/)) type(/^Your own password/, 'Test-Password-1');
    press(/^Yes, save this/);
    expect(await screen.findByText('You: everyone. Saved by someone else: only the roles Accountant, Cashier.')).toBeTruthy();
    expect(button(/^Review and save/).disabled).toBe(true);
    press(/^Keep mine/);
    expect(document.activeElement).toBe(button(/^Review and save/));
  });

  it('nothing touched here: the page follows the newest, and there is nothing to save', async () => {
    kept = { version: 4, require_mfa_all_staff: false, require_mfa_roles: [], mfa_grace_days: 14 };
    shell(<TwoStepPolicyScreen />);
    await waitFor(() => expect((screen.getByRole('radio', { name: /Optional/ }) as HTMLInputElement).checked).toBe(true));
    await colleague({ require_mfa_all_staff: true });
    expect((screen.getByRole('radio', { name: /Required for everyone/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Nothing has changed yet.')).toBeTruthy();
  });
});

describe('a customer group', () => {
  it('a price list a colleague gave stands when only the name is changed here', async () => {
    kept = { id: 'g1', name: 'Test Traders', price_list_id: 'l1', price_list: 'Test Trade List', active: true, customer_count: 2, version: 2 };
    shell(<CustomerGroups />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Test Traders' }));
    type(/^Name$/, 'Test Traders Two');
    await colleague({ price_list_id: 'l2', price_list: 'Test Season List' });
    press(/^Save$/);
    await settle();
    expect(kept.price_list_id).toBe('l2');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    type(/^Name$/, 'Test Traders Two');
    press(/^Save$/);
    await waitFor(() => expect(kept.name).toBe('Test Traders Two'));
    expect(kept.price_list_id).toBe('l2');
  });
});

describe('the business settings', () => {
  const SETTINGS = { version: 4, display_name: 'Test Trading Co', receipt_footer: 'Thank you', theme_primary: '', setup_dismissed: true };

  it('a receipt footer a colleague wrote stands when only the name is changed here', async () => {
    kept = { ...SETTINGS };
    shell(<Setup />);
    await screen.findByLabelText(/^Business name/, { selector: 'input' });
    await settle();
    type(/^Business name/, 'Test Trading Two');
    await colleague({ receipt_footer: 'Returns within 7 days' });
    press(/^Save$/);
    await settle();
    expect(kept.receipt_footer).toBe('Returns within 7 days');
    // Right above Save, wherever the person pressed it from (review of #1564).
    const notice = (await screen.findByText(REFUSED)).closest('[role=alert]') as HTMLElement;
    expect(notice.nextElementSibling?.classList.contains('action-bar')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(screen.getByText(/You had chosen: business name Test Trading Two\./)).toBeTruthy();
    press(/^Save$/);
    expect(await screen.findByText(/or tap Undo\./)).toBeTruthy();
    await settle();
    type(/^Business name/, 'Test Trading Two');
    press(/^Save$/);
    await waitFor(() => expect(kept.display_name).toBe('Test Trading Two'));
    expect(kept.receipt_footer).toBe('Returns within 7 days');
  });

  it('a new logo, or another setting, does not stop the save', async () => {
    kept = { ...SETTINGS };
    shell(<Setup />);
    await screen.findByLabelText(/^Business name/, { selector: 'input' });
    await settle();
    type(/^Business name/, 'Test Trading Two');
    await colleague({ logo_document_id: 'd1', reports_enabled: true });
    press(/^Save$/);
    await waitFor(() => expect(kept.display_name).toBe('Test Trading Two'));
    expect(screen.queryByText(REFUSED)).toBeNull();
  });
});

describe('the daily digest', () => {
  it('an address a colleague added stays when only the hour is changed here', async () => {
    kept = { version: 2, enabled: true, email_recipients: ['a@example.test'], send_hour: 7 };
    shell(<DigestSettings />);
    fireEvent.change(await screen.findByLabelText(/^Send at or after/), { target: { value: '9' } });
    await colleague({ email_recipients: ['a@example.test', 'b@example.test'] });
    press(/^Save$/);
    await settle();
    expect(kept.email_recipients).toEqual(['a@example.test', 'b@example.test']);
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    // Save again without putting it in again: nothing is sent, and it says so.
    press(/^Save$/);
    await settle();
    expect(sent).toHaveLength(1);
    expect(screen.getByText('Nothing is saved yet.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Send at or after/), { target: { value: '9' } });
    press(/^Save$/);
    await waitFor(() => expect(kept.send_hour).toBe(9));
    expect(kept.email_recipients).toEqual(['a@example.test', 'b@example.test']);
  });

  it('Save with nothing changed sends nothing and says so', async () => {
    kept = { version: 2, enabled: true, email_recipients: ['a@example.test'], send_hour: 7 };
    shell(<DigestSettings />);
    await screen.findByLabelText(/^Send at or after/);
    press(/^Save$/);
    expect(await screen.findByText('Nothing to save.')).toBeTruthy();
    expect(sent).toHaveLength(0);
  });
});

describe('an own save whose answer was lost', () => {
  it('addresses given back in another order are saved, with nobody blamed', async () => {
    kept = { version: 2, enabled: true, email_recipients: ['a@example.test'], send_hour: 7 };
    shell(<DigestSettings />);
    await screen.findByLabelText(/^Send at or after/);
    type(/^Email/, 'b@example.test  a@example.test');
    loseAnswer = true;
    press(/^Save$/);
    await settle();
    loseAnswer = false;
    kept = { ...kept, email_recipients: ['a@example.test', 'b@example.test'] };
    press(/^Save$/);
    await settle();
    expect(screen.queryByText(/someone else/i)).toBeNull();
    expect(kept.version).toBe(3);
  });

  it('a new name of a category too', async () => {
    kept = { id: 'c1', name: 'Test Cables', active: true, product_count: 1, version: 3 };
    shell(<CategoriesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Test Cables' }));
    type(/^New name/, 'Test Wires');
    loseAnswer = true;
    press(/^Save name/);
    await settle();
    loseAnswer = false;
    press(/^Save name/);
    await waitFor(() => expect(screen.queryByLabelText(/^New name/)).toBeNull());
    expect(kept).toMatchObject({ name: 'Test Wires', version: 4 });
  });
});

describe('a new name for a category', () => {
  it('a colleague\'s new name is not written over without a word', async () => {
    kept = { id: 'c1', name: 'Test Cables', active: true, product_count: 1, version: 3 };
    shell(<CategoriesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Test Cables' }));
    type(/^New name/, 'Test Wires');
    await colleague({ name: 'Test Cables and wires' });
    press(/^Save name/);
    await settle();
    expect(kept.name).toBe('Test Cables and wires');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: name Test Wires\./)).toBeTruthy();
  });

  it('an expense category too, and an untouched box follows the newest name with nothing to save', async () => {
    kept = { id: 'e1', name: 'Test Transport', active: true, items: [], version: 3 };
    shell(<ExpenseListsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Test Transport/ }));
    await colleague({ name: 'Test Travel' });
    const box = () => screen.getByLabelText(/^Rename /) as HTMLInputElement;
    expect(box().value).toBe('Test Travel');
    expect((screen.getByRole('button', { name: 'Save name' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'Test Fuel' } });
    await colleague({ name: 'Test Travel and fuel' });
    press(/^Save name/);
    await settle();
    expect(kept.name).toBe('Test Travel and fuel');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
  });
});
