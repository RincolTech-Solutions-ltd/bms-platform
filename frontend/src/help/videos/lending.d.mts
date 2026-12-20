// Types of what the tests import from the lending helpers of the videos (walkthrough suite slice 3, issue #1197); the helpers
// themselves are plain JavaScript run by the walkthrough runner and the recorder.
/** The period a period of How my lending is doing is compared with, as the server's PerformanceService.before(): [from, to]. */
export declare function comparedWith(from: string, to: string): [string, string];
/** The rows of a level of the How my lending is doing drill, worked out from a book. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export declare function periodsOf(book: any, grain: string, from?: string, to?: string): { rows: { start: string; end: string }[] };
