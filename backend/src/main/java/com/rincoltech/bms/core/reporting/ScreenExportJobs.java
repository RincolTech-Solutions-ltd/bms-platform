package com.rincoltech.bms.core.reporting;

import java.util.Optional;
import java.util.UUID;

/**
 * A screen's Export asked for by a job rather than a signed-in person (issue #1331, ADR-205): the owner's reply "excel" or
 * "pdf" to the evening WhatsApp message. The caller has already decided who it acts for and frozen what they may see into
 * {@code prepared}, exactly as {@link ReportDefinition#prepare} does in a request; the run is the report engine's own, audited
 * for {@code requester} by the system, with the same masked parameters a request stores. Everything runs bound to the
 * business: {@link #queue} in the caller's transaction, which must exist; the reads in the caller's or a short one of their
 * own, the file's bytes outside any.
 */
public interface ScreenExportJobs {

    /**
     * Queues the Export {@code exportKey} as {@code format} ({@code xlsx} or {@code pdf}) for {@code requester}; an identical
     * one of theirs still queued or running is returned instead. The runner is woken once the caller commits. Returns the
     * run's id. Refuses (an {@link IllegalArgumentException}) a key that is not a screen's Export offered in the business, or
     * a format it does not offer.
     */
    UUID queue(String exportKey, String format, ReportDefinition.Prepared prepared, UUID requester);

    /**
     * Where the run stands: {@code queued}, {@code running}, {@code ready}, {@code failed}, {@code cancelled} or
     * {@code expired} (ready once, its file since deleted or past its expiry); empty when there is no such run.
     */
    Optional<String> state(UUID runId);

    /** Whether the run is ready, has not expired and its file is at most {@code maxBytes}, without reading the file. */
    boolean fits(UUID runId, long maxBytes);

    /**
     * The file of a ready run that has not expired, named as the Export names it (ADR-196 decision 3), when it is at most
     * {@code maxBytes}; else empty.
     */
    Optional<File> file(UUID runId, long maxBytes);

    /** A run's file. */
    record File(String name, String contentType, byte[] bytes) {}
}
