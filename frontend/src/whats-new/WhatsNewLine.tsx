import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { Me } from '../api/client';
import { icons } from '../components/icons';
import { busyNow, updatingNow } from '../install/asking';
import { ENTRIES, newsFor, type NewEntry } from './entries';
import { markSeen, noteFirstVisit, unseen } from './seen';

// The one line on Home after an update that brought something for this person (issue #1623, ADR-244): the newest change, a way to the
// list, and Close. Opened or closed once it is gone for that person on that phone.

/** A notice of the shell (over the page) or of Home itself. Each of them asks for something; this line can wait. */
const NOTICES = '.nav-layout-main > :is(.alert, .card, aside), main > .alert';

const roomNow = () => !updatingNow() && !busyNow() && document.querySelector(NOTICES) === null;

/** Whether nothing else speaks to the person: this line comes last, and gives way when another notice comes. */
function useRoom(): boolean {
  const [room, setRoom] = useState(roomNow);
  useEffect(() => {
    const look = () => setRoom(roomNow());
    const watch = new MutationObserver(look);
    // Only the places where a notice, a sheet or the update cover is added: not every change of the page.
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-updating'] });
    for (const place of [document.body, document.querySelector('.nav-layout-main'), document.querySelector('main')]) {
      if (place) watch.observe(place, { childList: true });
    }
    look();
    return () => watch.disconnect();
  }, []);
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
