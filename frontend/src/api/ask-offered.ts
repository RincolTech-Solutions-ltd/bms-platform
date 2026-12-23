/** Whether this phone has seen Ask your business offered (ADR-220): with no answer from the server it is all we know, and it holds nothing else. */
const OFFERED = 'bms.ask.offered';

export function askOffered(now?: boolean): boolean {
  try {
    if (now === true) localStorage.setItem(OFFERED, '1');
    if (now === false) localStorage.removeItem(OFFERED);
    return localStorage.getItem(OFFERED) === '1';
  } catch {
    return false;
  }
}
