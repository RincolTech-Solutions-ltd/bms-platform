// Types of what the tests import from the help videos' release script (issue #1105); the script itself is plain JavaScript.
export declare function files(entries: Record<string, { version: string; sha256?: Record<string, string> }>): { id: string; kind: string; local: string; asset: string; sha256: string | undefined }[];
