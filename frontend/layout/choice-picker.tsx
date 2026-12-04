import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChoicePicker, type Choice } from '../src/app/ui/ChoicePicker';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page choice-picker.layout.test.ts lays out in a real browser (issue #1008): the shared picker of a list of data, with 300
// invented entries (some with long names), one with a hint line, a blank row and an error. ?font= scales the root font size.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const NAMES = ['Test Alpha Wholesale', 'test beta traders', 'Test Gamma Hardware and Building Supplies of the Eastern Region Limited'];
const OPTIONS: Choice[] = Array.from({ length: 300 }, (_, i) => ({
  value: `v${i}`,
  label: i < NAMES.length ? (NAMES[i] as string) : `Test Entry ${String(i).padStart(3, '0')}`,
  hint: i === 0 ? 'Main supplier, Test Town' : undefined,
}));

function Page() {
  const [value, setValue] = useState('');
  const [behind, setBehind] = useState(0);
  return (
    <main className="stack" style={{ padding: 16 }}>
      <button type="button" id="behind" onClick={() => setBehind(behind + 1)}>Behind {behind}</button>
      <ChoicePicker id="lay-pick" label="Supplier" noun={{ one: 'supplier', many: 'suppliers' }} options={OPTIONS} value={value} onChange={setValue} blank="Every supplier" required error={value === '' ? 'Choose a supplier.' : undefined} />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Page />);
