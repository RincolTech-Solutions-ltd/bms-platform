// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Consistent names while a category or item is named (issue #1207, ADR-186, FR-RET-130, FR-AIA-12): the free checks on the phone
// at once, the server (and maybe the AI assistant) only when they find nothing and the typing has stopped, every suggestion a
// chip to tap. The server is a stand-in here, so nothing reaches a model. Every name is fabricated.

vi.setConfig({ testTimeout: 20000 });

const suggest = vi.fn();

vi.mock('../../../api/naming', async (original) => {
  const real = await original<typeof import('../../../api/naming')>();
  return { ...real, naming: { ...real.naming, suggest: (...a: unknown[]) => suggest(...a) } };
});

const { NamingHints, NAMING_DELAY_MS } = await import('./naming-hints');

afterEach(() => {
  cleanup();
  suggest.mockReset();
});

function wrap(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

const HOTPLATE = { id: '00000000-0000-4000-8000-0000000c1201', name: 'Hotplate', active: true };

describe('naming suggestions (FR-RET-130)', () => {
  it('offers an existing category spelt another way at once, and asks nobody', async () => {
    const onUseExisting = vi.fn();
    render(wrap(<NamingHints id="n" kind="category" name="HOTPLATES" canAsk existing={[HOTPLATE]} onUseName={vi.fn()} onUseExisting={onUseExisting} />));
    expect(screen.getByText('Hotplate already exists.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(onUseExisting).toHaveBeenCalledWith(HOTPLATE.id);
    // The tidied name is offered too, and never put in the field by itself.
    expect(screen.getByRole('button', { name: "Use 'Hotplates'" })).toBeTruthy();
    await new Promise((r) => setTimeout(r, NAMING_DELAY_MS + 200));
    expect(suggest).not.toHaveBeenCalled();
  });

  it('puts a tidy name in the field only on a tap', () => {
    const onUseName = vi.fn();
    render(wrap(<NamingHints id="n" kind="item" name="SOLAR BULB 5 Wts" canAsk onUseName={onUseName} />));
    expect(onUseName).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: "Use 'Solar Bulb 5 W'" }));
    expect(onUseName).toHaveBeenCalledWith('Solar Bulb 5 W');
  });

  it('asks the server once, after the typing stops, and shows the AI suggestions as chips', async () => {
    suggest.mockResolvedValue({
      checks: [],
      ai: [
        { type: 'parent', text: 'Panda Blender looks like an item. Use the group Blenders?', value: 'Blenders' },
        { type: 'group', text: 'Kettles', value: 'Kettles' },
      ],
      ai_status: 'answered',
    });
    const onUseName = vi.fn();
    const ui = (name: string) => wrap(<NamingHints id="n" kind="category" name={name} canAsk existing={[HOTPLATE]} onUseName={onUseName} />);
    const view = render(ui('Pan'));
    view.rerender(ui('Panda'));
    view.rerender(ui('Panda Blender'));
    expect(suggest).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: "Use 'Blenders'" }, { timeout: NAMING_DELAY_MS + 3000 }));
    expect(onUseName).toHaveBeenCalledWith('Blenders');
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest).toHaveBeenCalledWith('category', 'Panda Blender');
    expect(screen.getAllByText('AI suggestion').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Kettles' }));
    expect(onUseName).toHaveBeenCalledWith('Kettles');
  });

  it('offers the unit and category the server suggests for an item, each on a tap', async () => {
    suggest.mockResolvedValue({
      checks: [],
      ai: [
        { type: 'unit', text: 'Counted in Piece', existing_id: 'u1' },
        { type: 'category', text: 'In Kettles', existing_id: 'c2' },
      ],
      ai_status: 'cached',
    });
    const onUseUnit = vi.fn();
    const onUseCategory = vi.fn();
    render(wrap(<NamingHints id="n" kind="item" name="Ramtons Kettle 1.7 L" canAsk onUseName={vi.fn()} onUseUnit={onUseUnit} onUseCategory={onUseCategory} />));
    fireEvent.click(await screen.findByRole('button', { name: 'Counted in Piece' }, { timeout: NAMING_DELAY_MS + 3000 }));
    fireEvent.click(screen.getByRole('button', { name: 'In Kettles' }));
    expect(onUseUnit).toHaveBeenCalledWith('u1');
    expect(onUseCategory).toHaveBeenCalledWith('c2');
  });

  it('waits for a second word before asking about an item', async () => {
    suggest.mockResolvedValue({ checks: [], ai: [], ai_status: 'answered' });
    const ui = (name: string) => wrap(<NamingHints id="n" kind="item" name={name} canAsk onUseName={vi.fn()} />);
    const view = render(ui('Mukwano'));
    await new Promise((r) => setTimeout(r, NAMING_DELAY_MS + 200));
    expect(suggest).not.toHaveBeenCalled();
    view.rerender(ui('Mukwano Cooking Oil'));
    await waitFor(() => expect(suggest).toHaveBeenCalledWith('item', 'Mukwano Cooking Oil'), { timeout: NAMING_DELAY_MS + 3000 });
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('says nothing and asks nobody without the permission, or when the server has nothing', async () => {
    const { container } = render(wrap(<NamingHints id="n" kind="category" name="Irons And Steamers" canAsk={false} onUseName={vi.fn()} />));
    await new Promise((r) => setTimeout(r, NAMING_DELAY_MS + 200));
    expect(suggest).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');

    cleanup();
    suggest.mockResolvedValue({ checks: [], ai: [], ai_status: 'off' });
    const other = render(wrap(<NamingHints id="n" kind="category" name="Irons And Steamers" canAsk onUseName={vi.fn()} />));
    await waitFor(() => expect(suggest).toHaveBeenCalledTimes(1), { timeout: NAMING_DELAY_MS + 3000 });
    expect(other.container.textContent).toBe('');
  });
});
