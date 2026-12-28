import { useRef, useState } from 'react';
import { Sheet } from '../../../app/ui/Sheet';
import { useUnsavedWork } from '../../../app/unsaved-work';
import { expiryWords, whatsappLink } from './state';

// The one-time invitation link (issue #319; FR-IAM-01). The server returns it once, to the inviting administrator, and keeps only a
// hash of it. The app sends it to nobody: the administrator passes it on. It is shown only here, on the page after an invitation
// (LinkBox) and in a sheet over the staff list (LinkSheet, issue #1649): it lives in the screen's own state (never in a query cache),
// a WhatsApp button and a Copy button carry it to the person, and it is gone for good when it is closed.

export interface ShownLink {
  /** The person the link is for, when they are on the list: closing the sheet goes back to their card. */
  userId?: string;
  name: string;
  phone: string | null;
  url: string;
  expiresAt?: string;
  /** "invited" for a new person, "again" for a link made after a first one stopped working, "reset" for a new password (issue #339). */
  kind: 'invited' | 'again' | 'reset';
}

const titleOf = (link: ShownLink) =>
  link.kind === 'invited' ? `${link.name} is invited` : link.kind === 'reset' ? `Sign-in link for ${link.name}` : `New link for ${link.name}`;

/** The words, the link and its two buttons. `onTaken`: the link was copied, by the button or by hand, or opened in WhatsApp. */
function LinkParts({ link, business, onTaken }: { link: ShownLink; business: string; onTaken?: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'selected' | 'failed' | null>(null);
  const field = useRef<HTMLInputElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied('yes');
      onTaken?.();
      return;
    } catch {
      // No clipboard permission (an older phone browser, or iOS in some views): select the link and try the older copy command.
    }
    const input = field.current;
    if (!input) return setCopied('failed');
    try {
      input.focus();
      input.select();
      input.setSelectionRange(0, link.url.length);
    } catch {
      return setCopied('failed');
    }
    let done = false;
    try {
      done = typeof document.execCommand === 'function' && document.execCommand('copy');
    } catch {
      done = false;
    }
    setCopied(done ? 'yes' : 'selected');
    if (done) onTaken?.();
  }

  return (
    <>
      {/* The words are one span (issue #1112): .alert is a flex row, so bare words, the bold date and the words after it were
          three flex items, three narrow columns. As one item they read top to bottom, and an alert icon stays beside the first line. */}
      <p className="alert alert-warning" role="note">
        <span>
          The app does not send it. Send this link to {link.name} yourself: they open it to choose {link.kind === 'reset' ? 'a new' : 'their'} password. It is shown only
          now, works once and stops working on <strong>{expiryWords(link.expiresAt)}</strong>. If it is lost, make another from the staff list.
          {link.kind === 'again' && ' Any link made before has stopped working.'}
        </span>
      </p>
      <label htmlFor="invite-link">{link.kind === 'reset' ? 'Sign-in link' : 'Invitation link'}</label>
      <input id="invite-link" ref={field} readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} onCopy={onTaken} spellCheck={false} />
      <p className="cluster">
        <a className="btn rt-primary" href={whatsappLink({ phone: link.phone, name: link.name, business, url: link.url, expiresAt: link.expiresAt, reset: link.kind === 'reset' })} target="_blank" rel="noopener noreferrer" onClick={onTaken}>
          Send on WhatsApp
        </a>
        <button type="button" onClick={() => void copy()}>Copy the link</button>
      </p>
      {copied === 'yes' && <p role="status" className="alert alert-success">Copied. Paste it into a message.</p>}
      {copied === 'selected' && <p role="status" className="alert alert-info">Your phone would not copy it. The link is selected: press and hold, then choose Copy.</p>}
      {copied === 'failed' && <p role="status" className="alert alert-info">Your phone would not copy it. Press and hold the link above, then choose Copy.</p>}
    </>
  );
}

/** The link as a part of its own page, after an invitation (invite.tsx). */
export function LinkBox({ link, business, onDone, doneLabel }: { link: ShownLink; business: string; onDone: () => void; doneLabel: string }) {
  // The link cannot be shown again: the app never reloads itself while it is here, also after a copy (as on accept-invitation).
  useUnsavedWork(true);
  return (
    <section className="rt-card stack" aria-labelledby="link-title" data-tour="staff-link">
      <h2 id="link-title">{titleOf(link)}</h2>
      <LinkParts link={link} business={business} />
      <p>
        <button type="button" className="btn-ghost" onClick={onDone}>{doneLabel}</button>
      </p>
    </section>
  );
}

/**
 * The link over the staff list (issue #1649), where a box above the list opened off screen. Closing it before the link was copied or
 * opened in WhatsApp asks first, since it cannot be shown again. The question is a sheet of its own, so the phone's Back, which has
 * then taken the first sheet's history step, goes back to the link and never off the page.
 */
export function LinkSheet({ link, business, onDone }: { link: ShownLink; business: string; onDone: () => void }) {
  const [taken, setTaken] = useState(false);
  const [asking, setAsking] = useState(false);
  // Held here and not in LinkParts, so an update waits through the question too.
  useUnsavedWork(true);
  return (
    <>
      <Sheet open={!asking} onClose={() => (taken ? onDone() : setAsking(true))} title={titleOf(link)} focusTitle>
        <div className="stack" data-tour="staff-link">
          <LinkParts link={link} business={business} onTaken={() => setTaken(true)} />
        </div>
      </Sheet>
      <Sheet
        open={asking}
        onClose={() => setAsking(false)}
        title="Close without sending the link?"
        focusTitle
        actions={
          <>
            <button type="button" className="btn-ghost" onClick={onDone}>Close anyway</button>
            <button type="button" className="rt-primary" onClick={() => setAsking(false)}>Go back to the link</button>
          </>
        }
      >
        <p>You have not copied the link for {link.name} or opened it in WhatsApp. It cannot be shown again, so they would need another one.</p>
      </Sheet>
    </>
  );
}
