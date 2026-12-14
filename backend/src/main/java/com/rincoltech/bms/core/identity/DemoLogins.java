package com.rincoltech.bms.core.identity;

import java.util.UUID;

/**
 * The one shared sign-in of the demo business (issue #1106, ADR-163 decision 2), for its nightly seed. Runs in the caller's
 * transaction, bound to the demo business; refused for any other business.
 */
public interface DemoLogins {

    /** The role the demo login holds, for every branch: a shop owner's day-to-day work, nothing that sets the business up. */
    String ROLE = "demo_shop";

    /**
     * Checks and hashes the password, outside any transaction (a hash never holds a database connection, ADR-059).
     *
     * @throws IllegalArgumentException when the password is too weak for a staff sign-in
     */
    Prepared prepare(String email, String password);

    /** A checked password, hashed with argon2id as every staff password. */
    record Prepared(String email, String passwordHash) {

        @Override
        public String toString() {
            return "Prepared[email=" + email + "]";
        }
    }

    /**
     * Creates the active staff user with the prepared email and password, this name and the {@link #ROLE} role for every
     * branch, with no second factor. Returns its id.
     *
     * @throws IllegalStateException when the bound business is not the demo business
     */
    UUID create(Prepared login, String fullName);
}
