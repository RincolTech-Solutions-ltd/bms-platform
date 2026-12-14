// Types of what the tests import from the recorder (issue #1098, ADR-161); the recorder itself is plain JavaScript run by Node.
export declare const VOICE: { name: string; url: string; sha256: string; lengthScale: string };
export declare function sentences(text: string): string[];
export declare function vttTime(t: number): string;
export declare function vtt(cues: { text: string; start: number; end: number }[]): string;
export declare function sceneStarts(durations: number[], fade?: number): number[];
