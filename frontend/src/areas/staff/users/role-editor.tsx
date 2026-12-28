import { useRef, useState } from 'react';
import type { RoleAssignmentRequest, StaffBranch, StaffUser } from '../../../api/users';
import { Answers } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChangedMeanwhile, isStale, useEditForm, type EditForm } from '../../../app/ui/edit-form';
import { RolePick } from './role-pick';
import { COSTS, TENANT_ADMIN, assignmentsFor, branchUnavailable, costsFit, needsBranches, roleLines, roleRows, type RoleChoice, type RoleRow } from './state';

// Change what a person may do: their roles, each with the shops and stores it applies in unless it is the administrator (PUT
// /users/{id}/roles replaces the whole list, one assignment per branch, ADR-055). The last active administrator cannot be changed away;
// the server refuses it and the words arrive here.

type Row = RoleRow;

interface RoleEditorProps {
  user: StaffUser;
  /** The person changing the roles is the person whose roles they are. */
  self?: boolean;
  roles: RoleChoice[];
  branches: StaffBranch[];
  /** Saves over this version of the person, and throws when it was not saved. */
  onSave: (roles: RoleAssignmentRequest[], version: number) => Promise<StaffUser>;
  /** The person as they are now, read after a save was refused. */
  onRead: () => Promise<StaffUser | undefined>;
  onCancel: () => void;
  /** The business has the retail module: its branches are shops and stores. */
  retail?: boolean;
}

/**
 * Changes a person's roles over the list as it was when the form opened (issue #1436): a role another administrator gave or took away
 * meanwhile is never taken back or given again by this form.
 */
export function RoleEditor(props: RoleEditorProps) {
  const edit = useEditForm<StaffUser>(props.user);
  return <RoleFields key={edit.round} {...props} user={edit.from ?? props.user} edit={edit} />;
}

function RoleFields({ edit, user, self = false, roles, branches, onSave, onRead, onCancel, retail = true }: RoleEditorProps & { edit: EditForm<StaffUser> }) {
  const [rows, setRows] = useState<Row[]>(() => roleRows(user));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const ready = rows.length > 0 && rows.every((r) => r.roleKey !== '') && !rows.some((r) => r.branchIds.some((b) => branchUnavailable(b, branches)) || needsBranches(r.roleKey, r.branchIds));
  // Taking the administrator role off yourself ends your right to this page's actions the moment it is saved.
  const droppingOwnAdmin = self && (user.roles ?? []).some((r) => r.role_key === TENANT_ADMIN) && !rows.some((r) => r.roleKey === TENANT_ADMIN);

  async function save() {
    if (!ready || saving.current) return;
    if (droppingOwnAdmin && !confirming) {
      setConfirming(true);
      return;
    }
    saving.current = true;
    // toast-exempt: said elsewhere: the Staff users screen says the roles are saved through onSave
    setBusy(true);
    setError(null);
    const next = rows.flatMap((r) => assignmentsFor(r.roleKey, r.branchIds));
    // The names the pick-list shows, with where each role applies.
    const yours = roleLines({ ...user, roles: next }, branches, roles.map((r) => ({ key: r.key, name: r.label }))).join('; ');
    try {
      await edit.save({ send: (version) => onSave(next, version), read: onRead, fields: (u) => roleRows(u).map((r) => [r.roleKey, [...r.branchIds].sort()]).sort() }, yours);
    } catch (e) {
      if (!isStale(e)) setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
      setConfirming(false);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="rt-card form-stack"
      aria-label={`Change the roles of ${user.full_name ?? 'this person'}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3>Roles of {user.full_name}</h3>
      <ChangedMeanwhile name={`the roles of ${user.full_name ?? 'this person'}`} refused={edit.refused} />
      {rows.map((row, i) => (
        <div key={i} className="stack">
          <RolePick
            // The buying prices go on top of a role that sees selling prices (ADR-247); a row that already gives them keeps its words.
            roles={roles.filter((r) => r.key !== COSTS || row.roleKey === COSTS || costsFit(rows.map((x) => x.roleKey)))}
            branches={branches}
            roleKey={row.roleKey}
            branchIds={row.branchIds}
            retail={retail}
            showMissing
            label={rows.length > 1 ? `Role ${i + 1}` : 'Role'}
            disabled={busy}
            onChange={(next) => { setConfirming(false); setRows((all) => all.map((r, j) => (j === i ? next : r))); }}
          />
          {rows.length > 1 && (
            <button type="button" /* busy-exempt: only changes the form */ className="btn-ghost btn-sm" disabled={busy} onClick={() => setRows((all) => all.filter((_, j) => j !== i))}>
              Remove this role
            </button>
          )}
        </div>
      ))}
      {!rows.some((r) => r.roleKey === TENANT_ADMIN) && (
        <p>
          <button type="button" /* busy-exempt: only changes the form */ className="btn-ghost btn-sm" disabled={busy} onClick={() => setRows((all) => [...all, { roleKey: '', branchIds: [] }])}>
            Add another role
          </button>
        </p>
      )}
      {error && <p role="alert" className="alert alert-danger">{error}</p>}
      {confirming && (
        <p role="alert" className="alert alert-warning">
          You are taking the administrator role off <strong>your own</strong> account. You will no longer be able to invite people, change roles or
          deactivate anyone, and only another administrator can give the role back. Tap the button again to go ahead.
        </p>
      )}
      <Answers>
        <BusyButton type="submit" className={confirming ? 'btn-danger' : 'rt-primary'} busy={busy} notReady={!ready}>
          {confirming ? 'Yes, remove my administrator role' : 'Save the roles'}
        </BusyButton>
        <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </Answers>
    </form>
  );
}
