import { mayCount, maySeeAll, READ_ALL } from '../areas/staff/agency/state';
import type { Tour } from './model';

// Page tours of agent banking and mobile money (issue #1878, ADR-260, ADR-049): Today, the days, one day, and the banks and
// networks. Short, plain words, say what to tap. tours-agency.test.tsx renders each page and fails if an anchor is missing.

export const agencyTodayPage: Tour = {
  id: 'page-agency',
  version: 1,
  audience: mayCount,
  autoStart: false,
  page: '/staff/agency',
  steps: [
    { id: 'today', target: 'agency-today', title: 'One thing at a time', body: 'Count the cash and every float in the morning. During the day, tap Money put in or taken out when money comes or goes. In the evening count again: the page says All correct, or how much is missing or extra. Typed a count wrong? Tap Put the count right the same day.' },
    { id: 'days', target: 'agency-days-link', title: 'Earlier days', body: 'Tap Days to see each day, short or over, and who closed it.' },
    { id: 'lines', target: 'agency-lines-link', needs: [READ_ALL], title: 'Banks and networks', body: 'Tap here to add a bank or network, rename one, or stop one you no longer use.' },
  ],
};

export const agencyDaysPage: Tour = {
  id: 'page-agency-days',
  version: 1,
  audience: mayCount,
  autoStart: false,
  page: '/staff/agency/days',
  steps: [
    { id: 'month', target: 'agency-month', title: 'A month at a time', body: 'The arrows move a month back or forward. On top: the month\'s short, over and commission.' },
    { id: 'rows', target: 'agency-days', title: 'A row a day', body: 'Each day says All correct, missing or extra, and who closed it. Not closed means the evening was never counted. Tap a day to see its counts.' },
  ],
};

export const agencyDayPage: Tour = {
  id: 'page-agency-day',
  version: 1,
  audience: mayCount,
  autoStart: false,
  page: '/staff/agency/days/$dayId',
  steps: [
    { id: 'day', target: 'agency-day', title: 'The whole day', body: 'The answer, the morning count, the money put in or taken out, and the evening count, each with who and when. A count put right keeps the earlier one under it.' },
    { id: 'move', target: 'agency-day-move', optional: true, title: 'Add money nobody typed', body: 'Money put in or taken out that was left out on the day. The owner adds it here, and the answer is worked out again.' },
    { id: 'fix', target: 'agency-day-fix', optional: true, title: 'Put a count right', body: 'Tap here to change the morning or the evening count. The one who counted may on the day they counted; after that the owner.' },
  ],
};

export const agencyLinesPage: Tour = {
  id: 'page-agency-lines',
  version: 1,
  audience: maySeeAll,
  autoStart: false,
  page: '/staff/agency/lines',
  steps: [
    { id: 'list', target: 'agency-line-list', title: 'Your banks and networks', body: 'Change a name and tap Save the name. Tap Stop using it for one you no longer use. It is still counted that evening, then left out.' },
    { id: 'add', target: 'agency-line-add', title: 'Add one', body: 'Type the name of a bank or mobile money network your counter holds a float on, then tap Add.' },
  ],
};

export const AGENCY_TOURS: readonly Tour[] = [agencyTodayPage, agencyDaysPage, agencyDayPage, agencyLinesPage];
