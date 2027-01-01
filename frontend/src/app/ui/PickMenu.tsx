import { useState } from 'react';
import { icons } from '../../components/icons';
import { Sheet } from './Sheet';

// One choice among a few, on a phone: the button says what is chosen, a tap opens the choices from the bottom, and a tap on one
// chooses it and closes. Nothing to order, take out or finish.

export interface Pick<T extends string> { value: T; label: string; hint?: string; /** Cannot be chosen now (issue #1502). */ disabled?: boolean }

export function PickRows<T extends string>({ picks, value, onPick }: { picks: readonly Pick<T>[]; value: T | undefined; onPick: (value: T) => void }) {
  return (
    <ul className="pick-rows">
      {picks.map((p) => (
        <li key={p.value}>
          <button type="button" className="pick-row" aria-pressed={p.value === value} disabled={p.disabled} onClick={() => onPick(p.value)}>
            <span>
              <span>{p.label}</span>
              {p.hint && <> <span className="hint">{p.hint}</span></>}
            </span>
            {p.value === value && icons.check}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function PickMenu<T extends string>({ title, picks, value, onPick, tour, holds, now: short }: { title: string; picks: readonly Pick<T>[]; value: T; onPick: (value: T) => void; tour?: string; /** The laptop's control a tour points at, which this menu stands for. */ holds?: string; /** Said on the button in place of the choice's own words, where the title beside it says the rest. */ now?: string }) {
  const [open, setOpen] = useState(false);
  const now = picks.find((p) => p.value === value)?.label ?? title;
  return (
    <>
      <button type="button" className="btn-ghost pick-menu" aria-haspopup="dialog" aria-label={`${title}: ${now}`} data-tour={tour} data-tour-also={holds} onClick={() => setOpen(true)}>
        <span>{short ?? now}</span>
        {icons.chevron}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <PickRows picks={picks} value={value} onPick={(next) => { setOpen(false); onPick(next); }} />
      </Sheet>
    </>
  );
}
