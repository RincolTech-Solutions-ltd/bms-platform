// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingBox, SettingRow } from './SettingRow';

// A setting as a plain row (issue #1412, ui-rules rule 64): the name, one line under it, then the control, and the row is its label.

afterEach(cleanup);

it('has the name first, its line under it and the tick at the end, and a tap on the words ticks it', () => {
  const onChange = vi.fn();
  render(<SettingRow title="Customer returns" hint="Take goods back." checked={false} onChange={onChange} />);
  const box = screen.getByRole('checkbox', { name: /^Customer returns\s*Take goods back\.$/ });
  const row = box.closest('label') as HTMLElement;
  expect([...row.children].map((e) => e.tagName)).toEqual(['SPAN', 'INPUT']);
  expect(row.querySelector('strong')?.textContent).toBe('Customer returns');
  fireEvent.click(screen.getByText('Take goods back.'));
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('is a rounded switch where it counts at once, said as on or off, and no switch while that is not known (issue #1795)', () => {
  const row = (props: object) => <SettingRow type="switch" title="Notifications on this device" hint="On or off." onChange={() => undefined} {...props} />;
  const { rerender } = render(row({ checked: true }));
  const box = screen.getByRole('switch', { name: /^Notifications on this device/ }) as HTMLInputElement;
  // A checkbox underneath: Tab reaches it, Space changes it, and a tap anywhere on the row does.
  expect([box.type, box.checked, box.className]).toEqual(['checkbox', true, 'switch']);
  rerender(row({ checked: false, unknown: true }));
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByText('Notifications on this device')).toBeTruthy();
});

it('is one choice of several with radio, under the name the choices share', () => {
  render(<><SettingRow type="radio" group="kind" title="Shops only" defaultChecked /><SettingRow type="radio" group="kind" title="Wholesale" /></>);
  fireEvent.click(screen.getByText('Wholesale'));
  expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).checked)).toEqual([false, true]);
});

it('says what is wrong with a box to the box itself, beside the line about it', () => {
  render(<SettingBox id="over" title="More than ordered, in percent" hint="0 means never." problem="From 0 to 100." defaultValue="200" />);
  const box = screen.getByRole('textbox', { name: 'More than ordered, in percent' });
  expect(box.getAttribute('aria-invalid')).toBe('true');
  expect((box.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent)).toEqual(['0 means never.', 'From 0 to 100.']);
});
