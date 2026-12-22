package com.rincoltech.bms.lending.watch.internal;

import com.rincoltech.bms.core.ai.AiGateway;
import com.rincoltech.bms.core.ai.AiGateway.AiResult;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.CheckedCall;
import com.rincoltech.bms.core.ai.RemakeWait;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The weekly note for the bound business (ADR-193 decision 4): once a week, over every branch, the top three findings
 * written in plain words by the AI assistant through the ADR-037 gate (purpose {@code loan_watch}, at most
 * {@link WatchWriter#CALLS_PER_DAY} calls a day, counted with the reservation). It runs outside a transaction, since the
 * gateway opens its own; the checks run in a short read-only one before it.
 *
 * <p>Nothing is read or sent unless the assistant is on for the business. A refusal that sent nothing and cost nothing
 * (the switch, the operator's list, no provider, an open breaker, a request or key the provider turned down, our own
 * failure) stores nothing, so a later run tries
 * again; a paid call that gave no usable answer, a cap, or a week with nothing to say stores a row with no lines, so the
 * week is never paid for twice and the card shows the deterministic sentences.
 */
@Service
class WeeklyNotes {

    enum Outcome {
        OFF,
        EXISTS,
        STORED_MODEL,
        STORED_FACTS,
        NOT_STORED
    }

    private static final Set<AiGateway.Reason> STATE_REFUSALS = Set.of(
            AiGateway.Reason.NOT_ENABLED,
            AiGateway.Reason.NOT_ALLOWED,
            AiGateway.Reason.PROVIDER_OFF,
            AiGateway.Reason.BREAKER_OPEN,
            AiGateway.Reason.INTERNAL_ERROR,
            // The provider turned the request or the key down (issue #1363): nothing was answered or paid for.
            AiGateway.Reason.BAD_REQUEST,
            AiGateway.Reason.AUTH_ERROR);

    /** Reasons where a network call was made: only such a call may replace a note an earlier edition refused. */
    private static final Set<AiGateway.Reason> CALLED = Set.of(
            AiGateway.Reason.TIMEOUT,
            AiGateway.Reason.NETWORK,
            AiGateway.Reason.RATE_LIMITED,
            AiGateway.Reason.PROVIDER_ERROR,
            AiGateway.Reason.BAD_RESPONSE,
            AiGateway.Reason.CUT_SHORT);

    private static final Logger log = LoggerFactory.getLogger(WeeklyNotes.class);

    private final RemakeWait remakes = new RemakeWait();

    private final AiSettings settings;
    private final AiGateway gateway;
    private final WatchService watch;
    private final WatchNotes notes;
    private final BusinessClock clock;
    private final TransactionTemplate readOnly;

    WeeklyNotes(
            AiSettings settings,
            AiGateway gateway,
            WatchService watch,
            WatchNotes notes,
            BusinessClock clock,
            PlatformTransactionManager transactions) {
        this.settings = settings;
        this.gateway = gateway;
        this.watch = watch;
        this.notes = notes;
        this.clock = clock;
        this.readOnly = new TransactionTemplate(transactions);
        this.readOnly.setReadOnly(true);
    }

    /** Makes and stores this week's note for the bound business, once. Call outside a transaction. */
    Outcome generate() {
        // The cheap read first: this runs for every lending business on every tick.
        if (!settings.active()) {
            return Outcome.OFF;
        }
        WatchScope s = readOnly.execute(st -> watch.scope(null));
        LocalDate week = WatchService.weekOf(s.today());
        if (notes.exists(week)) {
            return Outcome.EXISTS;
        }
        if (remakes.waiting(week, clock.now())) {
            return Outcome.NOT_STORED;
        }
        List<Finding> ranked = readOnly.execute(st -> watch.findings(s));
        if (ranked.isEmpty()) {
            if (!notes.insertOnce(week, "facts", "nothing_found", List.of(), Map.of(), clock.now(), null)) {
                return notRemade(week, "nothing_found");
            }
            return Outcome.STORED_FACTS;
        }
        WatchWriter.Coded coded = WatchWriter.code(ranked.subList(0, Math.min(WatchWriter.TOP, ranked.size())));
        CheckedCall.Asked<List<WatchWriter.Line>> asked = CheckedCall.ask(
                gateway,
                WatchWriter.PURPOSE,
                null,
                WatchWriter.request(coded),
                WatchWriter.CALLS_PER_DAY,
                text -> WatchWriter.check(text, coded));
        AiResult result = asked.result();
        if (result.callId() == null || (result.reason() != null && STATE_REFUSALS.contains(result.reason()))) {
            log.info("loan watch note not stored week={} reason={}", week, result.reason());
            return Outcome.NOT_STORED;
        }
        Optional<List<WatchWriter.Line>> lines = Optional.ofNullable(asked.value());
        boolean called = result.answered() || CALLED.contains(result.reason());
        String reason = lines.isPresent()
                ? null
                : result.answered() ? "validation" : result.reason().code();
        boolean stored = notes.insertOnce(
                week,
                lines.isPresent() ? "model" : "facts",
                reason,
                lines.orElse(List.of()),
                lines.isPresent() ? coded.codes() : Map.of(),
                clock.now(),
                called ? result.callId() : null);
        if (!stored && !called) {
            return notRemade(week, reason);
        }
        log.info(
                "loan watch note stored week={} source={} reason={}",
                week,
                lines.isPresent() ? "model" : "facts",
                reason);
        return lines.isPresent() ? Outcome.STORED_MODEL : Outcome.STORED_FACTS;
    }

    /** Nothing was asked, so the note an earlier edition left stays; the next runs do not try at once again (issue #1375). */
    private Outcome notRemade(LocalDate week, String reason) {
        remakes.start(week, clock.now());
        log.info("loan watch note not made again week={} reason={}", week, reason);
        return Outcome.NOT_STORED;
    }
}
