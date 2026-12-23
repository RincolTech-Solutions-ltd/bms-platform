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

/** An Export of the page on screen. A page with two (Stock health, and its Damage and use) has one icon in the bar, which asks which list. */
export interface BarExport { name: () => string; about: () => string; open: () => void }
let exportsNow: readonly BarExport[] = [];
/** Takes its place among the page's Exports; the first one draws the icon. Gives back how to leave. */
export function addExport(e: BarExport): () => void {
  exportsNow = [...exportsNow, e];
  heard.forEach((tell) => tell());
  return () => {
    exportsNow = exportsNow.filter((x) => x !== e);
    heard.forEach((tell) => tell());
  };
}
export const useBarExports = (): readonly BarExport[] => useSyncExternalStore(subscribe, () => exportsNow, () => exportsNow);

export const BarToolsSlot = () => <span className="report-tools" ref={setSlot} />;

export const useBarTools = (): HTMLElement | null => useSyncExternalStore(subscribe, () => slot, () => null);
