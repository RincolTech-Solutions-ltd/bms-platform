// Types of what the tests import from the walkthrough test runner (walkthrough suite, issue #1198, ADR-185); the runner itself is
// plain JavaScript run by Node.
export declare const STAGING_TENANTS: string[];
export declare function stagingUrl(tenant: string): string;
export declare function secretNames(tenant: string): { login: string; password: string };
export declare function runMark(now?: Date, random?: () => number): string;
export declare function summary(
  results: { id: string; where: string; result: 'passed' | 'failed' | 'skipped'; step?: string; error?: string; reason?: string }[],
  options?: { target?: string; url?: string },
): string;
export declare function closeTour(page: unknown, tenant: string): Promise<void>;
export declare function errorText(e: unknown): string;
