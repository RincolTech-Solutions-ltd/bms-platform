// How-to video and walkthrough test: add an item with sizes and colours (walkthrough suite slice 1, issue #1198, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/add-an-item-with-sizes.md. Each step has a short `caption` (the bar
// at the top, with its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app
// while they are said; `d.see` checks what must show. The shop is the fabricated clothes and bedding shop
// (src/api/retail-mock-clothes-shop.ts); the romper, its prices and its picture are made up (pictures.mjs). On staging the name
// carries the run's mark (`d.unique`), so the nightly run adds a new item each night and never meets an older one.

const item = (d) => d.unique('Baby romper');

export default {
  article: 'add-an-item-with-sizes',
  title: 'How to add an item with sizes and colours',
  outcome: 'Each size and colour has its own code and stock.',
  seed: 'clothes-shop',
  start: '/staff/retail/catalogue/products',
  staging: 'retaildemo',
  steps: [
    {
      caption: 'Tap Quick add, then Add an item',
      say: 'One romper comes in three sizes and two colours. Add it once, with all of them. On Items, tap Quick add, then Add an item with more details.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('main').getByRole('link', { name: 'Quick add', exact: true }));
        await d.tap(d.page.getByRole('link', { name: 'Add an item with more details' }));
      },
    },
    {
      caption: 'Choose the category',
      say: 'Choose the category. Here, Baby clothes.',
      async run(d) {
        await d.tap(d.page.getByRole('combobox', { name: /^Category/ }).first());
        const baby = d.page.getByRole('option', { name: /^Baby clothes/i }).first();
        // A staging business without the category gets it on the first night, through the picker; every later night finds it.
        if (d.mode === 'staging' && !(await d.shows(baby))) {
          await d.tap(d.page.getByRole('button', { name: /Add a category$/ }).first(), { scroll: false });
          await d.type(d.page.getByLabel(/^Name of the new category/).first(), 'Baby clothes', { scroll: false });
          await d.tap(d.page.getByRole('button', { name: 'Add category', exact: true }).first(), { scroll: false });
        } else {
          await d.tap(baby, { scroll: false });
        }
      },
    },
    {
      caption: 'Name it, choose piece',
      say: 'Type the name, without the size or the colour. Choose the single unit, piece.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Description/).first(), item(d));
        await d.choose(d.page.getByLabel(/^Single unit/).first(), 'piece');
      },
    },
    {
      caption: 'Sizes and colours? Tap Yes',
      say: 'Does it come in different sizes, colours or types? Tap Yes.',
      async run(d) {
        await d.tap(d.page.getByRole('radio', { name: /^Yes.*sizes, colours or types/ }).first());
      },
    },
    {
      caption: 'Tap the sizes',
      say: 'Tap Clothes, then tap each size. The baby sizes you used before are under Your sizes.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Clothes', exact: true }).first());
        const yours = d.page.getByRole('group', { name: 'Your sizes' });
        for (const size of ['0-3m', '3-6m', '6-12m']) {
          const chip = yours.getByRole('button', { name: size, exact: true });
          // A business that never used the size types it once, under Type another size; then it is one of its sizes.
          if (d.mode === 'staging' && !(await d.shows(chip))) {
            await d.type(d.page.getByLabel('Type another size').first(), size);
            await d.tap(d.page.getByLabel('Type another size').locator('xpath=ancestor::div[contains(@class,"rt-row")]').getByRole('button', { name: 'Add', exact: true }));
          } else {
            await d.tap(chip);
          }
        }
      },
    },
    {
      caption: 'Tap the colours',
      say: 'Then tap each colour it comes in. Here, blue and pink.',
      async run(d) {
        const colours = d.page.getByRole('group', { name: 'Colours' });
        for (const colour of ['Blue', 'Pink']) await d.tap(colours.getByRole('button', { name: colour, exact: true }));
      },
    },
    {
      caption: 'Type the two prices',
      say: 'Type what you pay for one, and the price you sell one at. Every size starts at these prices.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Buying price of one/).first(), '7000');
        await d.type(d.page.getByLabel(/^Selling price of one/).first(), '12000');
      },
    },
    {
      caption: 'Each size and colour',
      say: 'The app lists all six, each with its own price. Change one if it costs more or less.',
      async run(d) {
        await d.see(d.page.getByRole('heading', { name: 'Price of each of the 6' }), 'the six sizes and colours are listed');
        await d.show(d.page.getByRole('heading', { name: 'Price of each of the 6' }));
      },
    },
    {
      caption: 'Tap Choose a photo',
      say: 'Add a photo, so you and your sellers know the item at a glance. Tap Choose a photo, and pick it.',
      async run(d) {
        const choose = d.page.getByText('Choose a photo', { exact: true }).first();
        await d.point(choose);
        await d.page.locator('#item-photo-file').setInputFiles(await d.photo('romper', 'Blue'));
        await d.hide();
        await d.see(d.page.getByRole('img', { name: /^The photo chosen/ }), 'the chosen photo shows');
        await d.pause(900);
      },
    },
    {
      caption: 'Tap Add item',
      say: 'Tap Add item. The app adds the romper in six sizes and colours, each with its own code and its own stock.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add item', exact: true }));
        await d.hide();
        // The server writes names in title case (Baby Romper), so the check ignores case.
        await d.see(new RegExp(`${item(d)} added in 6 sizes and colours`, 'i'), 'the romper is added in 6 sizes and colours');
        await d.show(d.page.locator('main').getByText(/is saved\. What next/).first());
      },
    },
  ],
};
