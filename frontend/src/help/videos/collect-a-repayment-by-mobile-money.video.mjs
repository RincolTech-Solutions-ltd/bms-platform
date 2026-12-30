// How-to video and walkthrough test: collect a loan repayment by mobile money or card (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/collect-a-repayment-by-mobile-money.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { atLakeside, openLoan, tapMore } from './lending-servicing.mjs';

export default {
  article: 'collect-a-repayment-by-mobile-money',
  title: 'How to collect a repayment by mobile money or card',
  outcome: 'She paid on her own phone, and the loan shows it.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  // The member's loan is at Lakeside, the branch chosen at the top.
  routes: async (context) => {
    await atLakeside(context);
    return lendingRoutes(context);
  },
  steps: [
    {
      caption: 'Open the loan',
      say: 'Kyomuhendo Annet is at her farm and wants to pay one month by mobile money. On Loans, find her loan and open it.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Kyomuhendo', 'LN000203');
      },
    },
    {
      caption: 'Tap More, then Collect',
      say: 'Tap More, then Collect by mobile money or card. What is late is offered first; change the amount to what she will pay, 295,000.',
      async run(d) {
        await tapMore(d, 'Collect by mobile money or card');
        await d.type(d.page.getByLabel(/^Amount \(UGX\)/), '295000');
      },
    },
    {
      caption: 'Her mobile number',
      say: 'Type the number she will pay from, and tap Make the payment link.',
      async run(d) {
        await d.type(d.page.getByLabel("Payer's mobile number"), '0799000027');
        await d.tap(d.page.getByRole('button', { name: 'Make the payment link' }));
        await d.see(d.page.getByText(/Waiting for the payer to pay/), 'the link waits for her payment');
      },
    },
    {
      caption: 'Send her the link',
      say: 'Someone at the office can scan the code. Annet is far away, so tap Send the link by text message. She pays on her own phone, into the business\'s own account.',
      async run(d) {
        const qr = d.page.getByRole('img', { name: 'QR code of the payment link' });
        await d.see(qr, 'the QR code of the link shows');
        await d.show(qr);
        await d.tap(d.page.getByRole('button', { name: 'Send the link by text message' }));
      },
    },
    {
      caption: 'Paid and recorded',
      say: 'When she has paid, the screen says so by itself, and the repayment is on the loan with its receipt number. There is nothing more to type.',
      async run(d) {
        await d.see(d.page.getByText('Paid and recorded on the loan.'), 'the payment is recorded on the loan');
        const receipt = d.page.getByRole('region', { name: 'Payment status' }).getByText(/^Receipt/);
        await d.see(receipt, 'the receipt number shows');
        await d.see(receipt.filter({ hasText: 'UGX 295,000' }), 'the receipt is for 295,000');
        await d.show(receipt);
      },
    },
  ],
};
