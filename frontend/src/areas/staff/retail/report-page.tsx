import { useRouter } from '@tanstack/react-router';
import { Fragment, useEffect, useState, type FunctionComponent } from 'react';
import { stepKey } from '../../../app/back';

/**
 * How often the menu's link opened the report that is already open (issue #1861). The router then only changes the address, and the page
 * would go on from where it stood with an address that says nothing. A step written by the page itself (a level, a sheet) is in the browser
 * when the router hears of it; one of the router's own is written just after.
 */
function useOpenedAgain(): number {
  const router = useRouter({ warn: false });
  const [times, setTimes] = useState(0);
  useEffect(() => {
    if (!router) return;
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
  }, [router]);
  return times;
}

/**
 * A report that opens on the days or on its steps, as this person last tapped on this phone (issue #1873). The menu's link to the open
 * report starts it again as it opens from any other page: on that view, at its start.
 */
export function reportPage(Page: FunctionComponent): FunctionComponent {
  return function ReportPage() {
    const again = useOpenedAgain();
    return <Fragment key={again}><Page /></Fragment>;
  };
}
