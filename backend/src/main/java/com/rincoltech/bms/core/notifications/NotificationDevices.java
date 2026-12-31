package com.rincoltech.bms.core.notifications;

import java.util.UUID;

/**
 * The devices a person gets notifications on, for the module that ends their sessions (ADR-050 decision 12c, issue #1792).
 * Runs in the caller's transaction, which must exist, be bound to the tenant and hold the lock on the person's row.
 */
public interface NotificationDevices {

    /**
     * Ends notifications on every device of the person, as when a phone is lost, and keeps them off there until a person turns
     * them on with a tap on that device: signing in again does not. Audited when there was such a device.
     *
     * @param cause why, for the audit row: the reason the sessions ended with
     */
    void stopAll(UUID userId, String cause);
}
