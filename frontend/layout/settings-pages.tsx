import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { ApprovalRulesScreen } from '../src/areas/staff/approval-rules/page';
import { BranchesScreen } from '../src/areas/staff/branches/page';
import { StaffContext } from '../src/areas/staff/context';
import { DATA_EXPORT_QUERY } from '../src/areas/staff/export-notice';
import { createPush } from '../src/push/push';
import { NotificationsPage } from '../src/areas/staff/notifications/page';
import { BusinessNotificationsScreen } from '../src/areas/staff/notifications/business';
import { BranchRoles } from '../src/areas/staff/retail/branch-roles';
import { RetailSettings } from '../src/areas/staff/retail/settings';
import { StaffBar } from '../src/areas/staff/route';
import { Setup } from '../src/areas/staff/setup';
import { SHORT_LINK_QUERY } from '../src/areas/staff/short-link';
import { AssistantSettingsPage } from '../src/areas/staff/assistant/page';
import { ASK_STATUS_KEY } from '../src/areas/staff/insights/ask-business';
import { SmsShell } from '../src/areas/staff/sms/layout';
import { OptOutsScreen } from '../src/areas/staff/sms/opt-outs';
import { SmsSettingsScreen } from '../src/areas/staff/sms/settings';
import { WordingScreen } from '../src/areas/staff/sms/wording';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { TwoStepPolicyScreen } from '../src/areas/staff/two-step/page';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page settings-pages.layout.test.ts lays out in a real browser (issue #1412): every settings page of an owner with a shop and
// lending, under the staff area's own bar. ?page= names it (PAGES below), ?off=1 has SMS and the assistant switched off, and ?font= scales the root font size. Nothing is fetched;
// every name and figure is invented.

const query = new URLSearchParams(window.location.search);
const off = query.get('off') === '1';
if (query.get('dark') === '1') document.documentElement.setAttribute('data-theme', 'dark');
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
onlineManager.setEventListener(() => undefined);

const base = mockMe('admin');
const me = {
  ...base,
  is_owner: true,
  modules: ['retail', 'lending'],
  permission_scopes: undefined,
  permissions: [...(base.permissions ?? []), 'core.settings.read', 'core.settings.manage', 'core.branches.read', 'core.branches.manage', 'core.users.read', 'core.billing.read', 'core.data_export.run', 'core.notifications.read', 'core.notification_templates.manage', 'lending.advisor.configure', 'lending.advisor.read'],
  module_capabilities: { retail: ['branch_roles', 'units', 'price_lists', 'customer_accounts', 'documents', 'purchasing', 'returns'] },
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const branch = me.branches?.[0]?.id ?? null;
const shops = ['Test shop on the main road', 'Test shop 2', 'Test store'];

const WORDS = 'We have received {amount}. Thank you.';
const SAMPLE = 'Test Traders: We have received UGX 1,000. Thank you.';
const MEASURE = { encoding: 'gsm7', units: 52, segments: 1, worst_case_segments: 1, estimated_cost_minor: null, currency: null };

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const known: [readonly unknown[], unknown][] = [
  [['settings'], { version: 1, display_name: 'Test Traders', setup_dismissed: false, receipt_footer: 'Thank you.', reports_enabled: true, require_mfa_roles: ['cashier'], mfa_grace_days: 14 }],
  [['setup-branches'], 3],
  [['setup-users'], 1],
  [['staff-roles'], [{ key: 'admin', name: 'Administrator' }, { key: 'cashier', name: 'Cashier' }]],
  [['plan'], { plan_name: 'Test plan', modules: ['retail'], modules_available: ['lending'], modules_in_plan: ['retail'], can_change: true, applies_at_once: true, requests: [{ id: 'r1', module_key: 'lending', status: 'declined', decision_reason: 'Not yet.' }], changes: [] }],
  [SHORT_LINK_QUERY, { link: 'example.test/traders', url: 'https://example.test/traders' }],
  [DATA_EXPORT_QUERY, { estimate_seconds: 60 }],
  [['retail', 'shop-locations'], shops.map((name, i) => ({ branch_id: `b${i}`, name, has_location: i === 0, set_at: '2026-12-01T08:00:00Z' }))],
  [['retail', 'capabilities'], { capabilities: { profile: 'wholesale', units: true, returns: true, purchasing: true }, version: 1 }],
  [['retail', 'profit-bands'], { version: 1, bands: [{ from_cost_minor: 0, min_profit_minor: 500 }], sets: [{ id: 's1', name: 'Cables', bands: [{ from_cost_minor: 0, min_profit_minor: 300 }], category_ids: ['c1'], price_list_ids: [] }] }],
  [['retail', 'categories'], [{ id: 'c1', name: 'Test Cables' }, { id: 'c2', name: 'Test Lighting' }]],
  [['retail', 'price-lists'], []],
  [['retail', 'savings-settings'], { version: 1, savings_rate_bp: 5000, savings_basis: 'after' }],
  [['retail', 'evening-settings'], { version: 1, enabled: true, open_for_business: true, send_at: '20:00', phones: ['+256700000001'], ai_lines: false }],
  [['retail', 'purchasing-settings'], { version: 1, bill_tolerance_bp: 100, over_receipt_bp: 0, require_costing_before_sale: true }],
  [['retail', 'branch-roles'], shops.map((name, i) => ({ branch_id: `b${i}`, name, role: i === 2 ? 'store' : 'both' }))],
  [['staff-branches'], shops.map((name, i) => ({ id: `b${i}`, code: `BR${i + 1}`, name, status: 'active', is_head_office: i === 0, keeps_stock: true, sells_goods: i !== 2, version: 1 }))],
  [['approval-rules'], { version: 1, currency: 'UGX', rules: [
    { action_type: 'loan_disbursement', module: 'lending', label: 'Loan disbursement', has_amount: true, switchable: false, on: true, threshold_minor: 0 },
    { action_type: 'retail_sale_return', module: 'retail', label: 'Returns', has_amount: true, switchable: true, on: true, threshold_minor: 50_000 },
    { action_type: 'retail_sale_void', module: 'retail', label: 'Sale voids', has_amount: true, switchable: true, on: false, threshold_minor: 0 },
  ] }],
  [['push-state'], 'off'],
  [['push-devices'], [{ id: 'd1', label: 'Test phone', created_at: '2026-12-01T08:00:00Z', last_used_at: null }]],
  [['notification-settings'], { version: 1, push_available: true, daily_summary_time: '20:00', timezone: 'Africa/Kampala' }],
  [['sms', 'settings'], {
    enabled: !off, operator_enabled: true, mode: 'sink', test_message_available: false, sender_id: null, sender_status: 'none', approved_sender_ids: [], window_start: '08:00', window_end: '18:00', window_zone: 'Kampala',
    window_earliest: '07:00', window_latest: '20:00', window_min_minutes: 60, daily_cap: null, monthly_cap: null, daily_ceiling: 500, monthly_ceiling: 5000, effective_daily_cap: 500, effective_monthly_cap: 5000, used_today: 3, used_this_month: 40,
    include_balance: false, acknowledgement: { text: 'Test notice.', text_version: '1' }, acknowledged_text_version: '1', acknowledged_at: '2026-12-01T08:00:00Z', acknowledged_by: null, version: 1,
  }],
  [['sms', 'templates'], [{
    event_key: 'test', channel: 'sms', title: 'Test receipt', default_text: WORDS, placeholders: [{ name: 'amount', description: 'The amount paid', sample: 'UGX 1,000', max_length: 12 }], override: null,
    sample_text: SAMPLE, measure: MEASURE, note: null, max_chars: 300, max_worst_case_segments: 2,
  }]],
  [['sms', 'preview', 'test', WORDS], { text: SAMPLE, measure: MEASURE, note: null }],
  [['sms', 'opt-outs', '', '', ''], { pages: [{ items: [
    { id: 'o1', kind: 'number', member_id: null, scope: 'all', source: 'staff', recipient_masked: '+256 7** *** 001', created_at: '2026-12-01T08:00:00Z', created_by: null },
    { id: 'o2', kind: 'member', member_id: 'm1', scope: 'reminders', source: 'staff', recipient_masked: null, created_at: '2026-12-02T08:00:00Z', created_by: null },
  ], next_cursor: null }], pageParams: [undefined] }],
  [['advisor', 'settings'], {
    enabled: !off, allowed: true, provider_configured: true, daily_token_cap: 50_000, daily_cost_cap_micro: 0, cost_currency: 'USD', tokens_used_today: 1200, cost_used_today_micro: 0, acknowledged_by: null,
    // On under an earlier notice, so the new one waits to be accepted.
    acknowledged_at: off ? null : '2026-12-01T08:00:00Z', acknowledged_text_version: off ? null : 'assistant-2-both', acknowledgement: { text: 'Test list of what is sent.', short_text: 'Test notice of what is sent.', text_version: 'assistant-3-both' }, version: 1,
  }],
  [[...ASK_STATUS_KEY, branch ?? 'all'], { on: false, reason: 'off' }],
];
for (const [key, data] of known) client.setQueryData(key, data);

const PAGES: Record<string, { path: string; page: ReactElement }> = {
  retail: { path: '/staff/retail/settings', page: <RetailSettings /> },
  roles: { path: '/staff/retail/branch-roles', page: <BranchRoles /> },
  setup: { path: '/staff/setup', page: <Setup /> },
  branches: { path: '/staff/setup/branches', page: <BranchesScreen /> },
  approvals: { path: '/staff/setup/approvals', page: <ApprovalRulesScreen /> },
  'two-step': { path: '/staff/setup/two-step', page: <TwoStepPolicyScreen /> },
  notifications: { path: '/staff/setup/notifications', page: <BusinessNotificationsScreen /> },
  mine: { path: '/staff/notifications', page: <NotificationsPage push={{ ...createPush(), state: () => Promise.resolve('off') } as ReturnType<typeof createPush>} /> },
  sms: { path: '/staff/sms', page: <SmsShell><SmsSettingsScreen /></SmsShell> },
  wording: { path: '/staff/sms/wording', page: <SmsShell><WordingScreen /></SmsShell> },
  'opt-outs': { path: '/staff/sms/opt-outs', page: <SmsShell><OptOutsScreen /></SmsShell> },
  assistant: { path: '/staff/assistant', page: <AssistantSettingsPage /> },
};
const { path, page } = PAGES[query.get('page') ?? 'retail'] as { path: string; page: ReactElement };
const ignore = () => undefined;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterContextProvider router={layoutRouter(path)}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: ignore }}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              {page}
            </div>
            <StaffTabBar me={me} />
          </div></div></div>
        </TourProvider>
      </StaffContext.Provider>
    </RouterContextProvider>
  </QueryClientProvider>,
);
