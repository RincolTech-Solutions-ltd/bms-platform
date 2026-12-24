import { Link, useRouter } from '@tanstack/react-router';
import type { Me } from '../../api/client';
import { NoAccess } from '../../app/ui/EmptyState';
import { ReportHead } from '../../app/ui/ReportHead';
import { useIsPhone } from '../../components/side-menu';
import { useStaff } from './context';
import { labelOf, type CapabilityKey } from './retail/capabilities-state';
import { OPENED_BY_OPERATOR, SCREEN_CAPABILITY, SETTINGS_MANAGE, canUse, hasAnyRetailPermission, permissionsOf, type RetailScreen } from './retail/permissions';

// What a page says when it does not open (issue #1412, docs/ui-rules.md rule 63). Two different things stop a page, and each has its
// own words. The business has the feature switched off: the page says so, and whoever may switch it on gets a button to that very
// switch, since Staff users cannot help them. The person has no right to the page: NoAccess, as before, whatever the switch says, so a
// person without the right learns nothing about what the business has on. This only chooses words: canUse, the show functions and
// the server's checks decide what opens, and they are as they were.

type Session = Me & { modules?: string[] };

export interface Off {
  /** The feature or module by the name its switch has: "Customer returns". */
  name: string;
  /** One thing (is, it) or several (are, them). */
  one: boolean;
  /** Where it is switched on, in words, with its address; null while only the operator can. */
  at: { place: string; to: string; hash: string; button?: string } | null;
  /** This person may use that switch. */
  mine: boolean;
}

/** The feature names that are one thing; every other switch is named in the plural. */
const ONE: readonly string[] = ['transfer_receipt'];

const lacks = (me: Session, module: string): boolean => me.modules !== undefined && !me.modules.includes(module);

const moduleOff = (me: Session, name: string): Off => ({
  name,
  one: true,
  at: { place: 'Business set-up', to: '/staff/setup', hash: 'plan', button: 'See Plan and modules' },
  // Only the Owner adds a module (ADR-073), and not always at once: Rincol Tech may have to answer, or the subscription has ended.
  mine: me.is_owner === true && permissionsOf(me).includes(SETTINGS_MANAGE),
});

function capabilityOff(me: Session, key: string): Off {
  if (OPENED_BY_OPERATOR.includes(key)) return { name: 'The evening report', one: true, at: null, mine: false };
  return {
    name: labelOf(key as CapabilityKey),
    one: ONE.includes(key),
    at: { place: 'Retail settings', to: '/staff/retail/settings', hash: `cap-${key}` },
    mine: permissionsOf(me).includes(SETTINGS_MANAGE),
  };
}

/** The session as it would be with one retail feature on, to ask the page's own check what else it needs. */
const withFeature = (me: Session, key: string): Session => ({
  ...me,
  module_capabilities: { ...me.module_capabilities, retail: [...(me.module_capabilities?.retail ?? []), key] },
});

/**
 * What is switched off for a retail page this person could open otherwise, or null: the page is open to them, or they have no right
 * to it. `may` is the page's own check where it is not canUse.
 */
export function retailOff(me: Session, screen: RetailScreen, may: (me: Session) => boolean = (who) => canUse(who, screen)): Off | null {
  const key = SCREEN_CAPABILITY[screen];
  const would = may(key ? withFeature(me, key) : me);
  if (lacks(me, 'retail')) return would || me.is_owner === true ? moduleOff(me, 'Shop') : null;
  return key && would && !may(me) ? capabilityOff(me, key) : null;
}

/** The same for the Retail page itself, which opens for any right in the shop. */
export function retailHomeOff(me: Session): Off | null {
  return lacks(me, 'retail') && (hasAnyRetailPermission(me) || me.is_owner === true) ? moduleOff(me, 'Shop') : null;
}

/** The same for a page of the lending module; `may` is the page's own check. The owner of a business without lending may hold no lending permission yet. */
export function lendingOff(me: Session, may: (me: Session) => boolean): Off | null {
  if (!lacks(me, 'lending')) return null;
  return may({ ...me, modules: [...(me.modules ?? []), 'lending'] }) || me.is_owner === true ? moduleOff(me, 'Lending') : null;
}

export function SwitchedOff({ off }: { off: Off }) {
  const router = useRouter({ warn: false });
  const { name, one, at, mine } = off;
  const them = one ? 'it' : 'them';
  const to = mine && at ? at : null;
  const label = to?.button ?? (to ? `Switch ${them} on in ${to.place}` : 'Go to Home');
  const href = to ? to.to : '/staff';
  return (
    <div className="empty-line" role="status" data-testid="switched-off">
      <p>
        {name} {one ? 'is' : 'are'} switched off for this business.
        {!to && (at ? ` Ask the owner to switch ${them} on in ${at.place}.` : ` Ask Rincol Tech to open ${them} for you.`)}
      </p>
      {router ? <Link className="btn" to={href as never} hash={to?.hash}>{label}</Link> : <a className="btn" href={to ? `${href}#${to.hash}` : href}>{label}</a>}
    </div>
  );
}

/** Why the page does not open: switched off, or no right to it. `what` as NoAccess has it ("add members"). */
export function Refused({ off, what }: { off: Off | null; what?: string }) {
  return off ? <SwitchedOff off={off} /> : <NoAccess what={what} />;
}

/** The title of a page that does not open: in one small row on a phone, whatever top the open page has. */
export function RefusedTitle({ title }: { title: string }) {
  return useIsPhone() ? <ReportHead title={title} /> : <h1>{title}</h1>;
}

/** A whole page that does not open. */
export function RefusedPage({ title, off, className = 'rt' }: { title: string; off: Off | null; className?: string }) {
  return (
    <main className={className}>
      <RefusedTitle title={title} />
      <Refused off={off} />
    </main>
  );
}

/** A retail page that does not open, by its screen. */
export function RetailRefused({ title, screen, may }: { title: string; screen: RetailScreen; may?: (me: Session) => boolean }) {
  const { me } = useStaff();
  return <RefusedPage title={title} off={retailOff(me, screen, may)} />;
}
