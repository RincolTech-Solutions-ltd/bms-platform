import { useNavigate, useRouter } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useOnScreen } from './edit-form';

// Issue #1568 (ADR-239): a save runs on when the person goes to another page, and what the form gave it to do afterwards still runs. By
// then the screen may show another record with something half typed in it, so a form that leaves its page once it has saved does so only
// while it is still there.

type Where = { state: { location: { pathname: string }; resolvedLocation?: { pathname: string } } };

/** True while the next page is still being fetched: the old one is drawn until it is here. */
export function isLeaving(router: Where | undefined): boolean {
  const { location, resolvedLocation } = router?.state ?? {};
  return resolvedLocation !== undefined && location?.pathname !== resolvedLocation.pathname;
}

/** Whether the component is on the screen and the person is not already on the way to another page. */
export function useStillHere(): () => boolean {
  const onScreen = useOnScreen();
  const router = useRouter({ warn: false }) as Where | undefined;
  return useCallback(() => onScreen() && !isLeaving(router), [onScreen, router]);
}

/** Runs what it is given only while {@link useStillHere} holds. */
export function useWhileHere(): (then: () => void) => void {
  const here = useStillHere();
  return useCallback((then) => {
    if (here()) then();
  }, [here]);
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
