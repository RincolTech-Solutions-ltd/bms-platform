import { useSyncExternalStore } from 'react';

// The place for a list's Export in the one-row top bar of a phone (ADR-216), beside the account button. The bar and the page are drawn
// apart, so the bar's element is kept here, and ExportButton puts itself there while there is one.

let slot: HTMLElement | null = null;
const heard = new Set<() => void>();
const setSlot = (el: HTMLElement | null) => {
  slot = el;
  heard.forEach((tell) => tell());
};
const subscribe = (tell: () => void) => {
  heard.add(tell);
  return () => heard.delete(tell);
};

export const BarToolsSlot = () => <span className="report-tools" ref={setSlot} />;

export const useBarTools = (): HTMLElement | null => useSyncExternalStore(subscribe, () => slot, () => null);
