package com.rincoltech.bms.core.notifications;

/**
 * Whether the platform's configuration alone already refuses an email to an address (ADR-187): on staging, or wherever
 * {@code BMS_MAIL_ALLOWLIST} is set, an address that the list does not name is never sent to
 * ({@code not_on_staging_allowlist}, ADR-117). A module that writes a large or slow email (the weekly copy of a business's
 * workbook, ADR-074) asks first, so it records the real reason at once instead of learning it from the outbox a tick
 * later. The outbox still makes every other check when it sends (a suppressed address, the provider's answer).
 */
public interface EmailRefusals {

    /** The refusal code for {@code address}, a short code and never the address; null when it may be sent. */
    String configuredRefusal(String address);
}
