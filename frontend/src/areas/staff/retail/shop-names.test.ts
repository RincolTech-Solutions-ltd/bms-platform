import { describe, expect, it } from 'vitest';
import { NAME_NEEDED, NAME_TOO_SHORT, NAME_TWICE, isActivationName, isPlaceholderName, nameProblems, namePlaceholder } from './shop-names';

// The right name for a new business's shops (issue #1153 slice 3, ADR-182). Fabricated names only.

describe('a shop name', () => {
  it.each(['Head Office', 'HQ', 'Shop', 'Shop 1', 'shop2', 'SHOP 12', 'Shop no. 3', 'Main', 'main shop', 'Branch', 'Branch 1', 'branch 7', 'Test', 'Default', 'New shop', '  new   SHOP '])(
    'refuses the placeholder %j in any case',
    (name) => {
      expect(isPlaceholderName(name)).toBe(true);
      expect(nameProblems([name])).toEqual([namePlaceholder(name)]);
    },
  );

  it.each(['Test Shop Kawempe', 'Mama Rose Spares', 'Shoprite Corner', 'Main Street Hardware', 'Branchline Motors', 'Test Kiosk 2'])('takes %j', (name) => {
    expect(nameProblems([name])).toEqual([null]);
  });

  it('needs a name, and at least 3 letters', () => {
    expect(nameProblems(['  '])).toEqual([NAME_NEEDED]);
    expect(nameProblems(['AB'])).toEqual([NAME_TOO_SHORT]);
    expect(nameProblems(['A1 22'])).toEqual([NAME_TOO_SHORT]);
    expect(nameProblems(['Abc'])).toEqual([null]);
  });

  it('refuses the same name twice on the form, whatever its case and spaces', () => {
    expect(nameProblems(['Test Shop Kawempe', 'test  shop kawempe', 'Test Shop Gulu'])).toEqual([NAME_TWICE, NAME_TWICE, null]);
  });

  it('knows the head office still has its activation name', () => {
    expect(isActivationName(' head  office ')).toBe(true);
    expect(isActivationName('Test Shop Kawempe')).toBe(false);
  });
});
