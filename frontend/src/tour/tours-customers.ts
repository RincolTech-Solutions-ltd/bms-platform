import type { Me } from '../api/client';
import type { Tour } from './model';

// The customer screens' tours (issue #280): members, their next of kin and ID photos, and the collateral register. Each is a
// page tour for whoever can read the page; a step that needs more (adding, checking) carries its own permission. Plain words,
// short sentences, say what to tap. tours.test.tsx renders each page and fails if an anchor is missing.

const MEMBERS_READ = 'lending.members.read';
const MEMBERS_CREATE = 'lending.members.create';
const MEMBERS_UPDATE = 'lending.members.update';
const MEMBERS_VERIFY = 'lending.members.verify_kyc';
const COLLATERAL_READ = 'lending.collateral.read';
const COLLATERAL_MANAGE = 'lending.collateral.manage';
const COLLATERAL_RELEASE = 'lending.collateral.release_request';
const LOANS = 'lending.loans.read';
const SAVINGS = 'lending.savings.read';
const INVESTMENTS = 'lending.investments.read';

/** The one plain sentence on what a member needs before the check (issue #155, FR-MEM-05), wherever members are met. */
export const KYC_SENTENCE =
  'A member is Waiting to be checked only once the ID number, address, next of kin and ID photo are all added.';

const held = (me: Me, permission: string) => (me.permissions ?? []).includes(permission);

export const membersPage: Tour = {
  id: 'page-members',
  version: 1,
  audience: (me) => held(me, MEMBERS_READ),
  autoStart: false,
  page: '/staff/lending/members',
  steps: [
    {
      id: 'add',
      target: 'member-add',
      module: 'lending',
      needs: [MEMBERS_CREATE],
      optional: true,
      title: 'Add a member',
      body: 'Tap here when a new customer comes in. You will type their name, phone and ID, and take a photo of the ID.',
    },
    {
      id: 'search',
      target: 'member-search',
      module: 'lending',
      title: 'Find a member',
      body: 'Type a name, a member number, a phone number or an ID number. The list narrows as you type.',
    },
    {
      id: 'status',
      target: 'member-status',
      module: 'lending',
      title: 'Active or not',
      body: 'Choose Not active or Left to see members who no longer borrow.',
    },
  ],
};

export const newMemberPage: Tour = {
  id: 'page-member-new',
  // Version 2 says a member is Waiting to be checked only once every detail, the ID photo too, is added (issue #155).
  version: 2,
  audience: (me) => held(me, MEMBERS_CREATE),
  autoStart: false,
  page: '/staff/lending/members/new',
  steps: [
    {
      id: 'who',
      target: 'member-who',
      module: 'lending',
      title: 'Who is the member',
      body: 'Pick the branch, then type the full name and a phone number. Write the phone as 0712 345 678.',
    },
    {
      id: 'id',
      target: 'member-id',
      module: 'lending',
      title: 'The ID',
      body: 'Type the number from the national ID card. It starts with CM or CF. If the same number is already registered, you will see who.',
    },
    {
      id: 'photo',
      target: 'member-id-photo',
      module: 'lending',
      title: 'Photo of the ID',
      body: `Tap Take a photo to use the camera. The photo is made smaller before it is sent, so it works on a slow connection. ${KYC_SENTENCE}`,
    },
    {
      id: 'save',
      target: 'member-save',
      module: 'lending',
      title: 'Save',
      body: 'Tap Save member. Then add a next of kin on the member\'s page so the details can be checked.',
    },
  ],
};

export const memberPage: Tour = {
  id: 'page-member',
  // Version 2 says the details reach the check only once all of them, the photo of the ID too, are added (issue #155). Version 3
  // starts with what the member owes and the page's main button (issue #1514). Version 4 says that
  // button also takes a payment on a written off loan.
  version: 4,
  audience: (me) => held(me, MEMBERS_READ),
  autoStart: false,
  page: '/staff/lending/members/$memberId',
  steps: [
    {
      id: 'owes',
      target: 'member-owes',
      module: 'lending',
      needs: [LOANS],
      optional: true,
      title: 'What they owe',
      body: 'What the member still has to pay, what is late, and the next payment with its day. The button at the bottom takes a payment on a running loan, or on a written off one when none is running. With neither, it starts what the member needs next.',
    },
    {
      id: 'loans',
      target: 'member-loans',
      module: 'lending',
      needs: [LOANS],
      optional: true,
      title: 'Their loans',
      body: 'Tap a loan to open it. Loans that have ended are behind Show ended loans.',
    },
    {
      id: 'savings',
      target: 'member-savings',
      module: 'lending',
      needs: [SAVINGS],
      optional: true,
      title: 'Their savings',
      body: 'Each savings account with its balance. Tap All savings to open another account.',
    },
    {
      id: 'investments',
      target: 'member-investments',
      module: 'lending',
      needs: [INVESTMENTS],
      optional: true,
      title: 'Their investments',
      body: 'Each investment with its amount and the day it ends. Tap All investments to add one.',
    },
    {
      id: 'actions',
      target: 'member-actions',
      module: 'lending',
      needs: [MEMBERS_UPDATE],
      optional: true,
      title: 'Change the details',
      body: 'Tap Change details for a new phone number, address or income.',
    },
    {
      id: 'kyc',
      target: 'member-kyc',
      module: 'lending',
      title: 'Checking the details',
      body: 'This shows what is still missing: the ID number, an address, a next of kin or a photo of the ID front. The member stays at Details missing until all of these are added, the photo too. Then the member is Waiting to be checked by a branch manager.',
    },
    {
      id: 'kin',
      target: 'member-kin',
      module: 'lending',
      needsAny: [MEMBERS_READ, MEMBERS_UPDATE, MEMBERS_VERIFY],
      title: 'Next of kin',
      body: 'Add someone we can call. If their phone matches another member, you are asked whether they are the same person.',
    },
    {
      id: 'documents',
      target: 'member-documents',
      module: 'lending',
      title: 'Photos and papers',
      body: 'The photos and papers kept for the member. Tap Open to look at one.',
    },
    {
      id: 'documents-add',
      target: 'member-doc-add',
      module: 'lending',
      needs: [MEMBERS_UPDATE],
      optional: true,
      title: 'Add a photo',
      body: 'Tap Take a photo to add the front or back of the ID, or any other paper.',
    },
  ],
};

export const collateralListPage: Tour = {
  id: 'page-collateral',
  version: 1,
  audience: (me) => held(me, COLLATERAL_READ),
  autoStart: false,
  page: '/staff/lending/collateral',
  steps: [
    {
      id: 'add',
      target: 'collateral-add',
      module: 'lending',
      needs: [COLLATERAL_MANAGE],
      optional: true,
      title: 'Register collateral',
      body: 'Tap here for a land title, a logbook, a vehicle or any other security a member gives. You can take photos of the papers.',
    },
    {
      id: 'filters',
      target: 'collateral-filters',
      module: 'lending',
      title: 'Find an item',
      body: 'Type part of the description, the title number or the owner. Pick a kind, or who keeps the item.',
    },
  ],
};

export const newCollateralPage: Tour = {
  id: 'page-collateral-new',
  version: 1,
  audience: (me) => held(me, COLLATERAL_MANAGE),
  autoStart: false,
  page: '/staff/lending/collateral/new',
  steps: [
    {
      id: 'item',
      target: 'collateral-item',
      module: 'lending',
      title: 'The item',
      body: 'Find the member, pick the kind and describe the item. A vehicle needs its plate number.',
    },
    {
      id: 'owner',
      target: 'collateral-owner',
      module: 'lending',
      title: 'Owner and value',
      body: 'Say who owns it and what you think it is worth. A valuation can be added later.',
    },
    {
      id: 'photos',
      target: 'collateral-photos',
      module: 'lending',
      title: 'Photos',
      body: 'Take photos of the item and its papers. Up to five.',
    },
  ],
};

export const collateralItemPage: Tour = {
  id: 'page-collateral-item',
  version: 1,
  audience: (me) => held(me, COLLATERAL_READ),
  autoStart: false,
  page: '/staff/lending/collateral/$collateralId',
  steps: [
    {
      id: 'actions',
      target: 'collateral-actions',
      module: 'lending',
      needsAny: [COLLATERAL_MANAGE, COLLATERAL_RELEASE],
      optional: true,
      title: 'What you can do',
      body: 'Change the details, record that we now hold the item, or ask to give it back. Giving it back needs a second person to agree.',
    },
    {
      id: 'valuations',
      target: 'collateral-valuations',
      module: 'lending',
      title: 'Valuations',
      body: 'Each valuation is kept. For loan cover we use the quick sale value of the latest valuation that has one. If none has one, we use your estimate.',
    },
    {
      id: 'history',
      target: 'collateral-history',
      module: 'lending',
      title: 'History',
      body: 'Every change of who keeps the item, with the date and place.',
    },
  ],
};

export const CUSTOMER_TOURS: readonly Tour[] = [membersPage, newMemberPage, memberPage, collateralListPage, newCollateralPage, collateralItemPage];
