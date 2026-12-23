// The words of every HelpTip (issue #707): the small question mark after a label that is not obvious. They live here, in one
// place, so they can be checked and translated. Each is one or two short sentences in plain words, with no dashes. `label` is
// the words the tip sits beside, exactly as the screen shows them; the button is named "More about" them, so a screen reader
// hears what is on the page. src/app/ui/help-tips-guard.test.ts proves every tip here is drawn on its screen.

export interface HelpTipWords {
  label: string;
  text: string;
}

export const HELP_TIPS = {
  averageBuyingPrice: {
    label: 'Average buying price',
    text: 'What one of this item has cost you on average, across all the stock you bought. The app works it out each time you buy stock.',
  },
  sellingPrice: {
    label: 'Selling price',
    text: 'What a customer pays you for one. Change it on the item\'s page.',
  },
  lowStockLevel: {
    label: 'Warn me when stock is below',
    text: 'When stock is at or below this number, the item shows as low, so you can buy more in time. Left empty, the item counts as low at the number set for your business in Retail settings.',
  },
  priceList: {
    label: 'Price list',
    text: 'Special prices for some customers, such as wholesale buyers. Customers in this group pay the prices on the list.',
  },
  onCredit: {
    label: 'On credit',
    text: 'Sales the customer has not paid for yet. They count as profit only when the money comes in.',
  },
  itemSizes: {
    label: 'Does it come in different sizes, colours or types?',
    text: 'Say Yes when one item comes in several sizes or colours, such as bulbs of 40W and 60W. Each one gets its own price and stock.',
  },
  joinSizes: {
    label: 'Put items together as sizes',
    text: 'Use it when each size was added as its own item. Each one keeps its code too, so its labels and past sales still match.',
  },
  countItNow: {
    label: 'Count it now',
    text: 'Opens Count stock with this item ready. Type how many are on the shelf, then review and save the count.',
  },
  // Issue #728: a count started twice and never saved, because the last step said Commit.
  saveCount: {
    label: 'Save the count',
    text: 'Your stock changes only when you save the count.',
  },
  appraisal: {
    label: 'Appraisal',
    text: 'The check of whether the member can repay, done before the loan is decided. Its score only advises, and a person decides.',
  },
  guarantor: {
    label: 'Guarantor',
    text: 'A member who promises to pay if the borrower does not. Say how much each one guarantees.',
  },
  collateral: {
    label: 'Collateral',
    text: 'Something of value the member pledges, such as land or a vehicle. It can be sold if the loan is not repaid.',
  },
  outstanding: {
    label: 'Still to pay',
    text: 'What is still left to pay, after the payments made so far.',
  },
  inArrears: {
    label: 'In arrears',
    text: 'Money that was due and was not paid on time. These loans need a follow up.',
  },
  // Issue #709 (D93, ADR-110): after every Single unit and Package label.
  singleUnit: {
    label: 'Single unit',
    text: 'The one thing a customer can buy on its own, like one piece, one metre or one litre.',
  },
  package: {
    label: 'Package',
    text: 'Something that holds several single units, like a box of 10 pieces.',
  },
  // Issue #798 (rule 3 of #336): the words left without a tip by the audit.
  tokensADay: {
    label: 'the daily limit',
    text: 'Counted in tokens, which measure how much the assistant reads and writes. It stops for the day when it reaches this limit.',
  },
  kyc: {
    label: 'KYC',
    text: 'Know your customer: whether the member\'s details and ID have been given and checked.',
  },
  portfolioAtRisk: {
    label: 'Portfolio at risk',
    text: 'The money still owed on loans with a late payment, by how late it is, out of all the money owed on loans.',
  },
  postedLinesOnly: {
    label: 'From posted journal lines only',
    text: 'These figures come from what is recorded in the books, not from what the loan schedules expect.',
  },
  // Issue #933 (ticket 10 of the #336 audit): the word on Imports to sign off.
  reconciliation: {
    label: 'reconciliation',
    text: 'Your own figures set beside what BMS now holds after the import. Every difference must be explained before you can sign.',
  },
  // Issue #1255 (ADR-194): the lines of the profit statement under Business evaluation, the same words as its What these mean.
  profitSales: {
    label: 'Sales',
    text: 'Everything sold in the period, less what customers returned. A credit sale counts on the day it is sold, not when it is paid.',
  },
  profitCostOfGoods: {
    label: 'Cost of goods',
    text: 'What the goods you sold cost you to buy.',
  },
  grossProfit: {
    label: 'Gross profit',
    text: 'Sales less the cost of goods: what the goods themselves earned you.',
  },
  ownUseDamage: {
    label: 'Own use and damage',
    text: 'Goods taken for your own use or the shop\'s use, or damaged, at what they cost you.',
  },
  badDebts: {
    label: 'Bad debts',
    text: 'Money customers owed on credit that you wrote off because they will never pay.',
  },
  profitExpenses: {
    label: 'Expenses',
    text: 'Rent, transport, wages and other costs recorded in the period. Money the owner takes out and money banked are not expenses.',
  },
  netProfit: {
    label: 'Net profit',
    text: 'Gross profit less own use and damage, bad debts and expenses: what the business really made.',
  },
  stillOwed: {
    label: 'Customers still owe',
    text: 'Credit sales of the period not paid yet. They are already in Sales, so they are not taken off again.',
  },
  // Issue #1256 (ADR-199): How my lending is doing, its cards and each line of the period's statement. The same sentences
  // are the folded What these mean panel under the statement.
  lendingPrincipalOut: {
    label: 'Principal out on loan',
    text: 'The money you lent that borrowers have not paid back yet, without the interest.',
  },
  lendingToCollect: {
    label: 'Still to collect',
    text: 'Principal out on loan plus the interest still to come on the loans running now.',
  },
  lendingInterestExpected: {
    label: 'Interest expected',
    text: 'The interest still to come on the loans running now, due or not yet due. It is income only once it is paid.',
  },
  lendingPar30: {
    label: 'PAR30',
    text: 'The principal of loans with a payment more than 30 days late, and its share of all principal out on loan. Lower is better.',
  },
  lendingInterestCollected: {
    label: 'Interest collected',
    text: 'The interest part of the repayments made in the period. A repayment that was reversed does not count.',
  },
  lendingFeesCollected: {
    label: 'Fees collected',
    text: 'Fees paid with repayments in the period, and the fees taken when a loan was paid out.',
  },
  lendingPenaltiesCollected: {
    label: 'Penalties collected',
    text: 'Late payment penalties paid in the period.',
  },
  lendingGrossIncome: {
    label: 'Gross income',
    text: 'Interest, fees and penalties collected: what the lending earned before loans written off and expenses.',
  },
  lendingRecovered: {
    label: 'Recovered on loans written off',
    text: 'Money paid in the period on loans you had already written off. It makes up for part of that loss.',
  },
  lendingWrittenOff: {
    label: 'Written off',
    text: 'Loans you gave up on in the period: the principal you will not get back. It is taken off your income.',
  },
  lendingExpenses: {
    label: 'Expenses',
    text: 'Costs recorded for the lending in the period, such as interest paid on savings and payment charges. The shop\'s own costs are not here.',
  },
  lendingNetIncome: {
    label: 'Net income',
    text: 'Gross income, plus what came back on loans written off before, less loans written off and expenses: what the lending really made.',
  },
  lendingArrearsNow: {
    label: 'In arrears now',
    text: 'What borrowers should have paid by today and have not, on the loans running now, whatever period you are looking at.',
  },
  lendingDisbursed: {
    label: 'Disbursed in the period',
    text: 'The money you lent out in the period. It is not income: it comes back as repayments.',
  },
} as const satisfies Record<string, HelpTipWords>;

export type HelpTipKey = keyof typeof HELP_TIPS;
