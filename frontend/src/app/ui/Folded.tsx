import { useId, useState, type ReactNode } from 'react';
import { icons } from '../../components/icons';

// JUSTIFICATION-A3: the two count notices of My stock take a card each; on a phone each is one row that opens (issue #1395), so
// the list starts on the first screen and the notice is still read there.
/** Its children as they are, or on a phone (`on`) behind one 48px row that names them and opens them in place. */
export function Folded({ on, label, children }: { on: boolean; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!on) return <>{children}</>;
  return (
    <div className="folded">
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {label}
        {icons.chevron}
      </button>
      {open && <div id={id} className="stack">{children}</div>}
    </div>
  );
}
