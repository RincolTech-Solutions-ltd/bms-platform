import { useRouter } from '@tanstack/react-router';
import { Fragment, useEffect, useRef, useState, type FunctionComponent } from 'react';
import { stepKey } from '../../../app/back';
import { useOptionalStaff } from '../context';
import { opensByLevels } from './reports-open';

/**
 * How often the menu's link opened the report that is already open (issue #1861). The router then only changes the address, and the page
 * would go on from where it stood with an address that says nothing. A step written by the page itself (a level, a sheet) is in the browser
 * when the router hears of it; one of the router's own is written just after.
 */
function useOpenedAgain(on: boolean): number {
  const router = useRouter({ warn: false });
  const [times, setTimes] = useState(0);
  useEffect(() => {
    if (!on || !router) return;
    const page = router.history.location.pathname;
    let live = true;
    const stop = router.history.subscribe(({ location, action }) => {
      const byLink = (action.type === 'PUSH' || action.type === 'REPLACE') && stepKey(window.history.state) !== stepKey(location.state);
      // Once the browser has the address too: the page reads it there.
      if (byLink && location.pathname === page && location.search === '') queueMicrotask(() => { if (live) setTimes((n) => n + 1); });
    });
    return () => {
      live = false;
      stop();
    };
  }, [on, router]);
  return times;
}

/**
 * A report whose opening is the business's choice (issue #1861, ADR-259). While the person's details are still on their way the choice is not
 * known, so the page waits, and is never drawn by the days first to jump to the levels. By the levels, the menu's link to the open report
 * starts it at its first level, as it does from any other page.
 */
export function reportPage(Page: FunctionComponent): FunctionComponent {
  return function ReportPage() {
    const staff = useOptionalStaff();
    const again = useOpenedAgain(staff !== null && opensByLevels(staff.me));
    const known = useRef(false);
    if (!staff?.detailsComing) known.current = true;
    if (!known.current) return <p className="loading">Loading</p>;
    return <Fragment key={again}><Page /></Fragment>;
  };
}
