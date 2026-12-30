import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { businessToday, daysBefore, retail, type CapabilitiesRead } from '../../../api/retail';
import { Problem, changeFailureText, reloadIfStale } from './ui';
import { Hint } from '../../../app/ui/Hint';
import { SettingRow } from '../../../app/ui/SettingRow';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { showDate } from './maths';

// How credit sales count (ADR-043, issue #340): when the sale is made (today's way, the default) or when the buyer pays.
// A money setting, so a choice is read back in plain words and confirmed before it is saved. The server audits the old and
// the new value; nothing recorded is changed, only how the reports, the home figures and the daily savings count.

export type CreditRecognition = 'on_sale' | 'on_payment';

export const RECOGNITION_CHOICES: readonly { value: CreditRecognition; label: string; hint: string }[] = [
  {
    value: 'on_sale',
    label: 'When the sale is made',
    hint: 'A credit sale counts as a sale and as profit on the day it is made, before the buyer has paid. This is how it works today.',
  },
  {
    value: 'on_payment',
    label: 'When the buyer pays',
    hint: 'A credit sale is listed as On credit and gives no profit until the buyer pays. Each payment counts on the day it is received, with its share of the profit. Once it has started it cannot be switched off.',
  },
];

/** What the screen and the server say when someone tries to go back after the rule has started (ADR-043). */
export const CANNOT_SWITCH_OFF = 'This rule cannot be switched off once it has started. Ask Rincol support.';

/** True once the rule "when the buyer pays" has started: its first day is today or earlier. A change not started yet can still be cancelled. */
export const ruleStarted = (c: CapabilitiesRead['capabilities'] | undefined, today: string = businessToday()): boolean =>
  c?.credit_sale_recognition === 'on_payment' && (c.credit_recognition_effective_from ?? '') <= today;

/** The saved choice; anything but on_payment (including a server that does not send it) is today's way. */
export const recognitionOf = (c: CapabilitiesRead['capabilities'] | undefined): CreditRecognition =>
  c?.credit_sale_recognition === 'on_payment' ? 'on_payment' : 'on_sale';

/** The first business day a change made today counts from: tomorrow, so the sales and savings of today are never touched. */
export const startDay = (today: string = businessToday()): string => daysBefore(today, -1);

/**
 * What choosing a value will change, in plain words, one sentence each. Empty when nothing changes. The change starts on `day`
 * (tomorrow): credit sales dated before it keep counting the way they did, so no profit is counted twice and no savings already
 * saved move. The rule is one way: once started it cannot be switched off, and until then a change can only be cancelled.
 */
export function recognitionSentences(from: CreditRecognition, to: CreditRecognition, day: string = startDay()): string[] {
  if (from === to) return [];
  const starts = showDate(day);
  if (to === 'on_payment') {
    return [
      `From ${starts} (tomorrow) on, a credit sale stays out of Received money, Profit and the daily savings until the buyer pays. It shows as On credit.`,
      'When the buyer pays, that money counts on the day it is entered, with its share of the sale profit. A part payment gives part of the profit. A payment is then dated today.',
      `Credit sales dated before ${starts} keep counting the way they did: their profit stays on the day of the sale, and payments on them add nothing.`,
      'Stock still goes down when the sale is made. Your accounts do not change. Savings already saved are not changed.',
      'Once it has started this cannot be switched off from here. If it was a mistake, ask Rincol support.',
    ];
  }
  return [
    'This cancels the change before it starts. Nothing is counted differently.',
  ];
}

export function CreditRecognitionSetting({ read, onSaved }: { read: CapabilitiesRead; onSaved?: () => void }) {
  const queryClient = useQueryClient();
  const saved = recognitionOf(read.capabilities);
  const [choice, setChoice] = useState<CreditRecognition>(saved);
  const [reviewing, setReviewing] = useState(false);
  // toast-exempt: said elsewhere: the Settings screen shows the success toast through onSaved
  const save = useMutation({
    meta: { what: 'The change to when a credit sale counts' },
    mutationFn: () => retail.changeCapabilities({ credit_sale_recognition: choice }, read.version),
    onSuccess: (next) => {
      queryClient.setQueryData(['retail', 'capabilities'], next);
      // Every figure that depends on the rule is read again.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'profit'] });
      // Review of #1066: the Savings card saves against the same settings version, so it reads it again.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'savings-settings'] });
      setReviewing(false);
      onSaved?.();
    },
    onError: (error) => { setReviewing(false); reloadIfStale(error, queryClient); },
  });
  const today = useBusinessToday();
  const sentences = recognitionSentences(saved, choice, startDay(today));
  const since = read.capabilities.credit_recognition_effective_from;
  const pending = since !== undefined && since > today;
  const started = ruleStarted(read.capabilities, today);
  return (
    <fieldset className="stack" data-tour="retail-credit-recognition">
      <legend>When does a credit sale count as income and profit?</legend>
      {since && (
        <p className="hint" data-testid="credit-since">
          {pending
            ? `This rule will stand from ${showDate(since)}. Until then you can cancel it by choosing When the sale is made. Credit sales made before then count the way they did.`
            : `This rule has stood since ${showDate(since)}. Credit sales made before then count the way they did.`}
        </p>
      )}
      {started && <p className="hint" data-testid="credit-one-way">{CANNOT_SWITCH_OFF}</p>}
      {RECOGNITION_CHOICES.map((c) => (
        <SettingRow
          key={c.value}
          type="radio"
          group="credit-recognition"
          title={c.label}
          hint={c.hint}
          checked={choice === c.value}
          disabled={save.isPending || (started && c.value === 'on_sale')}
          onChange={() => { setChoice(c.value); setReviewing(false); }}
        />
      ))}
      <Problem error={save.error && new Error(changeFailureText(save.error))} />
      {reviewing ? (
        <section className="rt-card" aria-label="Check your change">
          <h3>Check your change</h3>
          <ul>
            {sentences.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <Hint full>It is recorded with your name. Nothing already recorded is deleted or changed.</Hint>
          <p className="cluster">
            <BusyButton busy={save.isPending} type="button" className="rt-primary" onClick={() => save.mutate()}>Confirm</BusyButton>
            <button type="button" /* busy-exempt: back waits for the save */ className="btn-ghost" disabled={save.isPending} onClick={() => setReviewing(false)}>Back</button>
          </p>
        </section>
      ) : (
        !started && (
          <p className="cluster">
            <button type="button" className="rt-primary" disabled={sentences.length === 0} onClick={() => setReviewing(true)}>Review change</button>
            {choice !== saved && <button type="button" className="btn-ghost" onClick={() => setChoice(saved)}>Undo</button>}
          </p>
        )
      )}
    </fieldset>
  );
}
