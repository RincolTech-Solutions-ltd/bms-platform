import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { showWhen } from '../../../api/business-day';
import { type PushDevice, pushApi } from '../../../api/push';
import { THEME_LABELS } from '../../../app/shell';
import { THEME_CHOICES, useThemeChoice } from '../../../app/theme-mode';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { SettingRow } from '../../../app/ui/SettingRow';
import { Hint } from '../../../app/ui/Hint';
import { InstallPanel } from '../../../install/InstallPrompt';
import { isIosDevice } from '../../../install/install';
import { PushFailed, type PushState, blockedHelp, createPush } from '../../../push/push';

// Notifications (ADR-050). For the person using this device: install BMS as an app, choose how it looks (issue #452), and turn on notifications
// for the things that need them (a sale voided, a write-off made alone, an approval limit raised, stock sent to their branch, an
// approval waiting for them). The permission question is asked only when the switch is tapped, never when the page opens. The
// switch comes first, since it is what the page is named after (issue #1515), then the devices, the install and the look. The
// list shows the person's own devices and lets them remove one; the server never shows an address or a key.

const defaultPush = createPush();

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

const isOn = (state: PushState | undefined) => state === 'on';

/** What the switch says about this device, in plain words. */
export function stateWords(state: PushState | undefined, ios: boolean): string {
  switch (state) {
    case 'on':
      return 'On. This device will tell you when something needs you.';
    case 'off':
      return 'Off. Turn it on to hear when something needs you.';
    case 'stopped':
      return 'Off. Notifications stopped here when this device was removed, signed out everywhere, or your password was changed. To get them here again, tap the switch.';
    case 'blocked':
      return `Blocked. ${blockedHelp(ios)}`;
    case 'not_offered':
      return 'Notifications are not switched on for BMS here yet. Ask your administrator.';
    case 'unsupported':
      return ios
        ? 'On an iPhone or iPad, first add BMS to your home screen (see Install the app below), then open BMS from its icon and turn this on.'
        : 'This browser cannot show notifications from BMS.';
    default:
      return 'Checking this device.';
  }
}

/** What did not go through, what to do about it, and Try again in the same place (ui rule 76), with the way out where there is one. */
function Failure({ error, busy, again, turnOff }: { error: Error; busy: boolean; again: () => void; turnOff?: () => void }) {
  return (
    <div className="alert alert-danger alert-stack">
      <div role="alert">
        {error instanceof PushFailed && <strong>{error.title} </strong>}
        {messageOf(error)}
      </div>
      {turnOff ? (
        <Unchecked busy={busy} again={again} turnOff={turnOff} />
      ) : (
        <BusyButton type="button" className="btn-sm" busy={busy} onClick={again}>
          Try again
        </BusyButton>
      )}
    </div>
  );
}

/** What a person can do while it is not known whether this device is on: the switch cannot be used then, so off has its own button. */
function Unchecked({ busy, again, turnOff }: { busy: boolean; again: () => void; turnOff: () => void }) {
  return (
    <div className="cluster">
      <BusyButton type="button" className="btn-primary" busy={busy} onClick={again}>
        Try again
      </BusyButton>
      <button type="button" /* busy-exempt: the switch says Working itself, and this button goes then */ onClick={turnOff}>
        Turn off on this device
      </button>
    </div>
  );
}

/** Why the check of this device did not go through, and what to do: the words of the cause, since a refusal is not the internet. */
const uncheckedWords = (e: Error) => `Could not check this device. ${e.message}`;

export function PushToggle({ push = defaultPush }: { push?: ReturnType<typeof createPush> }) {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ['push-state'], queryFn: () => push.state(), retry: false });
  const [error, setError] = useState<Error | null>(null);
  // busy-exempt: the switch sends it on change and says Working itself
  const change = useMutation({
    mutationFn: ({ work }: { on: boolean; work: Promise<PushState> }) => work,
    onSuccess: (next) => {
      setError(null);
      queryClient.setQueryData(['push-state'], next);
      void queryClient.invalidateQueries({ queryKey: ['push-devices'] });
    },
    onError: (e) => {
      setError(e);
      void queryClient.invalidateQueries({ queryKey: ['push-state'] });
    },
    meta: { success: (next: PushState, { on }: { on: boolean }) => (on !== isOn(next) ? null : on ? 'Notifications turned on' : 'Notifications turned off'), what: 'The change to notifications on this device' },
  });
  // Started here and not by the mutation, which waits a moment first: the browser's question must come inside the tap (issue #1779).
  const start = (on: boolean) => {
    if (change.isPending) return;
    const work = on ? push.enable() : push.disable();
    work.catch(() => undefined);
    change.mutate({ on, work });
  };
  const current = state.data;
  const on = isOn(current);
  // Only a state the person can change shows an enabled switch: blocked, unsupported and not offered are explained instead.
  const usable = current === 'on' || current === 'off' || current === 'stopped';
  // Not read yet, or not read: no switch at all (issue #1795). The words under it say which.
  const known = current !== undefined && !state.isError;
  return (
    <div className="stack">
      <SettingRow
        type="switch"
        title="Notifications on this device"
        unknown={!known}
        checked={on}
        disabled={!usable || change.isPending}
        onChange={(e) => start(e.target.checked)}
        aria-describedby="push-state-words"
      />
      <p id="push-state-words" role="status">
        {change.isPending ? 'Working. This can take up to a minute.' : state.isError ? (error ? 'Could not check this device.' : uncheckedWords(state.error)) : stateWords(current, isIosDevice())}
      </p>
      {error && !change.isPending && <Failure error={error} busy={change.isPending} again={() => start(change.variables?.on ?? true)} turnOff={state.isError && change.variables?.on ? () => start(false) : undefined} />}
      {/* An installed app has no button to reload a page, so the check is asked again here (issue #1782). */}
      {state.isError && !error && !change.isPending && (
        <Unchecked busy={state.isFetching} again={() => void state.refetch()} turnOff={() => start(false)} />
      )}
    </div>
  );
}

function Devices({ push }: { push: ReturnType<typeof createPush> }) {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['push-devices'], queryFn: () => pushApi.list(), retry: false });
  // The same read as the switch above (one cache entry): whether that switch can be turned on here.
  const state = useQuery({ queryKey: ['push-state'], queryFn: () => push.state(), retry: false });
  const [error, setError] = useState<Error | null>(null);
  const remove = useMutation({
    mutationFn: (device: PushDevice) => push.remove(device.id ?? ''),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['push-devices'] });
      void queryClient.invalidateQueries({ queryKey: ['push-state'] });
    },
    onError: (e) => {
      setError(e);
      void queryClient.invalidateQueries({ queryKey: ['push-devices'] });
      void queryClient.invalidateQueries({ queryKey: ['push-state'] });
    },
    meta: { success: (_: unknown, device: PushDevice) => `${device.label ?? 'The device'} no longer gets notifications`, what: (device: PushDevice) => `The removal of ${device.label ?? 'the device'}` },
  });
  const devices = list.data ?? [];
  return (
    <div className="stack">
      {error && !remove.isPending && <Failure error={error} busy={remove.isPending} again={() => remove.variables && remove.mutate(remove.variables)} />}
      {list.isError && <p role="alert">Could not load your devices.</p>}
      {/* Said once the list and this device's state are both read, so it never changes under the eye. Off, it points to the switch
          above; on, this device is not listed yet; blocked, unsupported or not offered, the card above says why. */}
      {list.isSuccess && state.isSuccess && devices.length === 0 && (
        <p className="hint">{state.data === 'off' || state.data === 'stopped' ? 'No device yet: turn on Notifications on this device above to add this one.' : state.data === 'on' ? 'This device is not listed yet: turn the switch above off and on again to add it.' : 'No device receives notifications for you yet.'}</p>
      )}
      {devices.length > 0 && (
        <ul className="set-list">
          {devices.map((device) => (
            <li key={device.id} className="set-line">
              <span>
                <strong>{device.label}</strong>
                <br />
                <span className="hint">
                  Added {showWhen(device.created_at)}
                  {device.last_used_at ? (
                    <>
                      , last used {showWhen(device.last_used_at)}
                    </>
                  ) : null}
                </span>
              </span>
              <BusyButton type="button" className="btn-ghost btn-sm" busy={remove.isPending && remove.variables?.id === device.id} disabled={remove.isPending} onClick={() => remove.mutate(device)}>
                Remove
              </BusyButton>
            </li>
          ))}
        </ul>
      )}
      {remove.isPending && <p className="hint" role="status">Working. This can take up to a minute.</p>}
    </div>
  );
}

/** Light, Dark or Same as my phone, kept on this device (issue #452): the same choice as the theme button in the header. */
export function Appearance() {
  const [choice, setChoice] = useThemeChoice();
  return (
    <div role="radiogroup" aria-labelledby="appearance-title" aria-describedby="appearance-words">
      <p id="appearance-words">How BMS looks on this device.</p>
      {THEME_CHOICES.map((value) => (
        <SettingRow key={value} title={THEME_LABELS[value]} type="radio" group="appearance" value={value} checked={choice === value} onChange={() => setChoice(value)} />
      ))}
    </div>
  );
}

export function NotificationsPage({ push = defaultPush }: { push?: ReturnType<typeof createPush> }) {
  return (
    <main className="rt ln settings-page">
      <PageTitle title="Notifications" />
      <section className="rt-card stack" aria-labelledby="notify-title" data-tour="notifications-toggle">
        <h2 id="notify-title" className="visually-hidden">Notifications on this device</h2>
        <PushToggle push={push} />
        <Hint>
          You hear when a sale is deleted, a debt is written off without a second person, an approval limit is raised, stock is sent to your
          branch, or an approval is waiting for you. A notification says what happened and where to look. It never shows a name, a phone
          number or an amount.
        </Hint>
      </section>
      <section className="rt-card stack" aria-labelledby="devices-title" data-tour="notifications-devices">
        <h2 id="devices-title">Your devices</h2>
        <Devices push={push} />
      </section>
      <section className="rt-card stack" aria-labelledby="install-title" data-tour="install-app">
        <h2 id="install-title">Install the app</h2>
        <InstallPanel />
      </section>
      <section className="rt-card stack" aria-labelledby="appearance-title" data-tour="appearance">
        <h2 id="appearance-title">Appearance</h2>
        <Appearance />
      </section>
    </main>
  );
}

export const Route = createLazyRoute('/staff/notifications')({ component: NotificationsPage });
