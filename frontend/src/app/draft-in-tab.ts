/** A form of this tab holds typed changes, though it is not on the screen (areas/staff/retail/idempotency.ts keeps the mark). */
export function draftInTab(): boolean {
  try {
    return Object.keys(sessionStorage).some((key) => key.startsWith('retail-draft-busy:') && sessionStorage.getItem(key) === '1');
  } catch {
    return false;
  }
}
