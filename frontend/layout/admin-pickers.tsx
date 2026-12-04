import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { StaffUser } from '../src/api/users';
import { DataPicker } from '../src/app/ui/DataPicker';
import { ConfirmPanel } from '../src/areas/platform/operator-parts';
import { RolePick } from '../src/areas/staff/users/role-pick';
import { TransferOwner } from '../src/areas/staff/users/transfer-owner';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page admin-pickers.layout.test.ts lays out in a real browser (issue #1008): the real screens of the admin area on the shared
// data picker, one at a time by ?screen= (role, plan, owner). Every name is invented. ?font= scales the root font size.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const ROLES = [
  { key: 'cashier', label: 'Cashier', about: 'Takes and records money at the counter: repayments, deposits and withdrawals.' },
  { key: 'tenant_admin', label: 'Administrator', about: 'Runs the whole business account.' },
  { key: 'retail_sales', label: 'Sales person', about: 'Sells in their shops, checks stock and takes buyers\' payment.' },
];
const BRANCHES = [{ id: 'b1', name: 'Test Branch One', code: 'ONE', status: 'active' }, { id: 'b2', name: 'Test Store With A Long Name', code: 'LNG', status: 'active', sells_goods: false }];
const PLANS = Array.from({ length: 12 }, (_, i) => ({ value: `p${i}`, label: `Test Plan ${String.fromCharCode(65 + i)}`, hint: '3 branches, 10 staff; UGX 50,000 a month' }));
const ADMINS = Array.from({ length: 5 }, (_, i) => ({ id: `u${i}`, full_name: `Test Admin ${i + 1}`, email: `admin${i + 1}@example.test`, status: 'active' }) as StaffUser);

function Role() {
  const [state, setState] = useState({ roleKey: '', branchIds: [] as string[] });
  return (
    <ul className="stack" style={{ padding: 0, listStyle: 'none' }}>
      <li className="card">
        <RolePick roles={ROLES} branches={BRANCHES} {...state} onChange={setState} problem={state.roleKey === '' ? 'Choose what this person will do.' : undefined} />
      </li>
    </ul>
  );
}

function Plan() {
  const [plan, setPlan] = useState('');
  return (
    <main>
      <ConfirmPanel id="plan-confirm" sentence="Choose the new plan." confirm="Yes, change the plan" busy={false} onConfirm={() => undefined} onCancel={() => undefined}>
        <div>
          <DataPicker id="plan-pick" label="New plan" noun={{ one: 'plan', many: 'plans' }} options={PLANS} value={plan} onChange={setPlan} />
        </div>
      </ConfirmPanel>
    </main>
  );
}

function Owner() {
  return (
    <main>
      <TransferOwner targets={ADMINS} mfaEnabled onSend={async () => null} onCancel={() => undefined} />
    </main>
  );
}

const screen = query.get('screen');
createRoot(document.getElementById('root') as HTMLElement).render(screen === 'plan' ? <Plan /> : screen === 'owner' ? <Owner /> : <Role />);
