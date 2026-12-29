/**
 * A part of the app that a page can do without (the line about what is new, the page that asks to install), or null when its file did not
 * come: nothing is drawn then and the page that is there stays (review of #1632).
 */
export const optionalFile = <T>(file: Promise<T>): Promise<T | null> => file.catch(() => null);
