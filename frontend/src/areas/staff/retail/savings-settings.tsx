import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RETAIL_CURRENCY, retail, type SavingsSettingsChange, type SavingsSettingsRead } from '../../../api/retail';
import { clashOf } from '../../../api/retail-errors';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field, focusFirstMissing } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { Segmented } from '../../../app/ui/Segmented';
import { SkeletonList } from '../../../components/states';
import { formatMinor } from '../../../components/money';
import { useStaff } from '../context';
import { basisWords, bpToPercent, exampleSuggestion, percentToBp, percentWords, type SavingsBasis } from './savings-state';
import { Problem } from './ui';
import { Amounts } from '../../../components/Amounts';

// JUSTIFICATION-A3: issue #1065 asks for an owner card on Retail settings; no existing settings form holds a percent and a basis.
// The Owner's savings settings (issue #1065, ADR-080 decision 7): the share of the day's profit the Savings screen suggests
// putting aside for the bank, and whether it is taken from the profit after the day's expenses (the rule of ADR-080, the
// default) or before them. The cap any record may save follows the same choice. Saved through PATCH /settings under If-Match on
// the settings version, Owner only (403 owner_only for anyone else), audited by the server as a change only (never the values). A
// salesperson never sees this card nor the figures behind it (ADR-115).

const money = (minor: number): string => formatMinor(minor, RETAIL_CURRENCY);

const BASES = [
  { value: 'after' as const, label: "Profit after the day's expenses" },
  { value: 'before' as const, label: 'Profit before expenses' },
];

/** The fabricated day the card's example is worked out on. */
const EXAMPLE = { profit: 100000, expenses: 30000 };

class StaleSettings extends Error {}

const SETTINGS_KEY = ['retail', 'savings-settings'];

export function SavingsSettingsForm({ settings, busy, error, onSave }: {
  settings: Pick<SavingsSettingsRead, 'savings_rate_bp' | 'savings_basis'>;
  busy?: boolean;
  error?: unknown;
  onSave: (change: SavingsSettingsChange) => void;
}) {
  const savedBp = settings.savings_rate_bp ?? 5000;
  const savedBasis: SavingsBasis = settings.savings_basis === 'before' ? 'before' : 'after';
  const [percent, setPercent] = useState(bpToPercent(savedBp));
  const [basis, setBasis] = useState<SavingsBasis>(savedBasis);
  const [sent, setSent] = useState(false);
  const bp = percentToBp(percent);
  const problem = bp === null ? 'Enter a share from 0 to 100, a whole number or with one decimal, such as 50 or 12.5.' : null;
  const dirty = bp !== savedBp || basis !== savedBasis;
  const example = exampleSuggestion(EXAMPLE.profit, EXAMPLE.expenses, bp ?? savedBp, basis);

  return (
    <form
      className="stack"
      aria-label="Savings"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setSent(true);
        if (bp === null) {
          focusFirstMissing(e.currentTarget);
          return;
        }
        if (dirty && !busy) onSave({ savings_rate_bp: bp, savings_basis: basis });
      }}
    >
      <h2>Savings</h2>
      <Hint full>
        The Savings screen suggests this share of the day&apos;s profit to put aside for the bank. No one can save more than the
        figure you choose below (profit after or before expenses). Only you, the owner, can change this.
      </Hint>
      <Field
        id="savings-rate"
        label="Share of profit to save (%)"
        inputMode="decimal"
        autoComplete="off"
        value={percent}
        onChange={(e) => setPercent(e.target.value)}
        error={problem}
        showError={sent}
        hint="From 0 to 100. A whole number or one decimal, such as 50 or 12.5."
      />
      <fieldset className="stack">
        <legend>Take it from</legend>
        <Segmented label="Take it from" options={BASES} value={basis} onChange={setBasis} />
        <p className="hint">
          {basis === 'before'
            ? "Expenses are not taken off; at most the day's profit can be saved."
            : "Expenses are taken off first; at most profit minus expenses can be saved."}
        </p>
      </fieldset>
      <p data-testid="savings-example">
        For example, on a day with profit <Amounts>{money(EXAMPLE.profit)}</Amounts> and expenses <Amounts>{money(EXAMPLE.expenses)}</Amounts>, the suggestion is{' '}
        {bp === null ? percentWords(savedBp) : percentWords(bp)} of {basisWords(basis)}: <strong><Amounts>{money(example)}</Amounts></strong>.
      </p>
      <Problem error={error} />
      {dirty && (
        <ActionBar testId="savings-settings-bar">
          <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem != null}>
            Save savings settings
          </BusyButton>
        </ActionBar>
      )}
    </form>
  );
}

/** The card on Retail settings, for the Owner only. */
export function SavingsSettings() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const owner = me.is_owner === true;
  // Bumped after somebody else's change once the settings are read again, so the form starts from what is saved even when the saved values match.
  const [reloads, setReloads] = useState(0);
  const read = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => retail.savingsSettings(), enabled: owner });
  const save = useMutation({
    mutationFn: async (change: SavingsSettingsChange) => {
      try {
        return await retail.changeSavingsSettings(change, read.data?.version ?? 0);
      } catch (e) {
        if (clashOf(e) === 'changed') {
          throw new StaleSettings('Someone else changed the settings since you opened them. The saved values are shown again: check them and save.');
        }
        throw e;
      }
    },
    onSuccess: (next) => {
      queryClient.setQueryData(SETTINGS_KEY, next);
      // Every other reader of the settings (their version moved) and the Savings screen's suggestion follow at once.
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'savings-suggestion'] });
      // Review of #1066: the capabilities, credit, slow mover and other shops cards save against the same version.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'capabilities'] });
    },
    onError: async (e) => {
      if (!(e instanceof StaleSettings)) return;
      await queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      setReloads((n) => n + 1);
    },
    meta: { success: 'Savings settings saved', what: 'The change to the savings settings' },
  });
  if (!owner) return null;
  return (
    <section className="rt-card" data-tour="savings-settings">
      {read.isPending && <SkeletonList label="Loading savings settings" />}
      <Problem error={read.error} />
      {read.data && (
        <SavingsSettingsForm
          // Review of #1066: keyed by the saved values, not the shared settings version, so a save in another card on the page
          // keeps what is typed here; the save itself still sends the latest version. Somebody else's change starts it again from what is saved.
          key={`${read.data.savings_rate_bp ?? 5000}-${read.data.savings_basis ?? 'after'}-${reloads}`}
          settings={read.data}
          busy={save.isPending}
          error={save.error}
          onSave={(change) => save.mutate(change)}
        />
      )}
    </section>
  );
}
