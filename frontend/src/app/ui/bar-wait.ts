/**
 * How long a main button that has just taken the place of another takes no press, in milliseconds (issue #1506, ADR-229 point 8). A
 * file of its own so the unit tests, which press at once, can leave it out (src/test-utils/no-bar-wait.ts).
 */
export const BAR_WAIT: number = 600;
