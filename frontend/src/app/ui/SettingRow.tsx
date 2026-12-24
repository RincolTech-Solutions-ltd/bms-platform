import type { InputHTMLAttributes, ReactNode } from 'react';

// One setting as a plain row (issue #1412, docs/ui-rules.md rule 64): its name on the first line, one short line under it, and the
// switch, the choice or the small box at the end. The whole row is the tap target of a switch. The look is `.settings-page` in
// src/app/ui/settings.css, which also keeps every other box of a settings page out of the card it stands in.

type Input = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id' | 'name' | 'className'>;

/** A switch or, with `type="radio"`, one choice of several. What it does in more than a line stands under the row, in a `Hint`. */
export function SettingRow({ title, hint, type = 'checkbox', group, ...input }: Input & { title: ReactNode; hint?: ReactNode; type?: 'checkbox' | 'radio'; /** The name the choices of one question share. */ group?: string }) {
  return (
    <label className="set-row">
      <span className="set-words">
        <strong>{title}</strong>
        {hint && <span className="hint"> {hint}</span>}
      </span>
      <input {...input} type={type} name={group} />
    </label>
  );
}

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
