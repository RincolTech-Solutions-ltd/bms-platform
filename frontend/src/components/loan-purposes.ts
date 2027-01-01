// JUSTIFICATION-A3: the public page (issue #1823) opens on a slow phone with no sign-in, so it takes this list without the staff screens.

/** What a loan may be for, as the server knows it (`purpose_category`). */
export const PURPOSES = [
  { value: 'business', label: 'Business' },
  { value: 'agriculture', label: 'Farming' },
  { value: 'school_fees', label: 'School fees' },
  { value: 'medical', label: 'Medical' },
  { value: 'household', label: 'Household' },
  { value: 'construction', label: 'Building' },
  { value: 'other', label: 'Other' },
] as const;
