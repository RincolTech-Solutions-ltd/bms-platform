import { Link } from '@tanstack/react-router';
import type { InsightsTable } from '../../../api/insights';
import { RowChevron } from '../../../app/ui/ListRow';
import { CallButton, daysLate } from '../lending/loan-top';
import { money } from '../lending/loan-state';
import { MemberLink } from '../lending/member-ui';
import { Amounts } from '../../../components/Amounts';

// The late loans on a phone (issue #1405): the morning brief says to call the borrowers, largest amount first, so a row is the
// name, how much is late and by how many days, with a Call button beside it, and quietly the loan, the member and the officer. The number is in the answer only for a person who
// may call the borrowers of that branch (lending.members.contact, ADR-064); without it there is no button and nothing masked.

export interface LateLoan {
  loanId: string;
  loanNo: string;
  name: string;
  days: number;
  minor: number;
  phone: string;
  memberId: string;
  memberNo: string;
  officer: string;
}

/** The rows of a table of late loans, or undefined for any other table. */
export function lateLoansOf(table: InsightsTable): LateLoan[] | undefined {
  const at = (key: string) => (table.columns ?? []).findIndex((c) => c.key === key);
  const [loan, id, name, days, late, phone] = ['loan_no', 'loan_id', 'member_name', 'days_past_due', 'arrears_minor', 'phone'].map(at) as [number, number, number, number, number, number];
  if (table.key !== 'arrears' || [loan, name, days, late].some((i) => i < 0)) return undefined;
  const [memberId, memberNo, officer] = ['member_id', 'member_no', 'officer'].map(at) as [number, number, number];
  return (table.rows ?? []).map((r) => ({
    loanId: r[id] ?? '', loanNo: r[loan] ?? '', name: r[name] ?? '', days: Number(r[days] ?? 0), minor: Number(r[late] ?? 0), phone: r[phone] ?? '',
    memberId: r[memberId] ?? '', memberNo: r[memberNo] ?? '', officer: r[officer] ?? '',
  }));
}

export function LateLoans({ rows, currency, opens }: { rows: LateLoan[]; currency: string | undefined; opens: boolean }) {
  return (
    <ul className="late-loans phone-only" aria-label="Late loans">
      {rows.map((l) => {
        const who = l.name || `Loan ${l.loanNo}`;
        const body = (
          <>
            <span className="late-loan-name">{who}</span>{' '}
            <span className="late-loan-facts"><strong className="num"><Amounts>{money(l.minor, currency)}</Amounts></strong>, <span className="rt-flag">{daysLate(l.days)}</span></span>
          </>
        );
        return (
          <li key={l.loanId || l.loanNo}>
            <div className="late-loan-who">
              {opens && l.loanId
                ? <Link className="late-loan" to="/staff/lending/loans/$loanId" params={{ loanId: l.loanId }}><span>{body}</span><RowChevron /></Link>
                : <span className="late-loan"><span>{body}</span></span>}
              {/* What tells two people of one name apart, before a call. */}
              <p className="late-loan-no">
                {l.loanNo}{l.memberNo && <>, <MemberLink memberId={l.memberId}>{l.memberNo}</MemberLink></>}{l.officer && `, ${l.officer}`}
              </p>
            </div>
            <CallButton phone={l.phone} name={who} compact />
          </li>
        );
      })}
    </ul>
  );
}
