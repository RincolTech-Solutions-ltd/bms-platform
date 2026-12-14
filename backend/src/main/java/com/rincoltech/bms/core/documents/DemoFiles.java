package com.rincoltech.bms.core.documents;

/**
 * The files of the demo business (issue #1106, ADR-163): its nightly reset deletes them all, so nothing a visitor of the
 * public demo login made stays in object storage. Bound to the business by the thread (the reset's {@code TenantJobs}),
 * never by an argument.
 */
public interface DemoFiles {

    /**
     * Deletes every object under the bound business's prefix {@code tenants/<id>/}, outside any transaction, after checking
     * in a short transaction of its own that the business is flagged {@code tenants.is_demo}. Returns the objects deleted.
     *
     * @throws IllegalStateException when no business is bound, the bound one is not the demo business, or a transaction is
     *     open
     */
    int deleteAll();
}
