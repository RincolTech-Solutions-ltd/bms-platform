// How-to video and walkthrough test: download all my data to Excel (issue #1241, ADR-188; house style ADR-183 and ADR-252, suite ADR-185).
// Next to its article, src/help/articles/download-my-data.md. The data export card reads the core API, not the retail mock, so
// `routes` answers it in the browser: the business settings, the card's status (no file yet, then one being prepared, then a
// ready one), the request and a small made-up file. Nothing is sent anywhere and the file holds no real data.

const RUN = '00000000-0000-4000-8000-00000000e001';
const DOC = '00000000-0000-4000-8000-00000000e0d1';

export default {
  article: 'download-my-data',
  title: 'How to download all your data to Excel',
  outcome: 'All your data is in one Excel file on your phone.',
  start: '/staff/retail',
  stagingSkip: 'making the file is real work on the staging server and the save is a download; the mock shows the same screens',
  async routes(context) {
    let asked = 0;
    const run = (status) => ({
      id: RUN, report_key: 'core.data_export', title: 'Download my data', format: 'xlsx', status, params: { period: 'this_month' }, as_of: new Date().toISOString().slice(0, 10),
      snapshot_at: null, requested_at: new Date(asked).toISOString(), started_at: new Date(asked).toISOString(),
      finished_at: status === 'ready' ? new Date(asked + 6000).toISOString() : null, row_count: status === 'ready' ? 240 : null,
      size_bytes: status === 'ready' ? 48_640 : null, document_id: status === 'ready' ? DOC : null,
      expires_at: status === 'ready' ? new Date(asked + 30 * 86400000).toISOString() : null, expired: false, cancel_requested: false, error: null,
    });
    // The file is ready six seconds after it was asked for: the card says preparing, then saves it by itself.
    const latest = () => (asked === 0 ? null : run(Date.now() - asked < 6000 ? 'running' : 'ready'));
    await context.route(/\/api\/v1\/settings(\?|$)/, (route) =>
      route.fulfill({ json: { version: 1, display_name: 'Mango Tree Shop', display_name_set: true, setup_dismissed: true } }));
    await context.route(/\/api\/v1\/data-export(\?|$)/, (route) => {
      const now = latest();
      return route.fulfill({
        json: {
          weekly_email: true, owner: true, last_export_at: null, last_emailed_at: null, latest: now, last_weekly: null,
          last_file: now?.status === 'ready' ? now : null, last_file_up_to_date: now?.status === 'ready' ? true : null, estimate_seconds: 30,
        },
      });
    });
    await context.route(/\/api\/v1\/data-export\/runs(\?|$)/, (route) => {
      asked = Date.now();
      return route.fulfill({ status: 202, json: run('queued') });
    });
    await context.route(/\/api\/v1\/documents\/[^/]+\/download-url$/, (route) => route.fulfill({ json: { url: '/files/mango-tree-shop.xlsx' } }));
    await context.route(/\/files\/mango-tree-shop\.xlsx$/, (route) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="mango-tree-shop.xlsx"' }, body: 'PK' }));
  },
  steps: [
    {
      caption: 'Open Download all my data',
      say: 'To take all your data with you, open the menu, and tap Download all my data, under Business.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: /Download all my data/ }).first());
        await d.see(d.page.getByRole('heading', { name: 'Your data' }), 'the Your data section is open');
      },
    },
    {
      caption: 'Choose the period',
      say: 'Choose the period: this month, last month, this year, or all time. Stock is always as it is today.',
      async run(d) {
        await d.see(d.page.getByLabel('Period'), 'the card offers the period');
        await d.scrollTo(d.page.getByLabel('Period'));
        await d.pause(1200);
      },
    },
    {
      caption: 'Tap Get my data in Excel',
      say: 'Tap Get my data in Excel. Every table of the business goes into one file, a sheet each.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Get my data in Excel' }));
      },
    },
    {
      caption: 'It is being prepared',
      say: 'The card says how long it takes, often about thirty seconds. You can leave the page; the app tells you when it is ready.',
      async run(d) {
        await d.see(/Preparing your Excel file, about 30 seconds/, 'the card says the file is being prepared');
        await d.pause(2500);
      },
    },
    {
      caption: 'Save to my phone',
      say: 'When it is ready, the save starts by itself. Later, tap Save to my phone to save it again.',
      async run(d) {
        await d.see(d.page.getByRole('button', { name: 'Save to my phone' }), 'the ready file offers Save to my phone');
        await d.scrollTo(d.page.getByRole('button', { name: 'Save to my phone' }));
        await d.hide();
        // The ready file stays on screen longer than the words of this step, so the video reaches the recorder's 30 seconds (it
        // came out at 28): a pause inside a step lengthens the video only where it outlasts the step's voice.
        await d.pause(9000);
      },
    },
  ],
};
