// Types of what the tests import from the help videos' release script (issue #1105); the script itself is plain JavaScript.
export declare function files(entries: Record<string, { version: string; sha256?: Record<string, string> }>): { id: string; kind: string; local: string; asset: string; sha256: string | undefined }[];

/**
 * Tries every file, then again after each pause only those whose problem another try can help, within a time for each request and one
 * for all files, in milliseconds; answers the problems that stayed.
 */
export function inRounds<T extends { asset: string }>(
  list: T[],
  tryOne: (file: T, signal: AbortSignal) => Promise<{ text: string; again?: boolean } | undefined>,
  limits?: { request: number; pauses: number[]; all: number },
): Promise<string[]>;
