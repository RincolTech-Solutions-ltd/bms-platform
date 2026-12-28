import { Link } from '@tanstack/react-router';
import { useLayoutEffect, useState } from 'react';
import type { Me } from '../api/client';
import { icons } from '../components/icons';
import { busyNow } from '../install/asking';
import { ENTRIES, newsFor, type NewEntry } from './entries';
import { markSeen, noteFirstVisit, unseen } from './seen';

// The one line on Home after an update that brought something for this person (issue #1623, ADR-244): the newest change, a way to the
// list, and Close. Opened or closed once it is gone for that person on that phone.

/** A notice of the shell (over the page) or of Home itself. Each of them asks for something; this line can wait. */
const NOTICES = '.nav-layout-main > :is(.alert, .card, aside), main > .alert';

/**
 * Whether nothing else speaks to the person: this line comes last. Looked at before Home is painted; when a notice comes later the line gives
 * way, and stays away until Home opens again, so it never pushes the cards down. The cover of an update hides all of Home, the line too.
 */
function useRoom(): boolean {
  const [room, setRoom] = useState(() => !busyNow());
  useLayoutEffect(() => {
    if (!room) return;
    const look = () => document.querySelector(NOTICES) !== null && setRoom(false);
    const watch = new MutationObserver(look);
    // Only the places where a notice is added: not every change of the page.
    for (const place of [document.querySelector('.nav-layout-main'), document.querySelector('main')]) {
      if (place) watch.observe(place, { childList: true });
    }
    look();
    return () => watch.disconnect();
  }, [room]);
  return room;
}

export function WhatsNewLine({ me, entries = ENTRIES }: { me: Me; entries?: readonly NewEntry[] }) {
  const ids = entries.map((entry) => entry.id);
  const [fresh, setFresh] = useState(() => {
    noteFirstVisit(me);
    return unseen(me.user_id, ids);
  });
  const room = useRoom();
  const entry = newsFor(me, entries).find((e) => fresh.includes(e.id));
  if (!entry || !room) return null;
  return (
    <div role="note" aria-label="What is new" className="whats-new-line" data-testid="whats-new-line">
      <p>
        <strong>New:</strong> {entry.text}
      </p>
      <Link to="/staff/whats-new" className="btn btn-sm">See what is new</Link>
      <button
        type="button"
        className="whats-new-close"
        aria-label="Close"
        onClick={() => {
          markSeen(me.user_id, ids);
          setFresh([]);
        }}
      >
        {icons.close}
      </button>
    </div>
  );
}
