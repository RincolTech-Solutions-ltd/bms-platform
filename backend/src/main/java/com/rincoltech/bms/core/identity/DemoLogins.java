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
     * Makes the one demo login what the seed says, keeping its {@code users} row from one night to the next (the platform's AI
     * ledgers name it, so the reset never deletes it): the active staff user with the prepared email, this name, the prepared
     * password, no second factor, no lock, and the {@link #ROLE} role for every branch. Any other staff user of the demo
     * business (one whose email the host changed) is deactivated and keeps no role. Returns the login's id.
     *
     * @throws IllegalStateException when the bound business is not the demo business
     */
    UUID ensure(Prepared login, String fullName);
}
