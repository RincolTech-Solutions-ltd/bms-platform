import type { ReactElement } from 'react';
import type { AgencyDay } from '../api/agency';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { AgencyDayPage, AgencyDays } from '../areas/staff/agency/days';
import { AgencyLines } from '../areas/staff/agency/lines';
import { LINES_KEY } from '../areas/staff/agency/state';
import { AgencyToday } from '../areas/staff/agency/today';
import { describeTours } from './test-kit';
import { AGENCY_TOURS } from './tours-agency';

// One test per page tour of agent banking (issue #1878, ADR-049): render the page as the user the tour is for and prove every
// step's anchor is on it. Fabricated users, lines and round amounts only.

const base = mockMe('owner') as Me;
const OWNER = { ...base, permissions: [...(base.permissions ?? []), 'core.agency.count', 'core.agency.read_all'] } as Me;
const COUNTER = { ...base, full_name: 'Test Counter 01', permissions: ['core.agency.count'] } as Me;

const count = { revision: 1, cash_minor: 100000, floats: [], total_minor: 100000, counted_at: '2026-12-16T05:00:00Z', earlier: [] };
const DAY: AgencyDay = {
  day_id: 'd0000000-0000-4000-8000-000000000001',
  branch_id: 'b1',
  business_date: '2026-12-16',
  currency: 'UGX',
  state: 'closed',
  lines: [],
  movements: [],
  morning: count,
  evening: count,
  sums: { start_minor: 100000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 100000, counted_minor: 100000, difference_minor: 0, result: 'correct' },
  may_correct_morning: true,
  may_correct_evening: true,
};

function screen(path: string): ReactElement {
  switch (path) {
    case '/staff/agency': return <AgencyToday />;
    case '/staff/agency/days': return <AgencyDays />;
    case '/staff/agency/days/$dayId': return <AgencyDayPage dayId={DAY.day_id as string} />;
    case '/staff/agency/lines': return <AgencyLines />;
    default: return <></>;
  }
}

describeTours(
  'agent banking',
  AGENCY_TOURS,
  {
    'page-agency': [OWNER, COUNTER],
    'page-agency-days': [OWNER, COUNTER],
    'page-agency-day': [OWNER],
    'page-agency-lines': [OWNER],
  },
  screen,
  (client) => {
    client.setQueryData(LINES_KEY, [{ id: 'l1', name: 'Test Bank A', active: true }]);
    client.setQueryData(['agency', 'day-page', DAY.day_id], DAY);
  },
);
