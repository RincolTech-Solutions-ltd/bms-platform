// Types of the made-up product pictures (walkthrough suite slice 1, issue #1198); the drawings themselves are plain JavaScript, so
// Node runs them in the video scripts and the retail mock draws its seed's photos with them.
export declare const FILLS: Record<string, string>;
export declare const KINDS: string[];
export declare function pictureSvg(kind: string, colour?: string): string;
export declare function pngOf(svg: string): Promise<string>;
