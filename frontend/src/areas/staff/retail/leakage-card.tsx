import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Me } from '../../../api/client';
import { retailLeakage, type LeakageFinding, type LeakageLine, type LeakageOpen } from '../../../api/retail-leakage';
import { RowChevron } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { useOptionalStaff } from '../context';
import { Section } from './analytics-ui';
import { canUse, holds, SCREENS } from './permissions';
import { Problem } from './ui';

// Where money is leaking (issue #1152, ADR-195): the card on Business evaluation. The server's fixed rules compare the last
// 4 weeks with the 8 before and send each finding as a plain sentence with its figures and the screen behind it, largest
// money first. The top three show first, each with what to do next. The card works out no figure and names no one the server did not; it is for the owner and the
// holders of retail.profit.read only.

export const LEAKAGE_READ = 'retail.profit.read';

const SEVERITY: Record<string, string> = { high: 'Large', medium: 'Medium', low: 'Small' };

/**
 * Whether the session may open a screen the server linked to: a listed retail screen needs what its menu entry needs (a profit
 * reader without retail.controls.read gets no tap into a page that refuses them); a screen the list does not name is left as
 * sent, since every link the server sends is a registered route (leakage-links.test.ts).
 */
export function mayOpen(me: Me | undefined, link: string): boolean {
  if (!me) return true;
  const entry = SCREENS.find((s) => s.path === link);
  return !entry || canUse(me, entry.screen);
}

/** One row: the sentence, and the whole row is one tap to the screen that shows the records (Explain this uses it too). */
export function Row({ text, link, label }: { text: string | undefined; link: string | undefined; label: string }) {
  const me = useOptionalStaff()?.me;
  if (!link || !mayOpen(me, link)) return <li className="why-cause"><p>{text}</p></li>;
  return (
    <li className="why-cause">
      <Link className="why-fix" to={link as never}>
        <span className="stack">
          <span>{text}</span>
          <strong>{label}</strong>
        </span>
        <RowChevron />
      </Link>
    </li>
  );
}

/** One finding with records of its own: the sentence, then each day or sale as a tap of its own. */
function OpensRow({ text, link, opens }: { text: string | undefined; link: string; opens: LeakageOpen[] }) {
  const me = useOptionalStaff()?.me;
  return (
    <li className="why-cause">
      <p>{text}</p>
      {mayOpen(me, link) && (
        <ul className="why-causes" aria-label="Open the records">
          {opens.map(({ label, link: address = link }) => {
            const [to, search] = address.split('?');
            return (
              <li key={address}>
                <Link className="why-fix" to={to as never} search={Object.fromEntries(new URLSearchParams(search ?? '')) as never}>
                  <strong>Open {label}</strong>
                  <RowChevron />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

export function LeakageView({ findings, lines }: { findings: LeakageFinding[]; lines: LeakageLine[] }) {
  if (findings.length === 0) {
    return <p className="empty-state">Nothing unusual in the last 4 weeks.</p>;
  }
  return (
    <>
      <h3>In short</h3>
      <ul className="why-causes" aria-label="The biggest things to look at">
        {lines.map((l, i) => (l.link && l.opens?.length
          ? <OpensRow key={`${l.kind}-${i}`} text={l.text} link={l.link} opens={l.opens} />
          : <Row key={`${l.kind}-${i}`} text={l.text} link={l.link} label="See the records" />))}
      </ul>
      <h3>Everything found</h3>
      <ul className="why-causes" aria-label="Everything found">
        {findings.map((f, i) => (f.link && f.opens?.length
          ? <OpensRow key={`${f.kind}-${i}`} text={f.sentence} link={f.link} opens={f.opens} />
          : <Row key={`${f.kind}-${i}`} text={f.sentence} link={f.link} label={`${SEVERITY[f.severity ?? 'low'] ?? 'Small'} amount, see the records`} />
        ))}
      </ul>
    </>
  );
}

/** The card; `branchId` absent means every shop the person may read profit for. */
export function LeakageCard({ branchId }: { branchId?: string }) {
  const me = useOptionalStaff()?.me;
  const allowed = !!me && holds(me, LEAKAGE_READ);
  const report = useQuery({
    queryKey: ['retail', 'leakage', branchId ?? 'all'],
    queryFn: () => retailLeakage.report(branchId),
    enabled: allowed,
    staleTime: 5 * 60_000,
  });
  const findings = report.data?.findings ?? [];
  if (!allowed) return null;
  const lines = report.data?.write_up?.lines ?? [];
  return (
    <div data-tour="evaluation-leakage">
      <Section title="Where money is leaking" hint="From your own records: the last 4 weeks set against the 8 weeks before.">
        {report.isPending && <SkeletonList label="Loading where money is leaking" />}
        <Problem error={report.error} />
        {report.data && <LeakageView findings={findings} lines={lines} />}
      </Section>
    </div>
  );
}
