// Types of what the tests import from the recorder (issue #1098, ADR-162, ADR-183, ADR-252); the recorder itself is plain JavaScript
// run by Node.
export declare const W: number;
export declare const H: number;
export declare const SCALE: number;
export declare const LEAD: number;
export declare const TAIL: number;
export declare const GAP: number;
export declare const SPREAD: number;
export declare const FASTEST: number;
export declare const OPENING: number;
export declare const CLOSING: number;
export declare const LONGEST_WAIT: number;
export declare const UNSAID: RegExp;
export declare const VOICE: { engine: string; voice: string; speed: number; files: { name: string; url: string; sha256: string }[] };
export declare function sentences(text: string): string[];
export declare function vttTime(t: number): string;
export declare function vtt(cues: { text: string; start: number; end: number }[]): string;
export declare function articleTitle(id: string): string;
export declare function stepLength(lengths: number[]): number;
export declare function pace(recorded: number, lengths: number[], last?: boolean): { length: number; starts: number[]; speed: number };
export declare function tooFast(steps: { caption: string }[], marks: { start: number; end: number }[], lengths: number[][]): string[];
interface Frame { file: string; start: number; seconds: number }
interface Mark { start: number; end: number }
export declare function retime(frames: Frame[], from: Mark[], to: Mark[]): Frame[];
export declare function spans(said: { at: number; kind: string; what: string }[], end: number): { from: number; to: number; kind: string; what: string }[];
export declare function timeline(
  frames: { ts: number; file: string }[],
  pauses: { from: number; to: number }[],
  t0: number,
  total: number,
  waits?: { from: number; to: number }[],
): Frame[];
export declare function problemsOf(script: { article?: string; title?: string; outcome?: string; start?: string; steps?: { caption?: string; say?: string; run?: unknown }[] }): string[];
export declare const BUSINESS: Record<string, string>;
