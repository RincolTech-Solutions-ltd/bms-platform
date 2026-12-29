import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { getAccessToken, openMainAddress, refreshFailedOffline, refreshSession } from '../auth/session';
import { icons } from '../components/icons';
import { illustrations } from '../components/illustrations';
import { BrandLoader } from '../components/states';
import { BRANDING_QUERY, useShellBrand } from './branding';
import { classifyHost, loadHostConfig } from './hosts';
import { openScreen } from './screen-files';
import { fileWithin } from './stale-app';
import { LogoImg } from './shell';

// The public landing page (#99, #106). On a tenant host its copy, module cards and buttons follow
// the modules the tenant has switched on, read from the public GET /api/v1/branding: a retail only
// tenant is never promised members or loans, nor shown the Member portal button. The platform host
// offers sign-up and finding your sign-in page, with operator sign-in as a quiet footer link (#89, #155); an unknown host
// shows a short hero.

export type LandingCard = { key: string; icon: keyof typeof icons; title: string; text: string };

export type LandingCopy = { lead: string; cards: LandingCard[]; memberPortal: boolean };

const STAFF_CARD: LandingCard = {
  key: 'staff',
  icon: 'user',
  title: 'Staff',
  text: 'Sign in with the email or phone and the password from your invitation.',
};

/** What the landing page promises, from the tenant's enabled module keys (unknown keys are ignored). */
export function landingCopy(modules: readonly string[]): LandingCopy {
  const retail = modules.includes('retail');
  const lending = modules.includes('lending');
  const cards: LandingCard[] = [];
  if (retail) {
    cards.push({ key: 'retail', icon: 'sale', title: 'Sales and stock', text: 'Record sales, buy stock and count stock at every branch, with the profit of each day.' });
  }
  if (lending) {
    cards.push({ key: 'lending', icon: 'calendar', title: 'Members and loans', text: 'Member records, loans, schedules and repayments, with approvals built in.' });
  }
  cards.push(STAFF_CARD);
  if (lending) {
    cards.push({ key: 'members', icon: 'shield', title: 'Members', text: 'Ask the staff for your balance, the dates of your loan and your payments.' });
  }
  const lead =
    retail && lending
      ? 'Sales, stock, members and loans for your business, in one place.'
      : retail
        ? 'Sales and stock for your business, in one place.'
        : lending
          ? 'Members and loans for your business, in one place.'
          : 'Your business, in one place.';
  return { lead, cards, memberPortal: lending };
}

// The brand on the landing page: the host's logo when it has one, else a wordmark of its name.
function BrandMark() {
  const brand = useShellBrand();
  // Not known yet, or not read: no name is better than the maker's (issue #1515).
  if (!brand.logoSrc && !brand.name) return null;
  if (brand.logoSrc) return <LogoImg className="brand-logo" src={brand.logoSrc} alt={brand.name} />;
  return (
    <div className="wordmark">
      <span className="wordmark-mark" aria-hidden="true">
        {brand.name.charAt(0)}
      </span>
      <span>{brand.name}</span>
    </div>
  );
}

function Hero({ children }: { children: ReactNode }) {
  return (
    <section className="card landing-hero">
      <BrandMark />
      <span className="landing-art">{illustrations.hero}</span>
      {children}
    </section>
  );
}

/** The tenant landing for a known set of modules; exported for the tests and the style page. */
export function TenantLanding({ modules }: { modules: readonly string[] }) {
  const copy = landingCopy(modules);
  return (
    <main className="landing">
      <Hero>
        <h1>Welcome</h1>
        <p className="lead">{copy.lead}</p>
        <ul className="landing-actions">
          <li>
            <Link to="/sign-in" className="btn btn-primary btn-lg btn-block">
              Staff sign-in
            </Link>
          </li>
        </ul>
        <ul className="landing-trust">
          <li>
            {icons.lock}
            <span>Two-step sign-in for staff</span>
          </li>
          <li>
            {icons.shield}
            <span>Private to your business</span>
          </li>
        </ul>
      </Hero>
      <ul className="landing-modules">
        {copy.cards.map((card) => (
          <li key={card.key} className="card feature-card">
            <span className="icon-chip">{icons[card.icon]}</span>
            <h2>{card.title}</h2>
            <p>{card.text}</p>
          </li>
        ))}
      </ul>
      {/* Not open yet, so a quiet link and no button (issue #1515). */}
      {copy.memberPortal && (
        <p className="landing-quiet">
          <Link to="/member">Member area</Link>
        </p>
      )}
    </main>
  );
}

/**
 * The business's main address (issue #969, ADR-132): someone signed in on this device, or a phone with no network that holds
 * the last person's profile, goes straight into the staff area, which opens the layout that fits the screen and the job. Anyone
 * else sees the welcome page with Staff sign-in.
 */
export function TenantLandingLoader() {
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let live = true;
    // The token and the refresh cookie of this module are a staff session on a business host (members and operators keep their
    // own). With no network only a phone that kept the last person's profile (ADR-067) goes in; it is read only then.
    // A refresh that throws instead of answering is treated as no network, so a phone that kept a profile still goes in.
    const signedIn = async (): Promise<boolean> => {
      if (getAccessToken() !== null) return true;
      let threw = false;
      try {
        if (await refreshSession(true)) return true;
      } catch {
        threw = true;
      }
      if (!threw && !refreshFailedOffline()) return false;
      const { lastProfile } = await fileWithin(openScreen(() => import('../offline/offline-context'), false));
      return (await lastProfile()) !== null;
    };
    signedIn()
      .catch(() => false)
      .then((inside) => {
        if (!live) return;
        if (inside) void openMainAddress(navigate);
        else setChecking(false);
      });
    return () => {
      live = false;
    };
  }, [navigate]);
  const branding = useQuery(BRANDING_QUERY);
  // Offline React Query pauses the read rather than failing it, so isPending alone held this Loading for ever on a phone with
  // the data off and nothing to open (issue #1053): a paused read is waited on no longer, the page shows without the modules.
  if (checking || (branding.isPending && branding.fetchStatus !== 'paused')) {
    return (
      <main className="landing">
        <Hero>
          <BrandLoader />
        </Hero>
      </main>
    );
  }
  // Without the branding the page promises no module: staff can still sign in.
  return <TenantLanding modules={branding.data?.modules ?? []} />;
}

/**
 * The platform host (#89): a new business applies through sign-up and staff find their sign-in page. Operator sign-in is a
 * quiet link at the foot of the page, not a button offered to every visitor (#155).
 */
export function PlatformLanding() {
  return (
    <main className="landing">
      <Hero>
        <h1>BMS by Rincol Tech</h1>
        <p className="lead">Run your shop or lending business from your phone: sales, stock, members and loans.</p>
        <ul className="landing-actions">
          <li>
            <Link to="/sign-up" className="btn btn-primary btn-lg btn-block">
              Apply to start
            </Link>
          </li>
          <li>
            <Link to="/find-sign-in" className="btn btn-lg btn-block">
              Staff of a business? Find your sign-in page
            </Link>
          </li>
        </ul>
      </Hero>
      <ul className="landing-modules">
        <li className="card feature-card">
          <span className="icon-chip">{icons.building}</span>
          <h2>New business</h2>
          <p>Apply in a few minutes. We check every application and email you a link to sign in.</p>
        </li>
        <li className="card feature-card">
          <span className="icon-chip">{icons.user}</span>
          <h2>Already a customer</h2>
          <p>Sign in at the address in your activation email. If you work for a business, we can email you that address.</p>
        </li>
      </ul>
      <p className="landing-quiet">
        <Link to="/platform/sign-in">Operator sign-in</Link>
      </p>
    </main>
  );
}

export function Landing() {
  // The host decides the area (ADR-018). The Vite dev server's X-Tenant slug counts as a tenant host.
  const hosts = useQuery({ queryKey: ['app-config'], queryFn: loadHostConfig, staleTime: Infinity });
  if (!hosts.data) return null;
  const area =
    import.meta.env.DEV && import.meta.env.VITE_DEV_TENANT ? { kind: 'tenant' as const } : classifyHost(window.location.hostname, hosts.data);
  if (area.kind === 'platform') return <PlatformLanding />;
  if (area.kind === 'unknown') {
    return (
      <main className="landing">
        <Hero>
          <h1>No business uses this address</h1>
          <p className="lead">Check the address you were given, or ask the business for it again.</p>
        </Hero>
      </main>
    );
  }
  return <TenantLandingLoader />;
}
