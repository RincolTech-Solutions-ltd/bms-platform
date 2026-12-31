// Each record is a page of its own (ADR-239, issue #1563). The router keeps a page drawn when only the id in its address changes, so a
// form opened on one loan stayed open, with its amount, over the next. This is the router's one rule (`defaultRemountDeps` in
// router.tsx) for when a page is drawn anew: when an id in the path of its address changes, or the record its query names, below. Any
// other change of the query (days, filters, a place in a list) leaves the page as it is.

/** The pages whose form is about a record named in the query, and the names that say which. Each is read by the route's validateSearch. */
export const RECORD_IN_QUERY: Record<string, readonly string[]> = {
  '/staff/lending/applications/new': ['memberId', 'requestId'],
  '/staff/lending/collateral/new': ['memberId'],
  '/staff/lending/members/new': ['requestId'],
  '/staff/retail/advances/repay': ['advance'],
  '/staff/retail/expenses/new': ['edit'],
  '/staff/retail/restock': ['again', 'edit'],
  '/staff/retail/supplier-credits/new': ['bill'],
  '/staff/retail/supplier-payments/new': ['supplier'],
  '/staff/setup/imports': ['run'],
};

/** What a page is about. The router draws it anew when this changes, and only then. */
export function recordOf({ routeId, params, search }: { routeId: string; params: object; search: object }): { params: object; query: unknown[] } {
  const asked = search as Record<string, unknown>;
  return { params, query: (RECORD_IN_QUERY[routeId] ?? []).map((name) => asked[name] ?? null) };
}
