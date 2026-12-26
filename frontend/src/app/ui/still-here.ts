import { useNavigate, useRouter } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useOnScreen } from './edit-form';

// Issue #1568 (ADR-239): a save runs on when the person goes to another page, and what the form gave it to do afterwards still runs. By
// then the screen may show another record with something half typed in it, so a form that leaves its page once it has saved does so only
// while it is still there.

/** Runs what it is given only while the component is on the screen and the person is not already on the way to another page. */
export function useWhileHere(): (then: () => void) => void {
  const onScreen = useOnScreen();
  const router = useRouter({ warn: false });
  return useCallback((then) => {
    const { location, resolvedLocation } = router?.state ?? {};
    // A page still being fetched: the old one is drawn until it is here.
    const leaving = resolvedLocation !== undefined && location?.pathname !== resolvedLocation.pathname;
    if (onScreen() && !leaving) then();
  }, [onScreen, router]);
}

/** `useNavigate` for a form that goes to what it saved. */
export function useNavigateHere(): ReturnType<typeof useNavigate> {
  const navigate = useNavigate();
  const whileHere = useWhileHere();
  return useCallback((to: Parameters<typeof navigate>[0]) => {
    let went = Promise.resolve();
    whileHere(() => { went = navigate(to); });
    return went;
  }, [navigate, whileHere]) as ReturnType<typeof useNavigate>;
}
