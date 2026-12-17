// How-to video: name your shop (issue #1098, ADR-162, house style ADR-183), the first step of a new business once pull request
// #1191 (pending ADR-182) has merged: the owner is asked What is your shop called? before the first item. Scripted against that card as
// #1191 shows it (Name, Where is it?, Add my shop, then "You are now in" the shop and the card moves on to Add your first item);
// `pending` keeps the recorder from recording it until #1191 is merged and the retail mock answers the branch add. Then drop
// `pending`, write its help article (or point `article` at the one #1191 settles on), record it and publish it
// (docs/runbooks/help-videos.md). The shop is the fabricated new-shop seed (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'name-your-shop',
  title: 'How to name your shop',
  seed: 'new-shop',
  start: '/staff/retail',
  pending: 'waits for #1191 (a new business names its shop first) to merge',
  steps: [
    {
      caption: 'What is your shop called?',
      say: 'A new business starts with only Head Office, the office. First, the app asks what your shop is called.',
      async run(d) {
        await d.pause(900);
        await d.show(d.page.getByRole('form', { name: 'What is your shop called?' }));
      },
    },
    {
      caption: 'Type its name',
      say: 'Type the name of your shop.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Name/).first(), 'Mango Tree Shop');
      },
    },
    {
      caption: 'Where is it? You may skip',
      say: 'Type where it is, a street, a market or a town. You can leave it empty.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Where is it\?/).first(), 'Market Street');
      },
    },
    {
      caption: 'Tap Add my shop',
      say: 'Tap Add my shop. Your goods and your sales go there.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add my shop', exact: true }));
      },
    },
    {
      caption: 'You are in your shop',
      say: 'The app says you are now in your shop. Next, it asks for your first item.',
      async run(d) {
        await d.show(d.page.getByRole('link', { name: 'Add your first item', exact: true }).first());
        await d.pause(1200);
      },
    },
  ],
};
