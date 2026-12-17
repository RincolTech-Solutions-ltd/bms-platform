// Types of what the tests import from the recorder (issue #1098, ADR-162, ADR-183); the recorder itself is plain JavaScript run by
// Node.
export declare const W: number;
export declare const H: number;
export declare const SCALE: number;
export declare const LEAD: number;
export declare const TAIL: number;
export declare const UNSAID: RegExp;
export declare const VOICE: { engine: string; voice: string; speed: number; files: { name: string; url: string; sha256: string }[] };
export declare function sentences(text: string): string[];
export declare function vttTime(t: number): string;
export declare function vtt(cues: { text: string; start: number; end: number }[]): string;
export declare function stepLength(voiceSeconds: number): number;
export declare function timeline(
  frames: { ts: number; file: string }[],
  pauses: { from: number; to: number }[],
  t0: number,
  total: number,
): { file: string; start: number; seconds: number }[];
export declare function problemsOf(script: { article?: string; title?: string; start?: string; steps?: { caption?: string; say?: string; run?: unknown }[] }): string[];
export declare const BUSINESS: Record<string, string>;
