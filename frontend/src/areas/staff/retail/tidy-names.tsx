import { useStillHere } from '../../../app/ui/still-here';
import { failureTeller } from './toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useRef, useState, type FormEvent } from 'react';
import { naming, type TidyAction, type TidyApplied, type TidyRow } from '../../../api/naming';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Card } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { canUse } from './permissions';
import { Gate, Problem } from './ui';

// Tidy my names (issue #1207 slice 1, ADR-186, FR-RET-130, FR-AIA-12): the owner's review of the business's own category and
// item names. The free checks list duplicate categories (merged into the one most items use) and names to tidy (shouting
// capitals, units written another way). The AI assistant is asked only when the owner taps Check with the AI assistant: one
// batch the model answers per tap, at most 20 batch calls a day for the business (the server's limit), within its daily caps; a
// batch already checked is read back at no cost, so the check can be stopped and carried on any time. Nothing is ticked at
// first, Tick all renames never ticks a merge (each merge is ticked on its own, as a wrong one moves items), and nothing
// changes until Apply the ticked ones: a merge moves the items and switches the old category off (never deleted, codes and
// history kept), and each row is applied on its own, so one that changed meanwhile leaves the others done.

export const TIDY_NAMES = 'Tidy my names';

/** A row's key: its action and the record it changes. */
export const rowKey = (r: Pick<TidyRow, 'action' | 'from_id'>) => `${r.action ?? ''}:${r.from_id ?? ''}`;

/** What a row will do, in plain words. */
export function rowWords(r: TidyRow): string {
  if (r.action === 'merge_category') {
    const items = r.items ?? 0;
    const what = items === 0 ? 'No items to move' : items === 1 ? 'Move its 1 item' : `Move its ${items} items`;
    return `${what} from ${r.from_name ?? ''} to ${r.into_name ?? ''}, and switch ${r.from_name ?? ''} off`;
  }
  return `Rename ${r.from_name ?? ''} to ${r.new_name ?? ''}`;
}

/** The ticked rows as the server takes them. */
export function actionsOf(rows: TidyRow[]): TidyAction[] {
  return rows.map((r) => ({
    action: r.action ?? '',
    from_id: r.from_id ?? '',
    from_version: r.from_version ?? 1,
    ...(r.into_id ? { into_id: r.into_id } : {}),
    ...(r.new_name ? { new_name: r.new_name } : {}),
  }));
}

/** The words after a press: how many were applied, and each one that was not, with why. */
export function appliedWords(results: TidyApplied[], rows: TidyRow[]): { done: number; problems: string[] } {
  const named = new Map(rows.map((r) => [rowKey(r), r.from_name ?? '']));
  return {
    done: results.filter((r) => r.done).length,
    problems: results.filter((r) => !r.done).map((r) => `${named.get(rowKey(r)) ?? 'A row'}: ${r.problem ?? 'not changed.'}`),
  };
}

/** Why the AI check stopped, in the words of its status. */
export function stopWords(status: string | undefined): string {
  if (status === 'off') return 'The AI assistant is off for this business. The suggestions above still work.';
  if (status === 'daily_cap') return 'Today\'s limit for the AI assistant is used. The suggestions above still work; carry on tomorrow.';
  return 'The AI assistant could not be reached. The suggestions above still work; try again later.';
}

/** The groups of names that could not be sent (six digits in a name, for example), skipped. */
export function skippedWords(count: number): string {
  return `${count === 1 ? 'One group of names was' : `${count} groups of names were`} not sent to the AI assistant, as a name in it looks like a number or a phone. They were skipped.`;
}

/** Merges first, then renames, without a second row for the same change. */
function mergeRows(base: TidyRow[], more: TidyRow[]): TidyRow[] {
  const seen = new Set(base.map((r) => r.from_id));
  return [...base, ...more.filter((r) => !seen.has(r.from_id))];
}

function TidyRows({ title, rows, ticked, onTick }: { title: string; rows: TidyRow[]; ticked: Set<string>; onTick: (key: string, on: boolean) => void }) {
  if (rows.length === 0) return null;
  return (
    <section className="stack" aria-label={title}>
      <h2>{title}</h2>
      <Card>
        <ul className="row-list">
          {rows.map((r) => (
            <li key={rowKey(r)}>
              <label className="list-row">
                <input type="checkbox" checked={ticked.has(rowKey(r))} onChange={(e) => onTick(rowKey(r), e.target.checked)} />
                <span className="list-row-text">
                  <span className="list-row-title">{rowWords(r)}</span>{' '}
                  <span className="list-row-meta">{r.why}{r.source === 'ai' ? '. AI suggestion' : ''}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

export function TidyNamesPage() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['retail', 'naming', 'tidy'], queryFn: () => naming.tidy(), enabled: canUse(me, 'tidyNames') });
  const [aiRows, setAiRows] = useState<TidyRow[]>([]);
  const [checked, setChecked] = useState(0);
  const [checking, setChecking] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const stop = useRef(false);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [none, setNone] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const rows = mergeRows(list.data?.rows ?? [], aiRows);
  const batches = list.data?.ai_batches ?? 0;
  const categoryRows = rows.filter((r) => r.action !== 'rename_item');
  const itemRows = rows.filter((r) => r.action === 'rename_item');
  const chosen = rows.filter((r) => ticked.has(rowKey(r)));

  const tick = (key: string, on: boolean) => setTicked((was) => {
    const next = new Set(was);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });

  /**
   * One paid batch a tap (issue #1207 review): from the first, a batch already checked is read back at no cost and the walk goes
   * on; the first batch the model answers now ends the tap. A batch whose names could not be sent (six digits in a name) is
   * skipped and the walk goes on; the assistant off or a daily cap used ends it with its own words.
   */
  const checkWithAi = async () => {
    stop.current = false;
    setChecking(true);
    setAiNote(null);
    let found: TidyRow[] = [];
    let skipped = 0;
    try {
      for (let i = 0; i < batches && !stop.current; i++) {
        const answer = await naming.batch(i);
        const status = answer.ai_status;
        if (status === 'off' || status === 'daily_cap' || status === 'unavailable') {
          setAiNote(stopWords(status));
          break;
        }
        if (status === 'refused') skipped += 1;
        found = mergeRows(found, answer.rows ?? []);
        setAiRows(found);
        setChecked(i + 1);
        if (status === 'answered') break;
      }
      if (skipped > 0) setAiNote((was) => was ?? skippedWords(skipped));
    } catch {
      setAiNote(stopWords('unavailable'));
    } finally {
      setChecking(false);
    }
  };

  const stillHere = useStillHere();
  const apply = useMutation({
    onMutate: failureTeller,
    mutationFn: () => naming.apply(actionsOf(chosen)),
    onSuccess: (results, _none, tell) => {
      const { problems: left } = appliedWords(results, chosen);
      if (left.length > 0 && !stillHere()) tell(`Some of the changes to names were not saved. ${left.join(' ')}`);
      setProblems(left);
      setTicked(new Set());
      // The AI rows not applied stay; the kept answers stay good after Apply, so checking again costs nothing.
      const applied = new Set(results.filter((x) => x.done).map(rowKey));
      setAiRows((was) => was.filter((r) => !applied.has(rowKey(r))));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: (results: TidyApplied[]) => {
      const done = results.filter((r) => r.done).length;
      return done === 0 ? null : done === 1 ? '1 change applied' : `${done} changes applied`;
    }, what: 'The change to the item names' },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (chosen.length === 0) {
      setNone(true);
      return;
    }
    setNone(false);
    apply.mutate();
  };

  return (
    <Gate screen="tidyNames" title={TIDY_NAMES}>
      <p className="muted">
        Suggested changes to your category and item names. Nothing changes until you tick a row and tap Apply. A category that is
        merged is switched off, never deleted: its items keep their codes and history.
      </p>
      <form className="stack" aria-label={TIDY_NAMES} onSubmit={submit} noValidate>
        <div className="stack" data-tour="tidy-list" data-testid="tidy-list">
          {list.isPending && <SkeletonList label="Loading the suggestions" />}
          <Problem error={list.error} />
          {list.data && rows.length === 0 && <p className="empty-state">Your names look tidy. Nothing to change.</p>}
          {rows.length > 0 && (
            <p className="cluster">
              <button type="button" className="btn-sm" onClick={() => setTicked((was) => new Set([...was, ...rows.filter((r) => r.action !== 'merge_category').map(rowKey)]))}>Tick all renames</button>
              {ticked.size > 0 && <button type="button" className="btn-sm btn-ghost" onClick={() => setTicked(new Set())}>Untick all</button>}
            </p>
          )}
          {categoryRows.some((r) => r.action === 'merge_category') && <p className="muted">Tick each merge on its own: a merge moves the items of one category into another.</p>}
          <TidyRows title="Categories" rows={categoryRows} ticked={ticked} onTick={tick} />
          <TidyRows title="Items" rows={itemRows} ticked={ticked} onTick={tick} />
        </div>
        {list.data?.ai_on && batches > 0 && (
          <section className="stack" aria-label="Check with the AI assistant" data-testid="tidy-ai">
            <p className="muted">
              {checked === 0
                ? 'The AI assistant can check the other names for spelling and items used as categories, a few at a time.'
                : `Checked ${checked} of ${batches} groups of names.`}
            </p>
            <p className="cluster">
              {checking
                ? <button type="button" className="btn-sm" onClick={() => { stop.current = true; }}>Stop</button>
                : checked < batches && (
                  <button type="button" className="btn-sm" onClick={() => void checkWithAi()}>
                    {checked === 0 ? 'Check with the AI assistant' : 'Carry on checking'}
                  </button>
                )}
            </p>
            {aiNote && <p role="status" className="alert alert-info">{aiNote}</p>}
          </section>
        )}
        {none && <p role="alert" className="alert alert-danger">Tick at least one change to apply.</p>}
        {problems.length > 0 && (
          <div role="alert" className="alert alert-warning" data-testid="tidy-problems">
            <p>{problems.length === 1 ? 'One change was not applied:' : `${problems.length} changes were not applied:`}</p>
            <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
        <Problem error={apply.error} />
        <ActionBar>
          <BusyButton busy={apply.isPending} type="submit" className="rt-primary" data-tour="tidy-apply">
            {chosen.length === 0 ? 'Apply the ticked ones' : `Apply the ticked ones (${chosen.length})`}
          </BusyButton>
        </ActionBar>
      </form>
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/catalogue/tidy-names')({ component: TidyNamesPage });
