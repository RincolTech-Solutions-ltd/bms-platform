package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AiGateway.Reason;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.DayWords;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.actuate.info.Info;
import org.springframework.boot.actuate.info.InfoContributor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Says loudly that the assistant is failing (issue #1363, ADR-209). A request the provider turns down, a rejected key and an
 * answer cut short at the token limit do not mend themselves and every screen quietly shows its automatic text, so after
 * {@value #THRESHOLD} of them in a row for one purpose, over every business, the operators' Telegram chat is told once a day
 * per reason until a call of that purpose is answered. Each purpose has its own count, so one use that always fails is
 * noticed while the others are answered. A timeout or an outage neither counts nor clears the count: the breaker is for
 * those. The same state is in the {@code info} endpoint of the management port, under {@code assistant}.
 *
 * <p>The count is the process's own and starts again at a restart. The outbox's key keeps the notice to one a day whatever
 * the restarts. It carries a day, the purpose and a closed reason, never a business, a request or the provider's words.
 */
@Component
class AiFailureAlert implements InfoContributor {

    static final int THRESHOLD = 3;

    static final String TEMPLATE = "ai.provider_alert";

    static final String REFUSED_TEMPLATE = "ai.refused_alert";

    private static final Logger log = LoggerFactory.getLogger(AiFailureAlert.class);

    private final Outbox outbox;
    private final BusinessClock clock;
    private final TransactionTemplate tx;

    private record Failing(int inARow, Reason last) {}

    private record Refused(int inARow, String rule) {}

    /** The failures in a row by purpose: a handful of words fixed in the code. */
    private final Map<String, Failing> byPurpose = new TreeMap<>();

    /** The requests in a row that a use's own check refused, by purpose: an answered call does not clear it. */
    private final Map<String, Refused> refused = new TreeMap<>();

    AiFailureAlert(Outbox outbox, BusinessClock clock, PlatformTransactionManager transactions) {
        this.outbox = outbox;
        this.clock = clock;
        this.tx = new TransactionTemplate(transactions);
    }

    /**
     * What a use's own check made of an answer (issue #1371, ADR-211): a rule counts one more request refused in a row, null clears
     * the count. At {@value #THRESHOLD} in a row, over every business, the operators are told, once a day for each use. Call
     * it outside a transaction; never throws.
     */
    void checked(String purpose, String rule) {
        synchronized (this) {
            if (rule == null) {
                refused.remove(purpose);
                return;
            }
            Refused before = refused.get(purpose);
            Refused now = new Refused(before == null ? 1 : before.inARow() + 1, rule);
            refused.put(purpose, now);
            if (now.inARow() < THRESHOLD) {
                return;
            }
        }
        LocalDate day = clock.today(BusinessClock.DEFAULT_ZONE);
        log.error("ai assistant answers refused again and again purpose={} rule={}", purpose, rule);
        tell(
                REFUSED_TEMPLATE,
                Map.of("day", DayWords.of(day), "purpose", purpose, "rule", rule),
                REFUSED_TEMPLATE + ":" + purpose + ":" + day);
    }

    private void tell(String template, Map<String, String> params, String key) {
        try {
            tx.executeWithoutResult(s ->
                    outbox.enqueue(new Outbox.Message(Outbox.TELEGRAM, Outbox.OPERATOR_CHAT, template, params, key)));
        } catch (RuntimeException e) {
            log.warn("ai failure alert not queued: {}", e.getClass().getSimpleName());
        }
    }

    synchronized void answered(String purpose) {
        byPurpose.remove(purpose);
    }

    /** Counts a failure and tells the operators when it is one too many. Call it outside a transaction; never throws. */
    void failed(String purpose, Reason reason) {
        if (!reason.rejected() && reason != Reason.CUT_SHORT) {
            return;
        }
        synchronized (this) {
            Failing before = byPurpose.get(purpose);
            Failing now = new Failing(before == null ? 1 : before.inARow() + 1, reason);
            byPurpose.put(purpose, now);
            if (now.inARow() < THRESHOLD) {
                return;
            }
        }
        LocalDate day = clock.today(BusinessClock.DEFAULT_ZONE);
        log.error("ai assistant failing on every call purpose={} reason={}", purpose, reason.code());
        tell(
                TEMPLATE,
                Map.of("day", DayWords.of(day), "purpose", purpose, "reason", reason.code()),
                TEMPLATE + ":" + reason.code() + ":" + day);
    }

    @Override
    public synchronized void contribute(Info.Builder builder) {
        Map<String, Object> state = new LinkedHashMap<>();
        Map<String, String> uses = new TreeMap<>();
        byPurpose.forEach((purpose, f) -> {
            if (f.inARow() >= THRESHOLD) {
                uses.put(purpose, f.last().code());
            }
        });
        Map<String, String> refusals = new TreeMap<>();
        refused.forEach((purpose, r) -> {
            if (r.inARow() >= THRESHOLD) {
                refusals.put(purpose, r.rule());
            }
        });
        state.put("failing", !uses.isEmpty() || !refusals.isEmpty());
        state.put("uses", uses);
        state.put("refused", refusals);
        builder.withDetail("assistant", state);
    }
}
