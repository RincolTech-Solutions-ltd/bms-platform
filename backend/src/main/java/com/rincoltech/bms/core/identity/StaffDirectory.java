package com.rincoltech.bms.core.identity;

import java.util.Set;
import java.util.UUID;

/**
 * Whether a staff user of the current tenant can act in a branch, for a module that assigns work
 * to a person (FR-CLN-01: a loan's responsible officer), and which staff users are the platform's own. Runs in the caller's transaction, which
 * must already be bound to the tenant.
 */
public interface StaffDirectory {

    /**
     * True when the user is an active staff user whose active role assignments grant
     * {@code permission} in {@code branchId} (chapter 8 section 8.3.1).
     */
    boolean mayAct(UUID userId, String permission, UUID branchId);

    /**
     * The staff users of the tenant who are the platform's own people, there to set the business up: their sign-in email is a
     * platform operator's (issue #1377). A note about how the business's loan officers do leaves them out. One of ours who signs
     * in with an email that is no operator's is not recognised.
     */
    Set<UUID> platformStaff();
}
