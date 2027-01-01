import type { InputHTMLAttributes, ReactNode } from 'react';

// One setting as a plain row (issue #1412, docs/ui-rules.md rule 64): its name on the first line, one short line under it, and the
// tick, the switch, the choice or the small box at the end. The whole row is the tap target. The switch is the app's one rounded switch
// (issue #1795): a checkbox underneath, so a tap, a key and a screen reader (role switch) all know it. The look is `.settings-page` in
// src/app/ui/settings.css, which also keeps every other box of a settings page out of the card it stands in.

type Input = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id' | 'name' | 'className'>;

/**
 * A tick: one of a list, words a person agrees to, or a setting that stands only after a Save. `type="switch"`: a setting that is on or off
 * the moment it is tapped. `type="radio"`: one choice of several. What it does in more than a line stands under the row, in a `Hint`. `unknown`: whether it is on could not be read, or not yet, so no switch is drawn,
 * since one drawn empty says Off.
 */
export function SettingRow({ title, hint, type = 'checkbox', group, unknown = false, ...input }: Input & { title: ReactNode; hint?: ReactNode; type?: 'checkbox' | 'switch' | 'radio'; /** The name the choices of one question share. */ group?: string; unknown?: boolean }) {
  const words = (
    <span className="set-words">
      <strong>{title}</strong>
      {hint && <span className="hint"> {hint}</span>}
    </span>
  );
  if (unknown) return <div className="set-row">{words}</div>;
  return (
    <label className="set-row">
      {words}
      {type === 'switch' ? <input {...input} type="checkbox" role="switch" className="switch" /> : <input {...input} type={type} name={group} />}
    </label>
  );
}

/**
 * Switches over a list, that show, hide or group it at once (issue #1810): on a phone a row each, as on a settings page; on a wide screen side by
 * side, each switch beside its words.
 */
export const ListSwitches = ({ children }: { children: ReactNode }) => <div className="list-switches">{children}</div>;

/** A number or another short value, typed in a small box at the end of its row; what is wrong with it stands under the row. */
export function SettingBox({ id, title, hint, problem, ...input }: Input & { id: string; title: string; hint?: ReactNode; problem?: string | null }) {
  const about = [hint && `${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(' ');
  return (
    <div className="set-row set-row-box">
      <div className="set-words">
        <label htmlFor={id}>{title}</label>
        {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      </div>
      <input {...input} id={id} aria-invalid={Boolean(problem)} aria-describedby={about || undefined} autoComplete="off" />
      {problem && <p className="field-error" role="alert" id={`${id}-problem`}>{problem}</p>}
    </div>
  );
}
