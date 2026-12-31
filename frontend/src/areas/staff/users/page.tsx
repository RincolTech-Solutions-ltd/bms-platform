import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOnline } from '../../../offline/offline-context';
import { NeedsInternet } from '../../../offline/keep-entry';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { type AdminCredential, SignInResetError, resetUserSignIn } from '../../../api/sign-in-reset';
import { type RoleAssignmentRequest, type StaffUser, users } from '../../../api/users';
import { useShellBrand } from '../../../app/branding';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Highlight, NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { useStaff } from '../context';
import { LinkSheet, type ShownLink } from './link-box';
import { RoleEditor } from './role-editor';
import { WhoCanDoWhat } from './who-can-do-what';
import { ResetPanel } from './reset-panel';
import { TransferOwner } from './transfer-owner';
import { ContactEditor } from './contact-editor';
import { canActOn, canManageUsers, canResetSignIn, contactLine, matchesSearch, offeredChoices, ownershipTargets, roleChoices, roleLines, showUsers, statusWords } from './state';
import { NoAccess } from '../../../app/ui/EmptyState';
import { useSayDone } from '../retail/toast';
import { Reach } from '../../../offline/not-the-internet';

// Staff users (issue #319; FR-IAM-01, FR-IAM-02, FR-IAM-08): who works in the business, what each person may do, and who has not
// joined yet. Anyone who may read the list sees it; an administrator also invites, gets a new link, changes roles and deactivates.
// The one-time link of a resend is shown once, in a sheet over the page (issue #1649), and is never kept. Reset sign-in (issue #339) makes such a link for an active
// person who forgot their password, after the administrator types a code from their own authenticator app (or their own password).
// The Owner (ADR-062) carries a badge; only the Owner is offered the actions on another administrator and Transfer ownership, and the
// Owner's own card offers no action to anyone else. The server refuses the same with 403 owner_only and owner_protected. Sign out
// their devices (issue #647) ends every session of an active person at once, for a lost or stolen phone; they stay active.
// Change email or phone (issue #883) stands beside Change roles and opens the form My details uses (contact-editor.tsx).

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

const BADGE: Record<string, string> = { invited: 'badge badge-warning', active: 'badge badge-success', deactivated: 'badge' };

type Mode = { kind: 'roles' | 'contact' | 'deactivate' | 'reset' | 'sign-out'; id: string } | null;

export function UsersScreen() {
  const sayDone = useSayDone();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const brand = useShellBrand();
  const allowed = showUsers(me);
  const canManage = canManageUsers(me);
  const online = useOnline();
  const search = useLiveSearch();
  const list = useQuery({ queryKey: ['staff-users'], queryFn: users.list, enabled: allowed });
  const roles = useQuery({ queryKey: ['staff-roles'], queryFn: users.roles, enabled: allowed });
  const branches = useQuery({ queryKey: ['staff-branches'], queryFn: users.branches, enabled: allowed });
  const [mode, setMode] = useState<Mode>(null);
  const [link, setLink] = useState<ShownLink | null>(null);
  // A refusal is said on the card of the person it is about (issue #1649): above the list it was off screen on a phone.
  const [error, setError] = useState<{ userId?: string; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);
  // One action at a time: a second tap before the first answer must not send a second request.
  const working = useRef(false);

  if (!allowed) {
    return (
      <main className="rt ln">
        <PageTitle title="Staff" />
        <NoAccess />
      </main>
    );
  }

  async function act(user: StaffUser, run: () => Promise<string | null>) {
    if (working.current) return;
    working.current = true;
    setBusyId(user.id ?? null);
    setError(null);
    try {
      const done = await run();
      if (done) sayDone(done);
      await queryClient.invalidateQueries({ queryKey: ['staff-users'] });
      void queryClient.invalidateQueries({ queryKey: ['setup-users'] });
    } catch (e) {
      setError({ userId: user.id, text: messageOf(e) });
    } finally {
      working.current = false;
      setBusyId(null);
    }
  }

  const resend = (user: StaffUser) =>
    act(user, async () => {
      const made = await users.reissue(user.id ?? '');
      setLink({ userId: user.id, name: user.full_name ?? 'this person', phone: user.phone_e164 ?? null, url: made.url ?? '', expiresAt: made.expires_at, kind: 'again' });
      return null;
    });

  // The link of a reset is held in this screen's state only, like the invitation link, and the proof the administrator typed is not kept.
  async function resetSignIn(user: StaffUser, credential: AdminCredential): Promise<string | null> {
    // The panel has already cleared what was typed, so a refusal here must say why (issue #369).
    if (working.current) return 'Another change is still being sent. Wait for it to finish, then type it again.';
    working.current = true;
    setBusyId(user.id ?? null);
    try {
      const made = await resetUserSignIn(user.id ?? '', credential);
      setLink({ userId: user.id, name: user.full_name ?? 'this person', phone: user.phone_e164 ?? null, url: made.url, expiresAt: made.expiresAt, kind: 'reset' });
      setMode(null);
      return null;
    } catch (e) {
      // The server asked for the other kind of proof: /me is out of date (two-step sign-in was turned on or off elsewhere), so read
      // it again and the panel asks for the right one.
      if (e instanceof SignInResetError && (e.code === 'totp_required' || e.code === 'password_required')) {
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
      return messageOf(e);
    } finally {
      working.current = false;
      setBusyId(null);
    }
  }

  // The sheet closes back to the card it was opened from: the button that opened it may be gone (the reset form is).
  function closeLink() {
    const card = document.getElementById(`staff-${link?.userId}`);
    setLink(null);
    window.setTimeout(() => card?.focus({ preventScroll: true }));
  }

  const deactivate = (user: StaffUser) =>
    act(user, async () => {
      await users.deactivate(user.id ?? '');
      setMode(null);
      return `${user.full_name ?? 'Person'} deactivated`;
    });

  // A lost or stolen phone (issue #647): every device of the person is signed out at once; they stay active.
  const signOutDevices = (user: StaffUser) =>
    act(user, async () => {
      await users.signOutDevices(user.id ?? '');
      setMode(null);
      return `${user.full_name ?? 'Person'} signed out everywhere`;
    });

  async function transferOwnership(to: StaffUser, credential: { totpCode?: string; password?: string }): Promise<string | null> {
    if (working.current) return null;
    working.current = true;
    try {
      await users.transferOwnership(to.id ?? '', credential);
      setTransferring(false);
      sayDone(to.full_name ? `Owner changed to ${to.full_name}` : 'Owner changed');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['staff-users'] });
      return null;
    } catch (e) {
      return messageOf(e);
    } finally {
      working.current = false;
    }
  }

  async function saveRoles(user: StaffUser, next: RoleAssignmentRequest[], version: number): Promise<StaffUser> {
    try {
      const saved = await users.setRoles(user.id ?? '', version, next);
      setMode(null);
      sayDone(user.full_name ? `Roles saved for ${user.full_name}` : 'Roles saved');
      // One's own roles decide what this page offers, and they come from /me: read them again.
      if (user.id === me.user_id) await queryClient.invalidateQueries({ queryKey: ['me'] });
      return saved;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['staff-users'] });
    }
  }

  const all = list.data ?? [];
  const shown = search.term === '' ? all : all.filter((u) => matchesSearch(u, search.term));
  const roleList = roles.data ?? [];
  const branchList = branches.data ?? [];
  const allChoices = roleChoices(roleList, me.modules);
  const choices = offeredChoices(allChoices, me, all);
  const targets = ownershipTargets(me, all);

  return (
    <main className="rt ln stack">
      <PageTitle title="Staff" />
      {/* Issue #1055 (ADR-154): a user or role change stays online, said before anything is typed. */}
      <NeedsInternet what="Inviting someone or changing a person's roles" />
      <p>The people who work in your business, and what each may do. A person still marked Invited has not opened their link yet.</p>
      {canManage && online ? (
        <p>
          <Link to="/staff/users/new" className="btn rt-primary" data-tour="staff-invite">Invite someone</Link>
        </p>
      ) : canManage ? (
        // Offline the tour still points here, at the line that says why Invite someone is not shown (ADR-154).
        <p className="hint" data-tour="staff-invite" data-testid="online-only"><Reach>Inviting someone needs the internet. Connect, then invite here.</Reach></p>
      ) : (
        <p className="hint">Only an administrator can invite people or change roles.</p>
      )}
      <WhoCanDoWhat roles={roleList} modules={me.modules} />
      {me.is_owner === true && (
        <div className="rt-card stack" data-tour="staff-transfer-owner">
          <p>You are the <strong>owner</strong> of this business. Only you can add, remove or change an administrator, and nobody can remove you.</p>
          {me.mfa_enabled !== true && (
            <p role="status" className="alert alert-warning">
              Turn on two-step sign-in, so that someone who learns your password still cannot get into the owner's account.{' '}
              <Link to="/staff/two-step">Turn it on</Link>
            </p>
          )}
          {transferring ? (
            <TransferOwner targets={targets} mfaEnabled={me.mfa_enabled === true} onSend={transferOwnership} onCancel={() => setTransferring(false)} />
          ) : (
            online && <p>
              <button type="button" /* busy-exempt: opens a panel */ className="btn-ghost btn-sm" disabled={busyId !== null || list.isPending} onClick={() => { setTransferring(true); setError(null); }}>
                Transfer ownership
              </button>
            </p>
          )}
        </div>
      )}
      {link && <LinkSheet link={link} business={brand.name || 'our business'} onDone={closeLink} />}
      {list.isPending && <p className="loading">Loading your staff</p>}
      {list.isError && <p role="alert" className="alert alert-danger">{messageOf(list.error)}</p>}
      {roles.isError && <p role="alert" className="alert alert-warning">The role names could not be loaded, so roles are shown by their key.</p>}
      {list.data && (
        <>
          <form role="search" className="ln-search" data-tour="staff-search" onSubmit={(e) => { e.preventDefault(); search.flush(); }}>
            <SearchBox id="staff-q" label="Find a person" search={search} fetching={false} count={shown.length} hint="A name, a phone number or an email" />
          </form>
          <SearchResults fetching={search.pending}>
            {all.length === 0 ? (
              <div className="empty-state">
                <p>No staff yet.</p>
                {canManage && <p>Tap Invite someone to add the first person.</p>}
              </div>
            ) : shown.length === 0 ? (
              <NoResults term={search.term} onClear={search.clear} noun="people" />
            ) : (
              <ul className="ln-list stack" data-tour="staff-list">
                {shown.map((u) => (
                  <li key={u.id} id={`staff-${u.id}`} tabIndex={-1} className="rt-card stack">
                    <p>
                      <strong><Highlight text={u.full_name ?? ''} term={search.term} /></strong>{' '}
                      <span className={BADGE[u.status ?? ''] ?? 'badge'}>{statusWords(u.status)}</span>
                      {u.is_owner === true && <> <span className="badge badge-info">Owner</span></>}
                      {u.id === me.user_id && <span className="hint"> (you)</span>}
                    </p>
                    <p className="hint"><Highlight text={contactLine(u)} term={search.term} /></p>
                    <ul>
                      {roleLines(u, branchList, roleList).map((line) => <li key={line}>{line}</li>)}
                    </ul>
                    {online && canActOn(me, u, all) && u.status !== 'deactivated' && mode?.id !== u.id && (
                      <p className="cluster">
                        {u.status === 'invited' && (
                          <BusyButton type="button" className="btn-sm" busy={busyId === u.id} disabled={busyId !== null} onClick={() => void resend(u)}>
                            Get a new link
                          </BusyButton>
                        )}
                        <button type="button" /* busy-exempt: opens a panel */ className="btn-sm" disabled={busyId !== null} onClick={() => { setMode({ kind: 'roles', id: u.id ?? '' }); setError(null); }}>
                          Change roles
                        </button>
                        <button type="button" /* busy-exempt: opens a panel */ className="btn-sm" disabled={busyId !== null} onClick={() => { setMode({ kind: 'contact', id: u.id ?? '' }); setError(null); }}>
                          Change email or phone
                        </button>
                        {canResetSignIn(me, u) && (
                          <button type="button" /* busy-exempt: opens a panel */ className="btn-sm" disabled={busyId !== null} onClick={() => { setMode({ kind: 'reset', id: u.id ?? '' }); setError(null); }}>
                            Reset sign-in
                          </button>
                        )}
                        {u.id !== me.user_id && u.status === 'active' && (
                          <button type="button" /* busy-exempt: opens a panel */ className="btn-ghost btn-sm" disabled={busyId !== null} onClick={() => { setMode({ kind: 'sign-out', id: u.id ?? '' }); setError(null); }}>
                            Sign out their devices
                          </button>
                        )}
                        {u.id !== me.user_id && (
                          <button type="button" /* busy-exempt: opens a panel */ className="btn-ghost btn-sm" disabled={busyId !== null} onClick={() => { setMode({ kind: 'deactivate', id: u.id ?? '' }); setError(null); }}>
                            Deactivate
                          </button>
                        )}
                      </p>
                    )}
                    {error?.userId === u.id && <p role="alert" className="alert alert-danger">{error?.text}</p>}
                    {mode?.id === u.id && mode?.kind === 'roles' && (
                      <RoleEditor user={u} self={u.id === me.user_id} roles={u.id === me.user_id ? allChoices : choices} branches={branchList} retail={!me.modules || me.modules.includes('retail')} onSave={(next, version) => saveRoles(u, next, version)} onRead={() => users.get(u.id ?? '')} onCancel={() => setMode(null)} />
                    )}
                    {canManage && !canActOn(me, u, all) && u.status !== 'deactivated' && (
                      <p className="hint">{u.is_owner === true ? 'Only the owner can change the owner\'s email or phone, from My details.' : 'Only the owner can change an administrator\'s email or phone.'}</p>
                    )}
                    {mode?.id === u.id && mode?.kind === 'contact' && (
                      <div className="rt-card stack">
                        <ContactEditor user={u} self={u.id === me.user_id} owner={me.is_owner === true} mfaEnabled={me.mfa_enabled === true} withName={false} onDone={() => setMode(null)} onCancel={() => setMode(null)} />
                      </div>
                    )}
                    {mode?.id === u.id && mode?.kind === 'reset' && (
                      <ResetPanel user={u} mfaEnabled={me.mfa_enabled === true} onSend={(credential) => resetSignIn(u, credential)} onCancel={() => setMode(null)} />
                    )}
                    {mode?.id === u.id && mode?.kind === 'sign-out' && (
                      <div className="alert alert-warning stack" role="group" aria-label={`Sign out ${u.full_name}`}>
                        <p>Sign <strong>{u.full_name}</strong> out on every phone and computer? Notifications stop there too. Use this when their phone is lost or stolen. They stay on your business's staff and sign in again with their password.</p>
                        <p className="cluster">
                          <BusyButton type="button" className="btn-danger" busy={busyId === u.id} disabled={busyId !== null} onClick={() => void signOutDevices(u)}>
                            Yes, sign them out
                          </BusyButton>
                          <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={busyId !== null} onClick={() => setMode(null)}>Cancel</button>
                        </p>
                      </div>
                    )}
                    {mode?.id === u.id && mode?.kind === 'deactivate' && (
                      <div className="alert alert-warning stack" role="group" aria-label={`Deactivate ${u.full_name}`}>
                        <p>Deactivate <strong>{u.full_name}</strong>? They are signed out at once and cannot sign in again. Everything they recorded stays on the books.</p>
                        <p className="cluster">
                          <BusyButton type="button" className="btn-danger" busy={busyId === u.id} disabled={busyId !== null} onClick={() => void deactivate(u)}>
                            Yes, deactivate
                          </BusyButton>
                          <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={busyId !== null} onClick={() => setMode(null)}>Keep them</button>
                        </p>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SearchResults>
        </>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/users')({ component: UsersScreen });
