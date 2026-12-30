// Types of what the tests import from the picture round the app (issue #1773, ADR-252); it is plain JavaScript run by Node.
export declare const BLUE: string;
export declare const INK: string;
export declare const APP: { w: number; h: number };
export declare const CANVAS: { w: number; h: number; band: number };
export declare const CAPTION_MAX: number;
export declare const OUTCOME_MAX: number;
export declare function pictureFilter(of: { marks: { start: number; end: number }[]; total: number; opening: number; closing: number; first: number }): { filter: string[]; length: number };
