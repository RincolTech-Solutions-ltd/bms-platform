import type { Me } from '../../api/client';
import { showInvestments } from './lending/investment-state';
import { showCollateral, showMembers } from './lending/member-permissions';
import { showLending } from './lending/permissions';
import { showSavings } from './lending/savings-permissions';
import { showRetail } from './retail/permissions';

// Which tabs a business that only lends has at the bottom of a phone (issue #1404, ADR-219), with no screen loaded: the tab bar
// (tabs.tsx) draws them and the tours (tour/tours.ts) name them from this one list.

/** A business that lends and has no shop. One with both keeps the shop's tabs, whatever this person may open. */
export function lenderOnly(me: Me): boolean {
  const { modules } = me as Me & { modules?: string[] };
  return modules ? modules.includes('lending') && !modules.includes('retail') : !showRetail(me) && showLending(me);
}

export type LenderTabId = 'home' | 'loans' | 'members' | 'savings' | 'investments' | 'collateral';

/**
 * Home, Loans, Members and Savings, each only for who may open it; More always comes after them. Where the person has no savings
 * to open, the next lending list they may open takes its place: Investments, then Collateral. Never more than five with More,
 * which is what fits at 360px with 48px targets.
 */
export function lenderTabs(me: Me): { id: LenderTabId; label: string }[] {
  const fourth = showSavings(me) ? { id: 'savings' as const, label: 'Savings' }
    : showInvestments(me) ? { id: 'investments' as const, label: 'Investments' }
      : showCollateral(me) ? { id: 'collateral' as const, label: 'Collateral' } : null;
  return [
    { id: 'home', label: 'Home' },
    ...(showLending(me) ? [{ id: 'loans' as const, label: 'Loans' }] : []),
    ...(showMembers(me) ? [{ id: 'members' as const, label: 'Members' }] : []),
    ...(fourth ? [fourth] : []),
  ];
}
