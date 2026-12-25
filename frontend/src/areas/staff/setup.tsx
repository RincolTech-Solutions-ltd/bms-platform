import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { type ChangeEvent, useState } from 'react';
import { api, fetchSettings, problemOf, type Me, type TenantSettings } from '../../api/client';
import { BRANDING_QUERY, appTitle, brandOf, useShellBrand } from '../../app/branding';
import { checkColour, colourMessage, suggestColour } from '../../app/contrast';
import { PageFrame, PageTitle } from '../../app/ui/PageFrame';
import { BusyButton } from '../../app/ui/BusyButton';
import { ChangedByOther, ChangedMeanwhile, inWords, useEditForm } from '../../app/ui/edit-form';
import { AboutApp } from '../../app/about';
import { Tile, TileGrid } from '../../app/ui/Tile';
import { icons } from '../../components/icons';
import { DataExportCard } from './data-export';
import { NewIconNote, rememberIconVersion } from '../../install/NewIcon';
import { useStaff } from './context';
import { PlanCard } from './plan';
import { ShortLinkCard } from './short-link';
import { Hint } from '../../app/ui/Hint';
import { SettingRow } from '../../app/ui/SettingRow';
import { useHashSection } from '../../app/ui/useHashSection';
import { sayDone } from './retail/toast';
import { DateField } from '../../app/ui/DateField';
import { ShopLocationsCard } from './retail/entry-location';

// Business set-up (FR-TEN-08): name, logo, theme colour and receipt footer, with a checklist a new
// tenant admin lands on until it is dismissed. The logo is checked and re-encoded by the API; the
// colour rule is the same one the API enforces (app/contrast.ts), so the preview and the save agree.

const ACCEPT = 'image/png,image/jpeg,image/webp';
const HINT = { display: 'block', fontSize: '0.875em', opacity: 0.8 } as const;

/** What the reports cover, in the words of the modules the business has on (issue #468); null modules means an older /me without the list. */
export function reportsWording(modules: string[] | null | undefined): string {
  const retail = !modules || modules.includes('retail');
  const lending = !modules || modules.includes('lending');
  if (retail && lending) return 'sales, stock, profit, portfolio at risk and others';
  if (lending) return 'portfolio at risk and others';
  if (retail) return 'sales, stock, profit and others';
  return 'and others';
}

/** The business notices are all retail ones today, so a business without retail is not shown their page (issue #468). */
export function hasRetail(modules: string[] | null | undefined): boolean {
  return !modules || modules.includes('retail');
}

/** The dominant colour of a chosen image, from a small copy of it; null when it cannot be read. */
async function suggestFrom(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, 64, 64);
    bitmap.close();
    return suggestColour(context.getImageData(0, 0, 64, 64).data);
  } catch {
    return null;
  }
}

/**
 * Which of the business's own checklist items are done, from what is saved (issue #514): the name when the business has one
 * (the one given at onboarding counts), the logo when there is one, the theme colour once one was chosen (none means the
 * platform look), the receipt footer when it is not blank.
 */
export function brandDone(settings: TenantSettings): { name: boolean; logo: boolean; colour: boolean; footer: boolean } {
  return {
    name: Boolean(settings.display_name_set) || (settings.display_name ?? '').trim() !== '',
    logo: Boolean(settings.logo_document_id),
    colour: (settings.theme_primary ?? '') !== '',
    footer: (settings.receipt_footer ?? '').trim() !== '',
  };
}

/** Your data (issue #1241, ADR-188): the full copy of the business, its own section, for whoever may make it. */
function YourData({ me }: { me: Me }) {
  if (!(me.permissions ?? []).includes('core.data_export.run')) return null;
  return (
    <section id="your-data" aria-labelledby="your-data-title">
      <h2 id="your-data-title">Your data</h2>
      <DataExportCard modules={me.modules} zone={me.tenant_timezone} />
    </section>
  );
}

interface BusinessFields { name: string; footer: string; colour: string }
/** What the form of the business shows of the settings. */
const fieldsOf = (s: TenantSettings | undefined): BusinessFields => ({ name: s?.display_name ?? '', footer: s?.receipt_footer ?? '', colour: s?.theme_primary ?? '' });

export function Setup() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const brand = useShellBrand();
  const permissions = me.permissions ?? [];
  // Download all my data opens here for whoever holds core.data_export.run (issue #1241), who may not read the settings.
  const readsSettings = permissions.includes('core.settings.read') || permissions.includes('core.settings.manage');
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: readsSettings });
  const branches = useQuery({
    queryKey: ['setup-branches'],
    enabled: permissions.includes('core.branches.read'),
    queryFn: async () => (await api.GET('/api/v1/branches')).data?.items?.length ?? 0,
  });
  const users = useQuery({
    queryKey: ['setup-users'],
    enabled: permissions.includes('core.users.read'),
    queryFn: async () => (await api.GET('/api/v1/users', { params: { query: { limit: 2 } } })).data?.items?.length ?? 0,
  });

  // The settings as they were at the first edit (issue #1436): what is sent is told against those, with their version, so what another
  // administrator saved meanwhile is never put back. Until that edit the form shows the saved settings and follows them.
  const edit = useEditForm<TenantSettings>();
  const [typed, setTyped] = useState<Partial<BusinessFields>>({});
  const [suggested, setSuggested] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [goLive, setGoLiveTyped] = useState<string | null>(null);
  // A saved logo or colour changes the installed app's icon (ADR-066), so the admin is told how it reaches a phone (issue #453).
  const [iconSaved, setIconSaved] = useState(false);

  // A logo upload, a removal or a switch changes the settings version but not these fields, so it neither wipes what has been typed
  // nor stops its save.
  const loaded = settings.data;
  const { name, footer, colour } = { ...fieldsOf(edit.from ?? loaded), ...typed };
  const change = (next: Partial<BusinessFields>) => {
    if (!edit.from && loaded) edit.open(loaded);
    setTyped((was) => ({ ...was, ...next }));
  };
  const setName = (next: string) => change({ name: next });
  const setFooter = (next: string) => change({ footer: next });
  const setColour = (next: string) => change({ colour: next });
  // A link to a section (the Reports page's switch them on goes to #reports, issue #783) lands on it once the settings load.
  useHashSection(loaded !== undefined || !readsSettings);

  if (!readsSettings) {
    return (
      <main className="settings-page">
        <PageTitle title="Business set-up" />
        <YourData me={me} />
      </main>
    );
  }
  if (settings.isError || !loaded) {
    return (
      <PageFrame title="Business set-up" className="settings-page">
        {settings.isError ? <p>Could not load the settings.</p> : <p>Loading</p>}
      </PageFrame>
    );
  }
  const current: TenantSettings = loaded;
  const check = checkColour(colour);
  const colourProblem = colour === '' ? null : colourMessage(check);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['settings'] });
    await queryClient.invalidateQueries({ queryKey: ['branding'] });
  }

  /** After a logo or colour save: this device stores the new icon version, so its own new icon card stays away (issue #453). */
  async function refreshIcon() {
    await queryClient.invalidateQueries({ queryKey: ['settings'] });
    try {
      const branding = await queryClient.fetchQuery({ ...BRANDING_QUERY, staleTime: 0 });
      rememberIconVersion(brandOf(branding, null).iconVersion ?? '');
    } catch {
      // The save itself worked; at worst this device shows the card once.
    }
  }

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setMessage(null);
    try {
      const done = await action();
      if (done) sayDone(done);
    } catch (error) {
      if (error instanceof ChangedByOther) {
        // The notice over the form says it. With the newest settings read, the form starts again from them.
        if (error.now) setTyped({});
        await queryClient.invalidateQueries({ queryKey: ['settings'] });
        return;
      }
      setMessage(error instanceof Error ? error.message : (problemOf(error).detail ?? 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  function save() {
    void run(async () => {
      const was = fieldsOf(edit.from ?? current);
      const body: Record<string, string> = {};
      if (name.trim() !== was.name) body.display_name = name.trim();
      if (footer !== was.footer) body.receipt_footer = footer;
      if (colour.toUpperCase() !== was.colour) body.theme_primary = colour;
      if (Object.keys(body).length === 0) {
        if (!edit.nothingToSave()) setMessage('Nothing to save.');
        return null;
      }
      await edit.save({
        send: async (version) => {
          const { error } = await api.PATCH('/api/v1/settings', { params: { header: { 'If-Match': `"${version}"` } }, body });
          if (!error) return;
          const problem = problemOf(error);
          throw Object.assign(new Error(problem.errors?.[0]?.message ?? problem.detail ?? 'Could not save.'), { code: problem.code });
        },
        read: fetchSettings,
        fields: fieldsOf,
        already: (s) => Object.entries(body).every(([key, value]) => ((s as Record<string, unknown>)[key] ?? '') === (key === 'theme_primary' ? value.toUpperCase() : value)),
      }, inWords(
        body.display_name !== undefined && (body.display_name ? `business name ${body.display_name}` : 'no business name'),
        body.receipt_footer !== undefined && (body.receipt_footer.trim() ? `receipt footer ${body.receipt_footer.trim()}` : 'no receipt footer'),
        body.theme_primary !== undefined && (body.theme_primary ? `theme colour ${body.theme_primary}` : 'the platform colour'),
      ));
      if (body.theme_primary === undefined) {
        await refresh();
      } else {
        await refreshIcon();
        setIconSaved(true);
      }
      edit.close();
      setTyped({});
      return colour === '' ? 'Saved, platform colour used' : 'Settings saved';
    });
  }

  function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void run(async () => {
      const { error } = await api.PUT('/api/v1/settings/logo', {
        body: { file } as unknown as { file: string },
        bodySerializer: (body) => {
          const form = new FormData();
          form.append('file', (body as unknown as { file: File }).file);
          return form;
        },
      });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not upload the logo.');
      await refreshIcon();
      setIconSaved(true);
      const found = await suggestFrom(file);
      if (found) {
        setColour(found);
        setSuggested(true);
        setMessage('A theme colour was suggested from the logo: check the preview, then save.');
      }
      return 'Logo saved';
    });
  }

  function removeLogo() {
    void run(async () => {
      const { error } = await api.DELETE('/api/v1/settings/logo');
      if (error) throw new Error(problemOf(error).detail ?? 'Could not remove the logo.');
      await refreshIcon();
      setIconSaved(false);
      return 'Logo removed';
    });
  }

  function setReports(on: boolean) {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { reports_enabled: on },
      });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not change the reports setting.');
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      return on ? 'Reports turned on' : 'Reports turned off';
    });
  }

  // Issue #768, ADR-115: off by default; when on, salespeople see and may change the daily savings amount. Only the Owner sees the
  // switch (the server answers owner_only for anyone else).
  function setSalespeopleSavings(on: boolean) {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { salespeople_see_savings_amount: on },
      });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not change the savings setting.');
      await refresh();
      return on ? 'Salespeople can now see and change the savings amount' : 'Salespeople no longer see the savings amount';
    });
  }

  // ADR-148 as amended, issue #1042: off by default for every business; off, staff are not asked to type why they change a price, a sale or a record, and the
  // app keeps a fixed reason. Only the Owner sees the switch (the server answers owner_only for anyone else). /me carries it, so
  // it is read again for the screens to follow at once.
  function setChangeReasons(on: boolean) {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { require_change_reasons: on },
      });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not change the reasons setting.');
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      return on ? 'Staff are asked for a reason when something changes' : 'Staff are no longer asked for a reason';
    });
  }

  // ADR-071: the day the app became the register; only the Owner moves it (the server answers owner_only for anyone else).
  function setGoLive(date: string) {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { go_live_date: date },
      });
      if (error) {
        const problem = problemOf(error);
        throw new Error(problem.errors?.[0]?.message ?? problem.detail ?? 'Could not save the go-live date.');
      }
      await refresh();
      return 'Go live date saved';
    });
  }

  // ADR-090 (owner decision D46): the month the financial year ends in; a closed business's money records are kept from its end.
  // Only the Owner changes it (the server answers owner_only for anyone else).
  function setYearEnd(month: number) {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { financial_year_end_month: month },
      });
      if (error) {
        const problem = problemOf(error);
        throw new Error(problem.errors?.[0]?.message ?? problem.detail ?? 'Could not save the end of the financial year.');
      }
      await refresh();
      return `Year end set to ${MONTHS[month - 1]}`;
    });
  }

  function dismiss() {
    void run(async () => {
      const { error } = await api.PATCH('/api/v1/settings', {
        params: { header: { 'If-Match': `"${current.version}"` } },
        body: { setup_dismissed: true },
      });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not dismiss the checklist.');
      await refresh();
      return null;
    });
  }

  const done = brandDone(current);
  const items: { label: string; done: boolean | null }[] = [
    { label: 'Business name', done: done.name },
    { label: 'Logo', done: done.logo },
    { label: 'Theme colour', done: done.colour },
    { label: 'Receipt footer', done: done.footer },
    { label: 'First branch (besides the head office)', done: branches.data === undefined ? null : branches.data > 1 },
    { label: 'First staff user (besides you)', done: users.data === undefined ? null : users.data > 1 },
  ];

  return (
    <main className="settings-page">
      <PageTitle title="Business set-up" />
      {!current.setup_dismissed && (
        <section aria-labelledby="checklist" data-tour="setup-checklist">
          <h2 id="checklist">Checklist</h2>
          <ul className="set-list">
            {items
              .filter((item) => item.done !== null)
              .map((item) => (
                <li key={item.label} className="set-line">
                  {item.label}: <strong>{item.done ? 'Done' : 'To do'}</strong>
                </li>
              ))}
          </ul>
          <BusyButton busy={busy} onClick={dismiss}>
            Dismiss the checklist
          </BusyButton>
        </section>
      )}

      <h2>Business</h2>
      <ChangedMeanwhile name="the business settings" refused={edit.refused} />
      <div style={{ display: 'grid', gap: 12, maxWidth: 480 }}>
        <div data-tour="setup-name">
          <label>
            Business name
            <input value={name} maxLength={100} aria-describedby="name-hint" onChange={(e) => setName(e.target.value)} style={{ display: 'block', width: '100%' }} />
          </label>
          <span id="name-hint" style={HINT}>The name your staff and customers see on the app, receipts and text messages.</span>
        </div>
        <div>
          <label>
            Receipt footer
            <textarea
              value={footer}
              maxLength={500}
              placeholder="Thank you for shopping with us. Returns within 7 days with this receipt."
              aria-describedby="footer-hint"
              onChange={(e) => setFooter(e.target.value)}
              style={{ display: 'block', width: '100%' }}
              />
          </label>
          <span id="footer-hint" style={HINT}>
            A short line printed at the bottom of every receipt, for example a thank-you, your phone or Instagram, or how returns work.
          </span>
        </div>
        {footer.trim() !== '' && (
          <div data-testid="footer-preview" role="group" aria-label="Bottom of a receipt" style={{ fontFamily: 'monospace', border: '1px dashed', padding: 8, maxWidth: 320, textAlign: 'center', whiteSpace: 'pre-wrap' }}>
            <div>TOTAL ...</div>
            <div>--------------------</div>
            {footer.trim()}
          </div>
        )}

        <fieldset data-tour="setup-logo">
          <legend>Logo</legend>
          {current.logo_document_id && brand.logoSrc ? (
            <p>
              <img src={brand.logoSrc} alt={`Current logo of ${name || 'the business'}`} style={{ maxHeight: 96 }} />
            </p>
          ) : (
            <p>No logo yet.</p>
          )}
          <label>
            {current.logo_document_id ? 'Replace the logo' : 'Upload a logo'} (PNG, JPEG or WebP, up to 1 MB, at least 128 px)
            <input type="file" accept={ACCEPT} disabled={busy} onChange={upload} style={{ display: 'block' }} />
          </label>
          {current.logo_document_id && (
            <BusyButton busy={busy} onClick={removeLogo}>
              Remove the logo
            </BusyButton>
          )}
          {iconSaved && current.logo_document_id && <NewIconNote name={appTitle(brand)} />}
        </fieldset>

        <fieldset data-tour="setup-colour">
          <legend>Theme colour</legend>
          <p id="colour-hint" style={HINT}>
            The colour of the app's top bar and buttons. The app picks white or dark text for it; colours where neither is readable are refused.
          </p>
          <label>
            Colour
            <input type="color" value={check.ok || check.reason === 'contrast' ? colour : '#0d5c75'} onChange={(e) => { setColour(e.target.value.toUpperCase()); setSuggested(false); }} aria-label="Pick a colour" aria-describedby="colour-hint" />
          </label>{' '}
          <label>
            Hex
            <input
              value={colour}
              placeholder="#0D5C75"
              maxLength={7}
              aria-invalid={colourProblem !== null}
              aria-describedby={colourProblem ? 'colour-hint colour-problem' : 'colour-hint'}
              onChange={(e) => { setColour(e.target.value); setSuggested(false); }}
            />
          </label>{' '}
          {current.theme_primary && (
            <button type="button" /* busy-exempt: only changes the form */ disabled={busy} onClick={() => { setColour(''); setSuggested(false); }}>
              Use the platform colour
            </button>
          )}
          {suggested && <p role="status">Suggested from your logo.</p>}
          {colourProblem && <p id="colour-problem" role="alert">{colourProblem}</p>}
          {check.ok && (
            <p>
              <span style={{ background: colour, color: check.text, padding: '6px 16px', borderRadius: 'var(--radius-control)' }}>Preview of text on your colour</span>{' '}
              (contrast {check.ratio.toFixed(1)} to 1)
            </p>
          )}
        </fieldset>

        <ShortLinkCard />

        <fieldset id="reports">
          <legend>Reports</legend>
          <SettingRow title="Let staff run reports" checked={current.reports_enabled === true} disabled={busy} aria-describedby="reports-hint" onChange={(e) => setReports(e.target.checked)} />
          <div id="reports-hint"><Hint>Made in the background and kept for 30 days: {reportsWording(me.modules)}.</Hint></div>
        </fieldset>

        {hasRetail(me.modules) && me.is_owner === true && (
          <fieldset>
            <legend>Daily savings</legend>
            <SettingRow title="Salespeople can see and change the savings amount" checked={current.salespeople_see_savings_amount === true} disabled={busy}
              aria-describedby="salespeople-savings-hint" onChange={(e) => setSalespeopleSavings(e.target.checked)} />
            <div id="salespeople-savings-hint">
              <Hint full>A salesperson who sees the savings amount can work out the day&apos;s profit from it.</Hint>
              <Hint>
                Anyone who sells at a shop can then open its Savings, change the amount, save it and see the savings of every month with their
                amounts, including days saved before you turned this on. Only you, the owner, can change this.
              </Hint>
            </div>
          </fieldset>
        )}

        {hasRetail(me.modules) && me.is_owner === true && (
          <fieldset id="change-reasons">
            <legend>Reasons for changes</legend>
            <SettingRow title="Ask for a reason when something changes" checked={current.require_change_reasons === true} disabled={busy}
              aria-describedby="change-reasons-hint" onChange={(e) => setChangeReasons(e.target.checked)} />
            <div id="change-reasons-hint">
              <Hint>
                Who did it and when is always kept. On, staff type why when they sell at another price, change a price, edit or delete a
                sale, void a record or choose an earlier date. Off, they are not asked: they can add a note if they like, and the app writes
                a short reason such as &quot;Sold at another price&quot; itself. The old and new figures are always kept too. Only you, the
                owner, can change this.
              </Hint>
            </div>
          </fieldset>
        )}

        {hasRetail(me.modules) && permissions.includes('core.settings.manage') && <ShopLocationsCard />}

        {permissions.includes('core.settings.manage') && <PlanCard mfaEnabled={me.mfa_enabled === true} />}

        {(me.modules ?? ['lending']).includes('lending') && (
          <fieldset>
            <legend>Go-live date</legend>
            <DateField id="go-live-date" label="The day the app became your register (only the Owner of the business changes it)" disabled={busy} value={goLive ?? current.go_live_date ?? ''} onChange={setGoLiveTyped}
              onBlur={(e) => { if (e.target.value && e.target.value !== current.go_live_date) setGoLive(e.target.value); }} />
            <Hint full>
              Loans given out before this day can be brought in from your paper register with their real dates. Until it is set, the day an
              administrator first signed in counts.
            </Hint>
          </fieldset>
        )}

        {permissions.includes('core.settings.manage') && (
          <fieldset>
            <legend>Financial year</legend>
            <label htmlFor="year-end">The month your financial year ends in</label>
            <select
              id="year-end"
              disabled={busy || me.is_owner !== true}
              value={String(current.financial_year_end_month ?? 6)}
              onChange={(e) => setYearEnd(Number(e.target.value))}
            >
              {MONTHS.map((name, i) => (
                <option key={name} value={String(i + 1)}>
                  {name}
                </option>
              ))}
            </select>
            <Hint full>
              June unless you change it, the end of the Uganda tax year. If the business is ever closed, its money records are kept for five
              years after the end of that financial year. Only the owner of the business changes it.
            </Hint>
          </fieldset>
        )}

        <BusyButton busy={busy} disabled={colour !== '' && !check.ok} onClick={save} data-tour="setup-save">
          Save
        </BusyButton>
        {message && <p role="status">{message}</p>}
      </div>

      {/* Your data (issue #1241, ADR-188): the full copy of the business is its own section, not an item among the settings, and
          the More menu's Download all my data, the Reports page and a push all link here (#your-data). */}
      <YourData me={me} />

      <h2>More set-up</h2>
      <TileGrid label="More set-up">
        {permissions.includes('core.branches.read') && (
          <Tile to="/staff/setup/branches" icon={icons.building} label="Branches" hint="Add a shop or a store, close or reopen one, or say a branch keeps no goods" />
        )}
        {permissions.includes('core.users.read') && (
          <Tile to="/staff/users" icon={icons.people} label="Staff" hint="Invite your staff, give each a role, see who has not joined" />
        )}
        {permissions.includes('core.billing.read') && (
          <Tile to="/staff/setup/billing" icon={icons.creditSales} label="Plan and billing" hint="Your plan, what is paid and until when, and every receipt" />
        )}
        <Tile to="/staff/setup/approvals" icon={icons.approve} label="Approval rules" hint="Which actions need an administrator first, and from what amount" />
        <Tile to="/staff/setup/two-step" icon={icons.shield} label="Two-step sign-in" hint="Ask your staff for a code from their phone as well" />
        <Tile to="/staff/two-step" icon={icons.lock} label="Your two-step sign-in" hint="Turn on a code from your phone for your own sign-in" />
        {hasRetail(me.modules) && (
          <Tile to="/staff/setup/notifications" icon={icons.bell} label="Notifications for the business" hint="Notices for new orders, low stock, credit to collect, and the daily summary" />
        )}
        {permissions.includes('core.referrals.read') && (
          <Tile to="/staff/setup/referrals" icon={icons.arrow} label="Referrals" hint="Your link for other businesses and who signed up with it" />
        )}
        <Tile to="/staff/sms" icon={icons.chat} label="Text messages" hint="Switch SMS on, choose the sender name and hours, reword messages" />
        {permissions.includes('core.imports.sign_off') && (
          <Tile to="/staff/setup/imports" icon={icons.approve} label="Imports to sign off" hint="Check the data Rincol Tech imported for you, then sign it" />
        )}
        {permissions.includes('core.imports.manage') && (
          <Tile to="/staff/setup/imports/runs" icon={icons.documents} label="Bring in your data" hint="Upload your sheets, fix what the check finds, then bring it in" />
        )}
        {permissions.includes('core.settings.manage') && (
          <Tile to="/staff/setup/close" icon={icons.close} label="Close the business" hint="Stop for good: the data is removed after a waiting period" />
        )}
      </TileGrid>
      {/* Which app and build this is, last on the page (issue #1097, ADR-161). */}
      <AboutApp />
    </main>
  );
}

/** The months, for the end of the financial year. */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const Route = createLazyRoute('/staff/setup')({ component: Setup });
