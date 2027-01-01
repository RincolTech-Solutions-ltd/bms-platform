import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retail, type CapabilitiesRead } from '../../../api/retail';
import { SkeletonList } from '../../../components/states';
import {
  CAPABILITIES, PROFILE_NAMES, changeOf, chooseProfile, draftOf, isChange, requestOf, sentencesOf, toggle,
  type CapabilityKey, type Change, type Draft, type Profile,
} from './capabilities-state';
import { CreditRecognitionSetting, recognitionOf } from './credit-recognition';
import { EveningSettingsCard } from './evening-settings';
import { ProfitBandsSettings } from './profit-bands';
import { PurchasingSettings } from './purchasing-settings';
import { SavingsSettings } from './savings-settings';
import { SlowMoverSetting } from './slow-movers';
import { Gate, Problem, changeFailureText, reloadIfStale, useToast } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { SettingBox, SettingRow } from '../../../app/ui/SettingRow';
import { useHashSection } from '../../../app/ui/useHashSection';
import { AboutApp } from '../../../app/about';
import { LOW_STOCK } from './permissions';
import { useCapabilityChange, wholeUpTo } from './stock-minimum';

// Retail settings (ADR-033, trade slice 2, issue #192; issue #424, ADR-092): the administrator says what kind of business this
// is, named by what the owner has, and switches each feature on or off. The kind is a preset of the switches, not a mode: after
// choosing it every switch can still be changed. A change is read back to the administrator before it is saved, and the server
// audits the old and new values. /me is read again afterwards, so the menus follow at once. Switching a feature off keeps what
// was recorded with it.

const PROFILES: { value: Profile; hint: string }[] = [
  { value: 'shops', hint: 'One or more shops that sell over the counter.' },
  { value: 'stores_and_shops', hint: 'Stores that receive stock and send it to your shops. Any number of each.' },
  {
    value: 'wholesale',
    hint: 'You sell in bulk to other shops: price lists, invoices, credit and purchase orders.',
  },
  { value: 'wholesale_and_shops', hint: 'You sell in bulk to other shops, and over the counter in your own shops.' },
];

export function ProfileChoice({ draft, disabled, onChoose }: { draft: Draft; disabled?: boolean; onChoose: (profile: Profile) => void }) {
  return (
    <fieldset data-tour="retail-profile">
      <legend>What kind of business is this?</legend>
      {PROFILES.map((p) => (
        <SettingRow key={p.value} type="radio" group="retail-profile" value={p.value} title={PROFILE_NAMES[p.value]} hint={p.hint} checked={draft.profile === p.value} disabled={disabled} onChange={() => onChoose(p.value)} />
      ))}
      <p data-tour="retail-profile-branches">
        Each branch is set as a store or a shop under <Link to="/staff/setup/branches">Branches</Link>. A store keeps stock and does not sell.
      </p>
      <Hint>Choosing one switches its features below on or off. You can still change each one.</Hint>
    </fieldset>
  );
}

export function FlagList({ draft, saved, disabled, onToggle }: { draft: Draft; saved: Draft; disabled?: boolean; onToggle: (key: CapabilityKey, on: boolean) => void }) {
  return (
    <section className="rt-card" aria-labelledby="retail-features">
      <h2 id="retail-features">Features</h2>
      <ul className="set-list" aria-label="Features" data-tour="retail-capabilities">
        {CAPABILITIES.map((c) => (
          <li key={c.key} id={`cap-${c.key}`} data-tour={`retail-cap-${c.key}`}>
            <SettingRow title={c.label} hint={c.hint} checked={draft.flags[c.key]} disabled={disabled} onChange={(e) => onToggle(c.key, e.target.checked)} />
            {!c.ready && <Hint full>The pages for this feature are not released yet. Switching it on changes nothing you can see today.</Hint>}
            {draft.flags[c.key] !== saved.flags[c.key] && <p className="badge badge-warning">{draft.flags[c.key] ? 'Will be switched on' : 'Will be switched off'}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What saving will change, in words, with the two buttons that confirm or go back. */
export function ChangeReview({ change, busy, onConfirm, onBack }: { change: Change; busy?: boolean; onConfirm: () => void; onBack: () => void }) {
  return (
    <section className="rt-card" aria-label="Check your changes">
      <h2>Check your changes</h2>
      <ul>
        {sentencesOf(change).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Hint full>The change takes effect on the next page everyone opens. It is recorded with your name.</Hint>
      <p className="cluster">
        <BusyButton type="button" className="rt-primary" busy={busy === true} onClick={onConfirm}>Confirm</BusyButton>
        <button type="button" /* busy-exempt: back waits for the save */ className="btn-ghost" disabled={busy} onClick={onBack}>Back</button>

      </p>
    </section>
  );
}

function Editor({ read, onSaved }: { read: CapabilitiesRead; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const saved = draftOf(read.capabilities);
  const [draft, setDraft] = useState<Draft>(saved);
  const [reviewing, setReviewing] = useState(false);
  const change = changeOf(saved, draft);

  const save = useMutation({
    meta: { what: 'The change to the settings' },
    mutationFn: () => retail.changeCapabilities(requestOf(change), read.version),
    onSuccess: (next) => {
      queryClient.setQueryData(['retail', 'capabilities'], next);
      // The menus and tours read /me, so it is read again.
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'branch-roles'] });
      // Review of #1066: the Savings card saves against the same settings version, so it reads it again.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'savings-settings'] });
      setDraft(draftOf(next.capabilities));
      setReviewing(false);
      onSaved();
    },
    onError: (error) => { setReviewing(false); reloadIfStale(error, queryClient); },
  });

  return (
    <div className="stack">
      <Problem error={save.error && new Error(changeFailureText(save.error))} />
      {reviewing ? (
        <ChangeReview change={change} busy={save.isPending} onConfirm={() => save.mutate()} onBack={() => setReviewing(false)} />
      ) : (
        <>
          <ProfileChoice draft={draft} onChoose={(p) => setDraft(chooseProfile(draft, p))} />
          <FlagList draft={draft} saved={saved} onToggle={(k, on) => setDraft(toggle(draft, k, on))} />
          <p className="cluster">
            <button type="button" className="rt-primary" disabled={!isChange(change)} onClick={() => setReviewing(true)} data-tour="retail-settings-save">
              Review changes
            </button>
            {isChange(change) && <button type="button" className="btn-ghost" onClick={() => setDraft(saved)}>Undo</button>}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * While customer returns are on and returns ask for no approval, one administrator can refund cash up to the whole of a sale with no
 * second person. That is the default on purpose (the system invents no amount), so it is said here, as one neutral Hint line (issue
 * #575: no status colour on a normal screen); the full explanation is behind the Hint's info button. The approval rules (issue #343,
 * ADR-091) set the limit, so the note links to the returns row there. The capabilities answer carries the amount only while returns
 * ask (0 means every return), so an absent amount is what this note is about.
 */
export function ReturnsThresholdWarning({ capabilities }: { capabilities: CapabilitiesRead['capabilities'] }) {
  if (capabilities.returns !== true || capabilities.returns_approval_threshold_minor != null) return null;
  return (
    <div role="note" data-testid="returns-no-threshold">
      <Hint>
        Returns need no second administrator yet. With no approval limit, any administrator can refund up to the whole of a sale, and void
        a return, alone. The limit counts the returns of one sale together, not a person&apos;s returns across sales, so many small returns
        on different sales still need no second administrator.
      </Hint>
      <Link to="/staff/setup/approvals" hash="rule-retail_sale_return" className="link-row" data-testid="returns-limit-link">
        Set a returns limit in Approval rules
      </Link>
    </div>
  );
}

// JUSTIFICATION-A3: the owner switch issue #807 asks for; no existing setting form holds a single on and off choice like it.
/**
 * Issue #807 (ADR-119): the owner's switch for My stock showing everyone how many of each item every shop holds. On unless switched
 * off; off keeps the list of this shop alone. Saved with the settings version like every other retail setting.
 */
export function OtherShopsSetting({ read, onSaved }: { read: CapabilitiesRead; onSaved?: () => void }) {
  const queryClient = useQueryClient();
  const saved = read.capabilities.other_shops_stock !== false;
  const [on, setOn] = useState(saved);
  // toast-exempt: said elsewhere: the Settings screen shows the success toast through onSaved
  const save = useMutation({
    meta: { what: 'The change to the settings' },
    mutationFn: () => retail.changeCapabilities({ other_shops_stock: on }, read.version),
    onSuccess: (next) => {
      queryClient.setQueryData(['retail', 'capabilities'], next);
      void queryClient.invalidateQueries({ queryKey: ['retail', 'stock'] });
      // Review of #1066: the Savings card saves against the same settings version, so it reads it again.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'savings-settings'] });
      onSaved?.();
    },
    onError: (error) => reloadIfStale(error, queryClient),
  });
  return (
    <fieldset className="stack">
      <legend>Stock in other shops</legend>
      <SettingRow title="Show other shops' stock to everyone" hint="On My stock. Only how many, never the buying price." checked={on} onChange={(e) => setOn(e.target.checked)} />
      <Problem error={save.error && new Error(changeFailureText(save.error))} />
      <p className="cluster">
        <BusyButton type="button" className="rt-primary" busy={save.isPending} disabled={on === saved} onClick={() => save.mutate()}>
          Save
        </BusyButton>
      </p>
    </fieldset>
  );
}

// JUSTIFICATION-A3: the business setting issue #1125 asks for; no existing settings card holds this one number.
/**
 * Issue #1125 (FR-RET-120, ADR-165): the number of pieces at or below which an item with no level of its own counts as low, on My
 * stock, Home, the dashboard and the sale screen. 10 unless the owner chose; at 0 an item with no level of its own is low only
 * when out of stock. Saved with the settings version like every other retail setting. Issue #1289 (FR-RET-139, ADR-203): beside it
 * the selling window, the days within which an item must have sold to count as low; 30 unless the owner chose, 0 counts every item.
 * Issue #1866: each number is saved when it is changed (on leaving the box, or Enter), with no Save button; search finds the card
 * (LOW_STOCK) and My stock changes the same number in one line (LowStockLine).
 */
export function LowStockLevelSetting({ read, onSaved }: { read: CapabilitiesRead; onSaved?: () => void }) {
  const level = read.capabilities.low_stock_level ?? 10;
  const days = read.capabilities.low_stock_selling_days ?? 30;
  return (
    <fieldset className="stack" id={LOW_STOCK.hash} data-tour="retail-low-stock-level">
      <legend>Low stock</legend>
      {/* Each box is keyed by its own saved number, so saving one keeps what is typed in the other. */}
      <SavedOnChange key={`level-${level}`} id="low-stock-level" title="Count an item as low at" hint="Count an item as low when this many or fewer are left. An item's own level comes first." field="low_stock_level" saved={level} max={100_000} problemText="Use a whole number from 0 to 100000." onSaved={onSaved} />
      <SavedOnChange key={`days-${days}`} id="low-stock-selling-days" title="Only if it sold in the last (days)" hint="The rest are under Not selling on My stock. 0 counts every item." field="low_stock_selling_days" saved={days} max={365} problemText="Use a whole number of days from 0 to 365." onSaved={onSaved} />
    </fieldset>
  );
}

function SavedOnChange({ id, title, hint, field, saved, max, problemText, onSaved }: { id: string; title: string; hint: string; field: 'low_stock_level' | 'low_stock_selling_days'; saved: number; max: number; problemText: string; onSaved?: () => void }) {
  const [typed, setTyped] = useState(String(saved));
  const value = wholeUpTo(typed, max);
  const save = useCapabilityChange({ onSaved });
  const commit = () => {
    if (value !== null && value !== saved) save.mutate({ [field]: value });
  };
  return (
    <>
      <SettingBox
        id={id} title={title} hint={hint} problem={value === null ? problemText : null} inputMode="numeric" pattern="[0-9]*" enterKeyHint="done" value={typed}
        onChange={(e) => setTyped(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
      <Problem error={save.error && new Error(changeFailureText(save.error))} />
    </>
  );
}

export function RetailSettings() {
  const read = useQuery({ queryKey: ['retail', 'capabilities'], queryFn: () => retail.capabilities() });
  const { show, toast } = useToast();
  // A page that is switched off links to its own switch here (issue #1412): #cap-returns.
  useHashSection(read.data !== undefined);
  return (
    <Gate screen="settings" title="Retail settings" settings>
      {toast}
      <p>Say what kind of business this is, and which features to use. Every feature starts off.</p>
      {read.isPending && <SkeletonList label="Loading settings" />}
      <Problem error={read.error} />
      {read.data && <ReturnsThresholdWarning capabilities={read.data.capabilities} />}
      {/* Review of #1066: each card is keyed by its own saved values, not the shared settings version, so a save in one card keeps
          what is typed in the others, and a fresh read after someone else's change to a card starts that card from what is saved. */}
      {read.data && <Editor key={JSON.stringify(draftOf(read.data.capabilities))} read={read.data} onSaved={() => show('Kind of business and features saved', 'success')} />}
      {read.data && (
        <CreditRecognitionSetting
          key={`credit-${recognitionOf(read.data.capabilities)}-${read.data.capabilities.credit_recognition_effective_from ?? ''}`}
          read={read.data}
          onSaved={() => show('Credit sales setting saved', 'success')}
        />
      )}
      {read.data && (
        <SlowMoverSetting
          key={`slow-${read.data.capabilities.slow_mover_months ?? ''}-${read.data.capabilities.slow_mover_min_sold ?? ''}`}
          read={read.data}
          onSaved={() => show('Slow movers setting saved', 'success')}
        />
      )}
      {read.data && <LowStockLevelSetting read={read.data} onSaved={() => show('Low stock level saved', 'success')} />}
      {read.data && <OtherShopsSetting key={`shops-${read.data.capabilities.other_shops_stock !== false}`} read={read.data} onSaved={() => show('Stock in other shops setting saved', 'success')} />}
      <ProfitBandsSettings />
      <SavingsSettings />
      <EveningSettingsCard />
      <PurchasingSettings />
      <AboutApp />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/settings')({ component: RetailSettings });
