import { describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { staffMenu } from './menu';
import { PAGE_HOME, litRow, withHomes } from './page-home';
import { SCREENS } from './retail/permissions';

// Issue #1505: the menu always lights the page the person is on, one row and never none, on a record and on a form too.

const owner = mockMe('admin') as Me;
const rows = staffMenu(owner, { sells: true }).flatMap((g) => g.links);
const lit = (pathname: string, more: { search?: Record<string, unknown>; hash?: string } = {}) => rows.find((r) => keyFor(r) === litRow(rows, { pathname, ...more }))?.label;
const keyFor = (r: (typeof rows)[number]) => litRow([r], { pathname: r.to, search: r.search, hash: r.hash });

describe('the lit row of the menu', () => {
  it('lights a row on every page of the shop', () => {
    expect(SCREENS.map((s) => s.path.split('?')[0]!).filter((p) => !lit(p))).toEqual([]);
  });

  it('lights the page a record or a form belongs to', () => {
    expect(lit('/staff/retail/stock')).toBe('My stock');
    expect(lit('/staff/retail/stock/')).toBe('My stock');
    expect(lit('/staff/retail/expenses/new')).toBe(lit('/staff/retail/expenses'));
    expect(lit('/staff/retail/expenses-report')).toBe(lit('/staff/retail/expenses'));
    expect(lit('/staff/retail/some-page-with-no-row')).toBe('Retail');
    expect(lit('/staff')).toBe('Home');
    expect(lit('/staff/setup-of-something-new')).toBe('Home');
  });

  it('lights no row on the help, the feedback and Notifications where no row names them: they light their own control', () => {
    const laptop = rows.filter((r) => !r.to.startsWith('/staff/help'));
    expect(['/staff/help', '/staff/help/record-a-sale', '/staff/feedback', '/staff/notifications'].map((p) => litRow(laptop, { pathname: p }))).toEqual(['', '', '', '']);
  });

  it('lights the help row of the drawer on the help and on an answer', () => {
    expect(lit('/staff/help/record-a-sale')).toBe('How do I...?');
  });

  it('sends every page home without going round in circles', () => {
    for (const page of Object.keys(PAGE_HOME)) {
      const chain = withHomes(`${page}/one`);
      expect(new Set(chain).size, page).toBe(chain.length);
      expect(chain.length, page).toBeGreaterThan(1);
    }
  });
});
