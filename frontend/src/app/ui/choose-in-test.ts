import { fireEvent, screen, within } from '@testing-library/react';

// For DOM tests of a screen with a ChoicePicker (issue #1008): open the picker named `label` and pick the entry named `option`,
// as a person does. The entries are in the open screen's list.
export function choose(label: string | RegExp, option: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
}

/** The names of the entries of the open picker, in order. */
export const entries = () => within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent ?? '');
