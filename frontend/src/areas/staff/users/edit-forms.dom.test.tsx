// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaffUser } from '../../../api/users';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1436: a staff member's contact and roles, open here while another administrator changes the same person. The stand-in server
// keeps the person with their version and refuses a save over an older one. A role given back or taken away by an old form is a
// permission fault, so the roles go with the version too. Every name and number is invented.

vi.setConfig({ testTimeout: 20000 });

let kept: StaffUser & { version: number };
let calls = 0;
const { UsersError } = await vi.importActual<typeof import('../../../api/users')>('../../../api/users');
const refuse = (version: unknown) => {
  calls++;
  if (version !== kept.version) throw new UsersError('Changed by someone else.', 409, 'version_conflict');
};
const ROLES = [{ key: 'tenant_admin', name: 'Tenant admin' }, { key: 'cashier', name: 'Cashier' }, { key: 'accountant', name: 'Accountant' }];

vi.mock('../../../api/users', async (original) => {
  const real = await original<typeof import('../../../api/users')>();
  return {
    ...real,
    users: {
      ...real.users,
      list: async () => [{ ...kept }],
      get: async () => ({ ...kept }),
      roles: async () => ROLES,
      branches: async () => [{ id: 'b1', code: 'HQ', name: 'Head office', status: 'active' }],
      update: async (_id: string, version: number, body: { full_name?: string; phone?: string; email?: string }) => {
        refuse(version);
        kept = { ...kept, ...(body.full_name ? { full_name: body.full_name } : {}), ...(body.phone ? { phone_e164: body.phone } : {}), ...(body.email ? { email: body.email } : {}), version: kept.version + 1 };
        return { ...kept };
      },
      // Before #1436 there was no version among the arguments: the roles were then taken whatever had changed.
      setRoles: async (_id: string, ...args: unknown[]) => {
        if (args.length === 2) refuse(args[0]);
        kept = { ...kept, roles: args.at(-1) as StaffUser['roles'], version: kept.version + 1 };
        return { ...kept };
      },
    },
  };
});
vi.mock('../../../app/branding', () => ({ useShellBrand: () => ({ name: 'Test Trading Co' }) }));
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>, useRouter: () => null };
});

const { UsersScreen } = await import('./page');

let client: QueryClient;
beforeEach(async () => {
  calls = 0;
  kept = { id: 'u2', full_name: 'Test Cashier 02', phone_e164: '+256700000002', email: 'cashier02@example.com', status: 'active', roles: [{ role_key: 'cashier' }], version: 5 };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const me = { ...mockMe('admin'), permissions: ['core.users.read', 'core.users.manage', 'core.branches.read'], user_id: 'u-self', is_owner: true };
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: null }}><UsersScreen /></StaffContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByText('Test Cashier 02');
});
afterEach(cleanup);

async function colleague(change: Partial<StaffUser>) {
  kept = { ...kept, ...change, version: kept.version + 1 };
  await act(async () => {
    await client.refetchQueries({ queryKey: ['staff-users'] });
    await new Promise((done) => setTimeout(done, 20)); // the screen draws it
  });
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const REFUSED = /while this form was open, so nothing was saved/;

describe('a person\'s phone and email', () => {
  it('a colleague\'s new phone stands when only the email is changed here', async () => {
    press(/^Change email or phone/);
    fireEvent.change(screen.getByLabelText(/^Email address/), { target: { value: 'new02@example.com' } });
    await colleague({ phone_e164: '+256700000077' });
    press(/^Save$/);
    await settle();
    expect(kept.phone_e164).toBe('+256700000077');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: email new02@example\.com\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Email address/), { target: { value: 'new02@example.com' } });
    press(/^Save$/);
    await waitFor(() => expect(kept.email).toBe('new02@example.com'));
    expect(kept.phone_e164).toBe('+256700000077');
  });
});

describe('a person\'s roles', () => {
  it('a role a colleague took away is not given back by a form opened before', async () => {
    kept = { ...kept, roles: [{ role_key: 'cashier' }, { role_key: 'accountant' }], version: 6 };
    await act(async () => void (await client.refetchQueries({ queryKey: ['staff-users'] })));
    press(/^Change roles/);
    await colleague({ roles: [{ role_key: 'cashier' }] });
    press(/^Save the roles/);
    await settle();
    expect(kept.roles).toEqual([{ role_key: 'cashier' }]);
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: Cashier, .*; Accountant, /)).toBeTruthy();
  });

  it('a new phone saved by a colleague does not stop the roles', async () => {
    kept = { ...kept, roles: [{ role_key: 'accountant' }] };
    await act(async () => void (await client.refetchQueries({ queryKey: ['staff-users'] })));
    press(/^Change roles/);
    fireEvent.click(screen.getByRole('checkbox', { name: /^Every / }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Head office/ }));
    await colleague({ phone_e164: '+256700000077' });
    press(/^Save the roles/);
    await waitFor(() => expect(kept.roles).toEqual([{ role_key: 'accountant', branch_id: 'b1' }]));
    expect(kept.phone_e164).toBe('+256700000077');
    expect(calls).toBe(2);
  });
});
