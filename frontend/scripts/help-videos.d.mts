// Types of what the tests import from the help videos' release script (issue #1105); the script itself is plain JavaScript.
export declare function files(entries: Record<string, { version: string; sha256?: Record<string, string> }>): { id: string; kind: string; local: string; asset: string; sha256: string | undefined }[];

/** Tries every file, then again only those whose problem another try can help, after each pause; answers the problems that stayed. */
export function inRounds<T extends { asset: string }>(list: T[], tryOne: (file: T) => Promise<{ text: string; again?: boolean } | undefined>, pauses?: number[]): Promise<string[]>;
