import { fireEvent, screen, within } from '@testing-library/react';

// For tests: chooses days on the days button (PeriodButton), as a person does.

const button = (label: string) => screen.getAllByRole('button', { name: new RegExp(`^${label}: `) })[0] as HTMLElement;

/** Opens the days button and takes one of its choices, "This week" say. */
export function takeDays(choice: string, label = 'Days'): void {
  fireEvent.click(button(label));
  fireEvent.click(within(screen.getByRole('dialog', { name: label })).getByRole('button', { name: choice }));
}

/** Opens the two dates of any other days and gives their sheet. */
export function otherDays(label = 'Days'): HTMLElement {
  fireEvent.click(button(label));
  fireEvent.click(within(screen.getByRole('dialog', { name: label })).getByRole('button', { name: /^More choices/ }));
  return screen.getByRole('dialog', { name: 'Choose the days' });
}
