import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { agencyApi, type AgencyLine } from '../../../api/agency';
import { BusyButton } from '../../../app/ui/BusyButton';
import { NoAccess } from '../../../app/ui/EmptyState';
import { Field } from '../../../app/ui/Field';
import { PageTitle } from '../../../app/ui/PageFrame';
import { Amounts } from '../../../components/Amounts';
import { formatMinor } from '../../../components/money';
import { NeedsInternet } from '../../../offline/keep-entry';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { LINES_KEY, maySeeAll, useAgencyLines } from './state';

// The banks and mobile money networks (issue #1878, ADR-260, FR-AGB-01): a name each, added, renamed, stopped or started again in one
// place. The first line switches agent banking on; there is no setting.

function LineRow({ line }: { line: AgencyLine }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(line.name);
  const [left, setLeft] = useState<number | null>(null);
  const currency = useStaff().me.tenant_currency ?? 'UGX';
  const change = useMutation({
    mutationFn: (c: { name?: string; active?: boolean }) => agencyApi.changeLine(line.id, c),
    onSuccess: (l) => {
      setLeft(l.active ? null : (l.last_float_minor ?? null));
      void queryClient.invalidateQueries({ queryKey: ['agency'] });
    },
    meta: { success: (l: AgencyLine) => (l.active ? `${l.name} saved` : `${l.name} stopped`), what: 'Saving the line' },
  });
  const renamed = name.trim() !== '' && name.trim() !== line.name;
  return (
    <li className="list-row stack">
      <Field label={line.active ? 'Name' : 'Name (stopped)'} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <div className="cluster">
        {renamed && <BusyButton className="btn-sm" busy={change.isPending} onClick={() => change.mutate({ name: name.trim() })}>Save the name</BusyButton>}
        <BusyButton className="btn-ghost btn-sm" busy={change.isPending} onClick={() => change.mutate({ active: !line.active })}>
          {line.active ? 'Stop using it' : 'Use it again'}
        </BusyButton>
      </div>
      {left !== null && left > 0 && (
        <p className="alert alert-info" role="status">
          <Amounts>{`${formatMinor(left, currency)} was on it at the last count. If it was in this morning's count, count it once more this evening. After that it is left out.`}</Amounts>
        </p>
      )}
      <Problem error={change.error} />
    </li>
  );
}

/** Add a bank or network; `first` is the page's first time, when nothing is on yet. */
export function LinesEditor({ first = false }: { first?: boolean }) {
  const queryClient = useQueryClient();
  const lines = useAgencyLines(useStaff().me);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const add = useMutation({
    mutationFn: () => agencyApi.addLine(name.trim()),
    onSuccess: () => {
      setName('');
      setTried(false);
      void queryClient.invalidateQueries({ queryKey: LINES_KEY });
    },
    meta: { success: (l: AgencyLine) => `${l.name} added`, what: 'Adding the line' },
  });
  return (
    <section className="stack" aria-label="Banks and networks">
      {first && <p>Type each bank or mobile money network your counter holds a float on. Then count the cash and floats every morning and evening.</p>}
      {!first && (
        <ul className="row-list" data-tour="agency-line-list">
          {(lines.data ?? []).map((l) => <LineRow key={l.id} line={l} />)}
        </ul>
      )}
      <form className="stack" data-tour="agency-line-add" onSubmit={(e) => { e.preventDefault(); setTried(true); if (name.trim()) add.mutate(); }}>
        <Field
          label="Bank or network"
          required
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          error={name.trim() ? null : 'Type a name'}
          showError={tried}
        />
        <BusyButton type="submit" className="btn" busy={add.isPending}>Add</BusyButton>
      </form>
      <Problem error={add.error} />
    </section>
  );
}

export function AgencyLines() {
  const { me } = useStaff();
  if (!maySeeAll(me)) return <NoAccess what="the banks and networks" />;
  return (
    <main>
      <PageTitle title="Banks and networks" />
      <NeedsInternet what="Changing the banks and networks" />
      <LinesEditor />
    </main>
  );
}

export const Route = createLazyRoute('/staff/agency/lines')({ component: AgencyLines });
