import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Issue #1436: a form that changes a saved record saves through useEditForm (edit-form.tsx), which sends the version the form opened on. A
// screen that takes `something.version` by itself sends the newest one, and an older form then undoes a colleague's change without a word.
// These are the uses there are, by file: one-tap actions on the row in view, and settings forms that start again when the record changes
// (a key on its version), both of which are right. A new use fails here. For a form, use useEditForm. For a one-tap action on what is on screen, raise the number and
// say so in the pull request; a file that loses some may lower its number.
const USES: Record<string, number> = {
  'staff/assistant/page.tsx': 1,
  'staff/imports/page.tsx': 2,
  'staff/imports/problems.tsx': 2,
  'staff/imports/run.tsx': 2,
  'staff/imports/state.ts': 1,
  'staff/lending/application-form.tsx': 4,
  'staff/lending/application-view.tsx': 3,
  'staff/lending/appraise.tsx': 1,
  'staff/lending/collateral-page.tsx': 2,
  'staff/lending/decide.tsx': 1,
  'staff/lending/investment-products.tsx': 2,
  'staff/lending/member-kin.tsx': 2,
  'staff/lending/member-page.tsx': 1,
  'staff/notifications/business.tsx': 1,
  'staff/retail/catalogue-category.tsx': 1,
  'staff/retail/catalogue-family.tsx': 1,
  'staff/retail/catalogue-lists.tsx': 2,
  'staff/retail/catalogue-packs.tsx': 4,
  'staff/retail/catalogue-people.tsx': 4,
  'staff/retail/catalogue-products.tsx': 3,
  'staff/retail/category-picker.tsx': 1,
  'staff/retail/credit-recognition.tsx': 1,
  'staff/retail/customer-groups.tsx': 3,
  'staff/retail/evening-settings.tsx': 1,
  'staff/retail/expense-lists.tsx': 2,
  'staff/retail/order.tsx': 2,
  'staff/retail/package-ladder.tsx': 3,
  'staff/retail/price-lists.tsx': 2,
  // Saves nothing: it only looks whether the phone's copy has a version, without which no price is changed offline (#1597).
  'staff/retail/phone-items.tsx': 1,
  'staff/retail/prices-to-check.tsx': 1,
  'staff/retail/profit-bands.tsx': 1,
  'staff/retail/purchase-order-form.tsx': 3,
  'staff/retail/purchasing-settings.tsx': 1,
  'staff/retail/receipt-share.tsx': 1,
  'staff/retail/savings-settings.tsx': 1,
  'staff/retail/settings.tsx': 2,
  'staff/retail/shop-setup-state.ts': 2,
  'staff/retail/slow-movers.tsx': 1,
  // Issue #1866: one number on screen, saved against the version it was read at; the changes of one phone run in turn.
  'staff/retail/stock-minimum.tsx': 1,
  'staff/retail/change-item.tsx': 3,
  'staff/retail/suppliers.tsx': 1,
  'staff/retail/unit-usual-pack.tsx': 1,
  'staff/setup.tsx': 6,
  'staff/sms/settings.tsx': 3,
  'staff/sms/wording.tsx': 1,
};

const AREAS = join(process.cwd(), 'src/areas');

function uses(source: string): number {
  return source
    .split('\n')
    // Comments, a React key that starts a part again on a new version, and the version of a help video.
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && !/\bkey=/.test(line) && !line.includes('videoFile('))
    // `row.version`, and `const { version } = row`.
    .reduce((sum, line) => sum + (line.match(/\.version\b|(?:const|let) \{[^}]*\bversion\b[^}]*\} =/g) ?? []).length, 0);
}

it('no new form saves over a version it read for itself (issue #1436): use useEditForm', () => {
  const files = readdirSync(AREAS, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'));
  expect(files.length).toBeGreaterThan(100);
  const over = files
    .map((file) => ({ file: file.split('\\').join('/'), found: uses(readFileSync(join(AREAS, file), 'utf8')) }))
    .filter(({ file, found }) => found > (USES[file] ?? 0))
    .map(({ file, found }) => `${file}: ${found} uses of .version, ${USES[file] ?? 0} known`);
  expect(over).toEqual([]);
});
