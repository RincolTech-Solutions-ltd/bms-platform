package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AiGateway.Reason;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.kernel.BusinessClock;
import java.util.LinkedHashMap;
import java.util.Map;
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
 * {@value #THRESHOLD} of them in a row, over every business, the operators' Telegram chat is told once a day per reason
 * until a call is answered. A timeout or an outage neither counts nor clears the count: the breaker is for those. The same
 * state is in the {@code info} endpoint of the management port, under {@code assistant}.
 *
 * <p>The count is the process's own and starts again at a restart. The outbox's key keeps the notice to one a day whatever
 * the restarts. It carries a day and a closed reason, never a business, a request or the provider's words.
 */
@Component
class AiFailureAlert implements InfoContributor {

    static final int THRESHOLD = 3;

    static final String TEMPLATE = "ai.provider_alert";

    private static final Logger log = LoggerFactory.getLogger(AiFailureAlert.class);

    private final Outbox outbox;
    private final BusinessClock clock;
    private final TransactionTemplate tx;

    private int inARow;
    private Reason last;

    AiFailureAlert(Outbox outbox, BusinessClock clock, PlatformTransactionManager transactions) {
        this.outbox = outbox;
        this.clock = clock;
        this.tx = new TransactionTemplate(transactions);
    }

    synchronized void answered() {
        inARow = 0;
        last = null;
    }

    /** Counts a failure and tells the operators when it is one too many. Call it outside a transaction; never throws. */
    void failed(Reason reason) {
        if (!reason.rejected() && reason != Reason.CUT_SHORT) {
            return;
        }
        synchronized (this) {
            last = reason;
            if (++inARow < THRESHOLD) {
                return;
            }
        }
        String day = clock.today(BusinessClock.DEFAULT_ZONE).toString();
        log.error("ai assistant failing on every call reason={}", reason.code());
        try {
            tx.executeWithoutResult(s -> outbox.enqueue(new Outbox.Message(
                    Outbox.TELEGRAM,
                    Outbox.OPERATOR_CHAT,
                    TEMPLATE,
                    Map.of("day", day, "reason", reason.code()),
                    TEMPLATE + ":" + reason.code() + ":" + day)));
        } catch (RuntimeException e) {
            log.warn("ai failure alert not queued: {}", e.getClass().getSimpleName());
        }
    }

    @Override
    public synchronized void contribute(Info.Builder builder) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("failing", inARow >= THRESHOLD);
        state.put("failures_in_a_row", inARow);
        if (last != null) {
            state.put("reason", last.code());
        }
        builder.withDetail("assistant", state);
    }
}
