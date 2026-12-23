package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AiNotice;
import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.AssistantQuestions;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.ai.internal.AiCallLog.Windows;
import com.rincoltech.bms.core.ai.internal.AssistantQuestionLog.Limits;
import com.rincoltech.bms.core.ai.internal.AssistantQuestionLog.Used;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * {@link AssistantQuestions}: the switches, the allowance and the limits of one question. The order is the order of cost: the
 * switches read nothing but settings, then one short transaction reserves the most a question can use, then each turn is screened,
 * held to the question's own limits and sent with no database connection held. Nothing the model or the person wrote is stored or
 * logged.
 */
@Service
class AssistantQuestionsService implements AssistantQuestions {

    /** The most one question may use, prompt cache included, and what it holds while it runs. */
    static final long TOKENS = 60_000;

    /** Of these, the most the model may write, thinking included: writing costs more than reading. */
    static final long WRITTEN = 12_000;

    /** The most one question may take, and one turn of it. */
    static final int SECONDS = 45;

    static final int TURN_SECONDS = 25;

    private static final Logger log = LoggerFactory.getLogger(AssistantQuestionsService.class);

    private final AssistantModel model;
    private final AskProperties ask;
    private final AiProperties ai;
    private final AiSettingsService settings;
    private final AiAllowList allowList;
    private final AssistantQuestionLog questions;
    private final AiFailureAlert failures;
    private final BusinessClock clock;
    private final CurrentTenant tenant;
    private final Set<UUID> offeredTo;
    /** Of its own: a provider that fails here never stops the other uses, nor they this one. */
    private final CircuitBreaker breaker;
    /** The refusal below is logged once, not at every look at the page. */
    private final java.util.concurrent.atomic.AtomicBoolean told = new java.util.concurrent.atomic.AtomicBoolean();

    AssistantQuestionsService(
            AssistantModel model,
            AskProperties ask,
            AiProperties ai,
            AiSettingsService settings,
            AiAllowList allowList,
            AssistantQuestionLog questions,
            AiFailureAlert failures,
            BusinessClock clock,
            CurrentTenant tenant,
            Environment environment) {
        if (ask.everybody() && !environment.acceptsProfiles(Profiles.of("dev", "test"))) {
            throw new IllegalStateException("BMS_ASK_TENANTS=* is only allowed in the dev and test profiles");
        }
        this.model = model;
        this.ask = ask;
        this.ai = ai;
        this.settings = settings;
        this.allowList = allowList;
        this.questions = questions;
        this.failures = failures;
        this.clock = clock;
        this.tenant = tenant;
        this.offeredTo = offered(ask.ids(), AiNotice.ASK_IN_FORCE);
        this.breaker = new CircuitBreaker(5, Duration.ofSeconds(60), clock::now);
    }

    /**
     * Until the product owner has approved the notice's words, one business may use it, the demo lender. A list of several is then
     * taken for a mistake and lets nobody in. The one that is named must also be marked in the database as made up ({@link
     * AssistantQuestionLog#madeUp}), so a wrong id switches nobody on.
     */
    static Set<UUID> offered(Set<UUID> ids, boolean noticeInForce) {
        if (!noticeInForce && ids.size() > 1) {
            log.error(
                    "BMS_ASK_TENANTS names {} businesses while the notice is not in force: nobody may ask", ids.size());
            return Set.of();
        }
        return ids;
    }

    private Windows windows(Instant now) {
        return AiGatewayService.windows(now, tenant.profile().timezone());
    }

    /** {@code off}, {@code unavailable} or null; reads no usage. */
    private String shut() {
        CurrentTenant.Profile profile = tenant.profile();
        if (!(ask.everybody() || offeredTo.contains(profile.id()))
                || !allowList.allows(profile)
                || !settings.effective().enabled()) {
            return "off";
        }
        if (!AiNotice.ASK_IN_FORCE && !questions.madeUp(profile.id())) {
            // Named in the setting, but its records may be real and its notice does not tell of this use yet.
            if (!told.getAndSet(true)) {
                log.error("BMS_ASK_TENANTS names a business not marked as made up: refused tenant={}", profile.id());
            }
            return "off";
        }
        return model.available() ? null : "unavailable";
    }

    @Override
    public String refusal() {
        String shut = shut();
        return shut != null ? shut : left() < 1 ? "daily_limit" : null;
    }

    @Override
    public int left() {
        Used used = questions.usedToday(windows(clock.now()));
        boolean room = used.tokens() + TOKENS <= ask.tenantDailyTokens()
                && used.costMicro() + mostCost() <= ask.tenantDailyCostMicro();
        return room ? Math.max(0, ask.questionsPerDay() - used.asked()) : 0;
    }

    @Override
    public int used() {
        return questions.usedToday(windows(clock.now())).asked();
    }

    private long mostCost() {
        // The dearest way to use it up: everything read is written to the prompt cache, and as much as may be is
        // written.
        return cost(new Usage(0, 0, (int) (TOKENS - WRITTEN), (int) WRITTEN));
    }

    /** Reading the prompt cache costs a tenth of the input price and writing it a quarter more, as the provider bills it. */
    long cost(Usage u) {
        return ai.costMicro(u.input() + (u.cacheRead() + 9L) / 10 + (u.cacheWrite() * 5L + 3) / 4, u.output());
    }

    @Override
    public Question open(UUID askedBy) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("AssistantQuestions.open must be called outside a transaction");
        }
        UUID id = UUID.randomUUID();
        String shut = shut();
        if (shut != null) {
            return new Open(id, shut);
        }
        Instant now = clock.now();
        boolean taken = questions.reserve(
                id,
                askedBy,
                model.model(),
                ai.priceCurrency(),
                now,
                windows(now),
                new Limits(
                        ask.questionsPerDay(),
                        ask.tenantDailyTokens(),
                        ask.tenantDailyCostMicro(),
                        ask.platformDailyTokens(),
                        ask.platformDailyCostMicro()),
                TOKENS,
                mostCost());
        return new Open(id, taken ? null : "daily_limit");
    }

    @Override
    public boolean wrong(UUID questionId, UUID askedBy) {
        boolean mine = questions.wrong(questionId, askedBy, clock.now());
        if (mine) {
            log.warn(
                    "ask answer marked wrong tenant={} question={}",
                    tenant.profile().id(),
                    questionId);
        }
        return mine;
    }

    private final class Open implements Question {

        private static final String PURPOSE = "ask";

        private final UUID id;
        private final String refused;
        private final Instant start = clock.now();
        private final long startNanos = System.nanoTime();
        private long tokens;
        private long written;
        private long cost;
        private int turns;
        private boolean closed;

        Open(UUID id, String refused) {
            this.id = id;
            this.refused = refused;
        }

        @Override
        public UUID id() {
            return id;
        }

        @Override
        public String refused() {
            return refused;
        }

        @Override
        public Reply turn(Request request) throws Stopped {
            if (refused != null || closed) {
                throw new IllegalStateException("the question is not open");
            }
            if (TransactionSynchronizationManager.isActualTransactionActive()) {
                throw new IllegalStateException("a turn must be made outside a transaction");
            }
            long left =
                    SECONDS - Duration.ofNanos(System.nanoTime() - startNanos).toSeconds();
            if (left < 2) {
                throw new Stopped("time");
            }
            // The next turn reads all of this again, so it must fit in what is left before it is sent.
            if (tokens + size(request) + request.maxTokens() > TOKENS || written + request.maxTokens() > WRITTEN) {
                throw new Stopped("tokens");
            }
            for (String text : request.texts()) {
                Optional<PromptScreen.Finding> found = PromptScreen.check(text);
                if (found.isPresent()) {
                    // The finding is a closed word; the text is never logged.
                    log.error("ask turn refused question={} finding={}", id, found.get());
                    throw new Stopped("input_refused");
                }
            }
            CircuitBreaker.Permit permit = breaker.tryAcquire().orElseThrow(() -> new Stopped("breaker_open"));
            turns++;
            boolean settled = false;
            try {
                Reply reply = model.turn(request, (int) Math.min(left, TURN_SECONDS));
                breaker.recordSuccess(permit);
                settled = true;
                failures.answered(PURPOSE);
                tokens += reply.usage().tokens();
                written += reply.usage().output();
                cost += cost(reply.usage());
                if (reply.cutShort()) {
                    failures.failed(PURPOSE, com.rincoltech.bms.core.ai.AiGateway.Reason.CUT_SHORT);
                    throw new Stopped("cut_short");
                }
                return reply;
            } catch (LlmException e) {
                if (e.kind().countsAgainstBreaker()) {
                    breaker.recordFailure(permit);
                } else {
                    breaker.release(permit);
                }
                settled = true;
                if (e.reportedInputTokens() >= 0) {
                    tokens += (long) e.reportedInputTokens() + Math.max(0, e.reportedOutputTokens());
                    cost += ai.costMicro(e.reportedInputTokens(), Math.max(0, e.reportedOutputTokens()));
                } else if (e.kind() == LlmException.Kind.TIMEOUT) {
                    // It may have been billed: count what was sent and the most it could have written.
                    long sent = size(request);
                    tokens += sent + request.maxTokens();
                    cost += ai.costMicro(sent, request.maxTokens());
                }
                log.warn(
                        "ask turn failed question={} reason={} status={}",
                        id,
                        e.kind().reason(),
                        e.httpStatus());
                failures.failed(PURPOSE, AiGatewayService.reasonOf(e));
                throw new Stopped(e.kind().reason());
            } finally {
                if (!settled) {
                    breaker.release(permit);
                }
            }
        }

        /** Rough and on the high side, three characters a token; a reply handed back is counted by its content. */
        private long size(Request r) {
            long chars = r.instructions().length() + r.schema().length();
            for (AssistantModel.Lookup l : r.lookups()) {
                chars += l.name().length()
                        + l.description().length()
                        + l.inputSchema().length();
            }
            for (AssistantModel.Message m : r.messages()) {
                chars += m.reply() == null ? 0 : m.reply().content().toString().length();
            }
            for (String text : r.texts()) {
                chars += text.length();
            }
            return chars / 3 + 1;
        }

        @Override
        public void close(String outcome, String reason, List<String> lookups, List<String> said) {
            if (refused != null || closed) {
                return;
            }
            closed = true;
            Instant now = clock.now();
            try {
                questions.close(
                        id,
                        now,
                        outcome,
                        reason,
                        turns,
                        lookups,
                        said,
                        tokens,
                        cost,
                        Math.max(0, Duration.between(start, now).toMillis()));
            } catch (RuntimeException e) {
                // The row stays pending with its reservation and the nightly job closes it.
                log.error("ask question not closed error={}", e.getClass().getSimpleName());
            }
            log.info(
                    "ask question tenant={} question={} outcome={} reason={} turns={} tokens={}",
                    tenant.profile().id(),
                    id,
                    outcome,
                    reason,
                    turns,
                    tokens);
        }
    }
}
