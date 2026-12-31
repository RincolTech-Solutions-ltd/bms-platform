import { useRouterState } from '@tanstack/react-router';

/**
 * The address of the page that is drawn now, without a slash at its end. The router's `location` is already the next page's while the page
 * before is still on screen and being tapped (its code or its data is on the way), so what must come in together with a page follows this.
 */
export const useDrawnPage = (): string =>
  useRouterState({ select: (state) => (state.matches.at(-1)?.pathname ?? state.location.pathname).replace(/(.)\/+$/, '$1') });
