import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { naming, type NamingKind, type NamingSuggestion } from '../../../api/naming';
import { createDebouncer } from '../../../app/ui/useLiveSearch';
import { useOnline } from '../../../offline/offline-context';
import { closestName, tidySuggestion } from './naming-rules';

// Consistent names while a new category or item is named (issue #1207 slice 1, ADR-186, FR-RET-130, FR-AIA-12). Under the name
// field, a quiet line with one tap: "Hotplate already exists. Use it", "Use 'Power Bank'". The free checks run on the phone at
// once (naming-rules.ts, the same rules as the server); only when they find nothing, and only after the typing has stopped for
// NAMING_DELAY_MS, the server is asked, which runs them again over everything the business has and then asks the AI assistant
// (its gate, its caps, its cache). Offline, or with the assistant off, the free checks are all there is, and nothing is said
// about it. Every suggestion is a chip: nothing is ever changed or blocked without a tap.

/** The pause after the last key before the server (and maybe the model) is asked. */
export const NAMING_DELAY_MS = 800;

/** The fewest letters and digits before the server is asked. */
export const NAMING_SHORTEST = 3;

/** The fewest words of an item name before the server is asked, as NamingService.ITEM_WORDS. */
export const NAMING_ITEM_WORDS = 2;

/** One line under the field: the words, and the chip that acts on them. */
interface Hint { key: string; line?: string; chip: string; act: () => void; ai?: boolean }

export interface NamingHintsProps {
  /** The field's id; the hints are `${id}-naming`. */
  id: string;
  kind: NamingKind;
  name: string;
  /** Whether the server may be asked: the person manages the catalogue. The free checks always run. */
  canAsk: boolean;
  /** Category: the business's categories, for the free checks on the phone. */
  existing?: { id?: string; name?: string; active?: boolean }[];
  /** Puts a suggested name in the field. */
  onUseName: (name: string) => void;
  /** Chooses an existing category (or, for an item, opens the existing item); left out, the line has no chip. */
  onUseExisting?: (id: string) => void;
  onUseUnit?: (id: string) => void;
  onUseCategory?: (id: string) => void;
}

/** The name as it settles, NAMING_DELAY_MS after the last key; a name the form opens with settles after the same pause. */
function useSettled(name: string): string {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const debouncer = createDebouncer(NAMING_DELAY_MS, setSettled);
    debouncer.push(name);
    return debouncer.cancel;
  }, [name]);
  return settled;
}

/** The free checks on the phone, for a category, against the categories the screen has. */
export function localHints(props: Pick<NamingHintsProps, 'kind' | 'name' | 'existing' | 'onUseName' | 'onUseExisting'>): Hint[] {
  const { kind, name, existing = [], onUseName, onUseExisting } = props;
  const typed = name.trim();
  if (typed === '') return [];
  const out: Hint[] = [];
  if (kind === 'category') {
    const rows = existing.filter((c) => c.active !== false && c.id).map((c) => ({ id: c.id ?? '', name: c.name ?? '' }));
    const found = closestName(typed, rows);
    if (found && onUseExisting) {
      out.push(found.likeness === 'same'
        ? { key: 'existing', line: `${found.row.name} already exists.`, chip: 'Use it', act: () => onUseExisting(found.row.id) }
        : { key: 'related', line: `Looks like a kind of ${found.row.name}.`, chip: `Use ${found.row.name}`, act: () => onUseExisting(found.row.id) });
    }
  }
  const tidy = tidySuggestion(typed);
  if (tidy) out.push({ key: 'tidy', chip: `Use '${tidy}'`, act: () => onUseName(tidy) });
  return out;
}

function serverHint(s: NamingSuggestion, i: number, props: NamingHintsProps, ai: boolean): Hint | null {
  const key = `${ai ? 'ai' : 'check'}-${s.type ?? ''}-${i}`;
  const id = s.existing_id ?? '';
  switch (s.type) {
    case 'existing':
    case 'related':
    case 'parent':
      if (s.value) return { key, line: s.text, chip: `Use '${s.value}'`, act: () => props.onUseName(s.value ?? ''), ai };
      if (!props.onUseExisting || id === '') return s.text ? { key, line: s.text, chip: '', act: () => undefined, ai } : null;
      return { key, line: s.text, chip: props.kind === 'item' ? 'Open it' : 'Use it', act: () => props.onUseExisting?.(id), ai };
    case 'tidy':
    case 'name':
      return s.value ? { key, chip: `Use '${s.value}'`, act: () => props.onUseName(s.value ?? ''), ai } : null;
    case 'unit':
      return props.onUseUnit && id ? { key, chip: s.text ?? 'Use this unit', act: () => props.onUseUnit?.(id), ai } : null;
    case 'category':
      return props.onUseCategory && id ? { key, chip: s.text ?? 'Use this category', act: () => props.onUseCategory?.(id), ai } : null;
    default:
      return null;
  }
}

/** The suggestions under a name field. Renders nothing while there is nothing to suggest. */
export function NamingHints(props: NamingHintsProps) {
  const { id, kind, name, canAsk } = props;
  const online = useOnline();
  const settled = useSettled(name).trim();
  const local = localHints(props);
  const typed = name.trim();
  // Asked only for the name as it settled, never while it is still changing, and never when the phone found something.
  // An item's name of one word is still being typed (Mukwano, then Mukwano Cooking Oil): asked from the second word, as the server.
  const words = settled.split(/\s+/).filter((w) => w !== '').length;
  const ask = canAsk && online && local.length === 0 && settled === typed && settled.replace(/[^\p{L}\p{N}]/gu, '').length >= NAMING_SHORTEST
    && (kind === 'category' || words >= NAMING_ITEM_WORDS);
  const server = useQuery({
    queryKey: ['retail', 'naming', kind, settled],
    queryFn: () => naming.suggest(kind, settled),
    enabled: ask,
    // The same name asked again is answered from this cache, then from the business's own store on the server.
    staleTime: Infinity,
    retry: false,
  });
  const answer = ask ? server.data : undefined;
  const fromServer = [
    ...(answer?.checks ?? []).map((s, i) => serverHint(s, i, props, false)),
    ...(answer?.ai ?? []).filter((s) => s.type !== 'group').map((s, i) => serverHint(s, i, props, true)),
  ].filter((h): h is Hint => h !== null);
  const groups = (answer?.ai ?? []).filter((s) => s.type === 'group' && s.value);
  const hints = local.length > 0 ? local : fromServer;
  if (typed === '' || (hints.length === 0 && groups.length === 0)) return null;
  return (
    <div className="naming-hints" data-testid={`${id}-naming`} role="status" aria-live="polite">
      {hints.map((h) => (
        <p key={h.key} className="naming-hint">
          {h.line && <span>{h.line}</span>}
          {h.chip && <button type="button" className="find-chip" onClick={h.act}>{h.chip}</button>}
          {h.ai && <span className="naming-ai">AI suggestion</span>}
        </p>
      ))}
      {groups.length > 0 && (
        <>
          <p className="naming-hint"><span>Groups shops like yours often have:</span><span className="naming-ai">AI suggestion</span></p>
          <div className="option-chips">
            {groups.map((g) => (
              <button key={g.value} type="button" className="find-chip" onClick={() => props.onUseName(g.value ?? '')}>{g.value}</button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
