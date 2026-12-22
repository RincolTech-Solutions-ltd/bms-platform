package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.audit.PlatformAuditLog;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.notifications.internal.SmsConfiguration.SmsProviderRef;
import com.rincoltech.bms.core.tenancy.TenantSettings;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.testsupport.SmsTenants;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * The mode {@code named} (issue #1359, ADR-208): real messages from staging for the listed businesses only. A recording
 * provider stands where the real one would, so "never reaches the real provider" is read at the provider and not off a
 * status: for a business that is not listed, on every path (first send, retry, "send again", a reminder, a test message);
 * and for the rows queued before the mode, a business or a number was let through. Fabricated numbers; no network. Every
 * test uses a day of its own in 2033, so the platform-wide count of one is not another's.
 */
class SmsNamedModeIT extends IntegrationTest {

    /** 10:00 in Kampala, inside the sending window. */
    static final Instant BASE = Instant.parse("2033-05-02T07:00:00Z");

    static final String OWN_NUMBER = "+256700000811";
    static final String CUSTOMER = "+256700000812";

    @Autowired
    JdbcClient jdbc;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    OutboxTemplates templates;

    @Autowired
    PlatformAuditLog platformAudit;

    @Autowired
    TenantSettings tenantSettings;

    @Autowired
    SmsTenantConfig tenantConfig;

    @Autowired
    SmsRecipientHash hasher;

    @Autowired
    TenantJobs tenantJobs;

    @Autowired
    SmsTemplateService wording;

    @Autowired
    AuditLog audit;

    /** One start of the application with one configuration, on its own clock; what it sends for real is recorded. */
    final class Run {
        final RecordingSmsProvider real = new RecordingSmsProvider();
        final SmsChannelIT.MovableClock clock;
        final BusinessClock business;
        final JdbcOutbox outbox;
        final SmsOutboxChannel channel;
        final OutboxDispatcher dispatcher;
        final SmsTestService tests;
        final boolean enabled;

        Run(SmsSettings settings, Instant start) {
            this.clock = new SmsChannelIT.MovableClock(start);
            this.business = new BusinessClock(clock);
            this.outbox = new JdbcOutbox(jdbc, mapper, business, templates, tenantSettings);
            // As SmsConfiguration arranges it, with the recording provider in the real one's place.
            SmsProvider provider = switch (settings.mode()) {
                case OFF -> null;
                case SINK -> new SinkSmsProvider();
                case ALLOWLIST -> new AllowlistSmsProvider(real, new SinkSmsProvider(), settings.allowlist());
                case LIVE -> real;
                case NAMED ->
                    settings.audience() == SmsSettings.Audience.CUSTOMERS
                            ? real
                            : new AllowlistSmsProvider(real, new SinkSmsProvider(), settings.allowlist());
            };
            SmsProviderRef providers = new SmsProviderRef(settings, provider);
            this.channel = new SmsOutboxChannel(
                    jdbc,
                    transactionManager,
                    settings,
                    providers,
                    templates,
                    business,
                    tenantConfig,
                    tenantJobs,
                    hasher,
                    outbox);
            this.dispatcher = new OutboxDispatcher(
                    jdbc, transactionManager, templates, mapper, business, List.of(channel), platformAudit);
            this.tests = new SmsTestService(
                    settings, providers, wording, jdbc, audit, transactionManager, tenantConfig, hasher, business);
            this.enabled = channel.enabled();
            advance(Duration.ofSeconds(1));
        }

        void advance(Duration by) {
            clock.now = clock.now.plus(by);
        }

        int dispatch() {
            return dispatcher.dispatch(List.of(channel), 50);
        }

        List<String> reached() {
            return real.sent().stream().map(RecordingSmsProvider.Sent::to).toList();
        }

        SmsTestService.Result test(TestDatabase.Fixture t, String to) {
            CurrentPrincipal.set(Principal.uniform(
                    UUID.randomUUID(), "staff", Set.of("core.notification_templates.manage"), true, Set.of()));
            return TenantContext.callAs(t.tenantId(), () -> tests.send("savings.deposit", null, to));
        }
    }

    static SmsSettings settings(SmsSettings.Mode mode, Set<String> allowlist, UUID... listed) {
        return new SmsSettings(
                "staging",
                mode,
                SmsSettings.Kind.FAKE,
                allowlist,
                100_000,
                null,
                null,
                null,
                Set.of(listed),
                mode != SmsSettings.Mode.NAMED
                        ? null
                        : allowlist.isEmpty() ? SmsSettings.Audience.CUSTOMERS : SmsSettings.Audience.ALLOWLIST);
    }

    Run named(Instant start, UUID... listed) {
        return new Run(settings(SmsSettings.Mode.NAMED, Set.of(), listed), start);
    }

    static Instant day(int n) {
        return BASE.plus(Duration.ofDays(n));
    }

    @BeforeEach
    void clean() {
        TestDatabase.owner().sql("DELETE FROM sms_channel_state").update();
        TestDatabase.owner()
                .sql("UPDATE notification_outbox SET status = 'failed', last_error = 'test_cleanup', failed_at = now()"
                        + " WHERE channel = 'sms' AND status = 'pending'")
                .update();
    }

    @AfterEach
    void clear() {
        CurrentPrincipal.clear();
    }

    TestDatabase.Fixture tenant() {
        TestDatabase.Fixture t = TestDatabase.tenant("sms-named", true);
        SmsTenants.operator(t.tenantId(), true, 100);
        SmsTenants.enable(t.tenantId());
        return t;
    }

    String queue(Run run, TestDatabase.Fixture t, String phone, String category) {
        String key = "test.sms.named:" + UUID.randomUUID();
        assertThat(enqueue(run, t, phone, category, key)).isTrue();
        return key;
    }

    String receipt(Run run, TestDatabase.Fixture t, String phone) {
        return queue(run, t, phone, Outbox.TRANSACTIONAL);
    }

    boolean enqueue(Run run, TestDatabase.Fixture t, String phone, String category, String key) {
        return Boolean.TRUE.equals(TenantContext.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(transactionManager)
                        .execute(tx -> run.outbox.enqueue(new Outbox.Message(
                                Outbox.SMS,
                                phone,
                                "savings.deposit",
                                SmsChannelIT.PARAMS,
                                key,
                                null,
                                null,
                                category,
                                Outbox.Subject.member(UUID.randomUUID()),
                                null)))));
    }

    Map<String, Object> outboxRow(String key) {
        return TestDatabase.owner()
                .sql("SELECT id, status, last_error, attempts FROM notification_outbox WHERE idempotency_key = ?")
                .param(key)
                .query()
                .singleRow();
    }

    Map<String, Object> delivery(String key) {
        return TestDatabase.owner()
                .sql("SELECT d.status, d.provider FROM sms_deliveries d JOIN notification_outbox o ON o.id ="
                        + " d.outbox_id WHERE o.idempotency_key = ?")
                .param(key)
                .query()
                .singleRow();
    }

    /** The operator's "send again" on a failed row. */
    void sendAgain(Run run, String key) {
        assertThat(jdbc.sql("SELECT notification_outbox_retry(?, ?, ?)")
                        .params(
                                outboxRow(key).get("id"),
                                Timestamp.from(run.clock.now.minus(Duration.ofDays(7))),
                                Timestamp.from(run.clock.now))
                        .query(String.class)
                        .single())
                .isEqualTo("retried");
    }

    void demo(TestDatabase.Fixture t, boolean demo) {
        TestDatabase.owner()
                .sql("UPDATE tenants SET is_demo = ? WHERE id = ?")
                .params(demo, t.tenantId())
                .update();
    }

    /** The operator alerts of a refused list, over all days. */
    long refusalAlerts() {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM notification_outbox WHERE channel = 'telegram'"
                        + " AND template_key = 'sms.named_refused' AND tenant_id IS NULL")
                .query(Long.class)
                .single();
    }

    String recordedMode() {
        return TestDatabase.owner()
                .sql("SELECT mode FROM sms_channel_state")
                .query(String.class)
                .single();
    }

    // ---- Who is reached --------------------------------------------------------------------------------

    @Test
    void onlyAListedBusinessReachesTheRealProviderAndEveryOtherOneIsSunk() {
        TestDatabase.Fixture listed = tenant();
        TestDatabase.Fixture other = tenant();
        Run run = named(day(0), listed.tenantId());
        assertThat(run.enabled).isTrue();
        String real = receipt(run, listed, CUSTOMER);
        String sunk = receipt(run, other, "+256700000813");
        // A scheduled notice takes the same way as a receipt.
        String reminder = queue(run, other, "+256700000814", Outbox.REMINDER);
        String arrears = queue(run, other, "+256700000815", Outbox.ARREARS);

        assertThat(run.dispatch()).isEqualTo(4);
        assertThat(run.reached()).containsExactly(CUSTOMER);
        assertThat(delivery(real)).containsEntry("status", "sent").containsEntry("provider", "fake");
        for (String key : List.of(sunk, reminder, arrears)) {
            assertThat(delivery(key)).containsEntry("status", "sunk").containsEntry("provider", "sink");
            assertThat(outboxRow(key)).containsEntry("status", "sent");
        }
    }

    /** A first attempt that failed before any provider was called; the second one is a real dispatch of the same row. */
    @Test
    void aRetryOfAnUnlistedBusinessIsDispatchedToTheSink() {
        TestDatabase.Fixture listed = tenant();
        TestDatabase.Fixture other = tenant();
        Run run = named(day(12), listed.tenantId());
        String key = receipt(run, other, CUSTOMER);
        OutboxChannel broken = new OutboxChannel() {
            @Override
            public String channel() {
                return SmsOutboxChannel.CHANNEL;
            }

            @Override
            public boolean enabled() {
                return true;
            }

            @Override
            public boolean rendersItself() {
                return true;
            }

            @Override
            public Result send(Delivery delivery) throws Exception {
                throw new SendFailure("first_attempt_failed");
            }
        };
        assertThat(run.dispatcher.dispatch(List.of(broken), 1)).isEqualTo(1);
        assertThat(outboxRow(key)).containsEntry("status", "pending").containsEntry("attempts", 1);

        run.advance(Duration.ofMinutes(2));
        assertThat(run.dispatch()).isEqualTo(1);
        assertThat(outboxRow(key)).containsEntry("status", "sent").containsEntry("attempts", 2);
        assertThat(delivery(key)).containsEntry("status", "sunk").containsEntry("provider", "sink");
        assertThat(run.reached()).isEmpty();
    }

    /** A business taken off the list: its waiting row is dropped, and "send again" on a failed one ends in the sink. */
    @Test
    void aBusinessTakenOffTheListIsDroppedAndItsSendAgainIsSunk() {
        TestDatabase.Fixture removed = tenant();
        TestDatabase.Fixture listed = tenant();
        Run before = named(day(1), removed.tenantId());
        before.real.failWith("provider_http_503");
        String retried = receipt(before, removed, CUSTOMER);
        before.dispatch();
        before.real.timeOut("provider_timeout");
        String unknown = receipt(before, removed, "+256700000813");
        before.dispatch();
        assertThat(outboxRow(retried)).containsEntry("status", "pending");
        assertThat(outboxRow(unknown)).containsEntry("last_error", "unknown_outcome");

        Run after = named(day(1).plus(Duration.ofMinutes(5)), listed.tenantId());
        assertThat(outboxRow(retried)).containsEntry("status", "failed").containsEntry("last_error", "backlog_dropped");
        sendAgain(after, unknown);
        assertThat(after.dispatch()).isEqualTo(1);
        assertThat(delivery(unknown)).containsEntry("status", "sunk").containsEntry("provider", "sink");
        assertThat(after.reached()).isEmpty();
    }

    /** The first test: with an allow-list set, a listed business reaches our own number and none of its customers. */
    @Test
    void anAllowListNarrowsTheListedBusinessToOurOwnNumber() {
        TestDatabase.Fixture listed = tenant();
        TestDatabase.Fixture other = tenant();
        Run run = new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), listed.tenantId()), day(2));
        receipt(run, listed, OWN_NUMBER);
        String customer = receipt(run, listed, CUSTOMER);
        // Our own number, but for a business that is not listed.
        String others = receipt(run, other, OWN_NUMBER);
        run.dispatch();
        assertThat(run.reached()).containsExactly(OWN_NUMBER);
        assertThat(delivery(customer)).containsEntry("status", "sunk");
        assertThat(delivery(others)).containsEntry("status", "sunk");
    }

    @Test
    void aTestMessageReachesOnlyAnAllowListedNumberForAListedBusiness() {
        TestDatabase.Fixture listed = tenant();
        TestDatabase.Fixture other = tenant();
        Run narrowed = new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), listed.tenantId()), day(3));
        assertThat(narrowed.test(other, OWN_NUMBER).outcome()).isEqualTo("sunk");
        assertThat(narrowed.test(listed, CUSTOMER).outcome()).isEqualTo("sunk");
        assertThat(narrowed.reached()).isEmpty();
        SmsTestService.Result own = narrowed.test(listed, OWN_NUMBER);
        assertThat(own.outcome()).isEqualTo("sent");
        assertThat(own.mode()).isEqualTo("allowlist");
        assertThat(narrowed.reached()).containsExactly(OWN_NUMBER);

        // Without the allow-list a listed business is live, where no typed number is ever texted; the rest stay sunk.
        Run open = named(day(3).plus(Duration.ofMinutes(5)), listed.tenantId());
        assertThat(open.test(listed, OWN_NUMBER).reason()).isEqualTo("live_mode_preview_only");
        assertThat(open.test(other, OWN_NUMBER).outcome()).isEqualTo("sunk");
        assertThat(open.reached()).isEmpty();
    }

    // ---- Rows from before ------------------------------------------------------------------------------

    @Test
    void switchingTheModeOnSendsNoneOfTheRowsQueuedBeforeAndSwitchingItOffSinksTheRest() {
        TestDatabase.Fixture t = tenant();
        for (SmsSettings before : List.of(
                settings(SmsSettings.Mode.SINK, Set.of()),
                settings(SmsSettings.Mode.OFF, Set.of()),
                // Already a sending mode, whose rows for other numbers were on their way to the sink.
                settings(SmsSettings.Mode.ALLOWLIST, Set.of(OWN_NUMBER)))) {
            clean();
            Run old = new Run(before, day(4));
            String queued = receipt(old, t, CUSTOMER);
            Run run = named(day(4).plus(Duration.ofMinutes(5)), t.tenantId());
            assertThat(outboxRow(queued)).as("%s", before).containsEntry("last_error", "backlog_dropped");
            assertThat(run.dispatch()).isZero();
            assertThat(run.reached()).isEmpty();
        }

        Run run = named(day(4).plus(Duration.ofMinutes(10)), t.tenantId());
        String waiting = receipt(run, t, CUSTOMER);
        Run off = new Run(settings(SmsSettings.Mode.SINK, Set.of()), day(4).plus(Duration.ofMinutes(12)));
        assertThat(off.dispatch()).isEqualTo(1);
        assertThat(delivery(waiting)).containsEntry("status", "sunk");
        assertThat(off.reached()).isEmpty();
    }

    @Test
    void addingABusinessOrRemovingTheAllowListDropsWhatWasQueuedBefore() {
        TestDatabase.Fixture first = tenant();
        TestDatabase.Fixture second = tenant();
        Run one = new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), first.tenantId()), day(5));
        String customers = receipt(one, first, CUSTOMER);
        Run open = named(day(5).plus(Duration.ofMinutes(5)), first.tenantId());
        assertThat(outboxRow(customers)).containsEntry("last_error", "backlog_dropped");

        String unlisted = receipt(open, second, CUSTOMER);
        Run both = named(day(5).plus(Duration.ofMinutes(10)), first.tenantId(), second.tenantId());
        assertThat(outboxRow(unlisted)).containsEntry("last_error", "backlog_dropped");
        assertThat(both.dispatch()).isZero();
        assertThat(both.reached()).isEmpty();

        // A plain restart with the same configuration drops nothing.
        String kept = receipt(both, second, CUSTOMER);
        Run again = named(day(5).plus(Duration.ofMinutes(15)), first.tenantId(), second.tenantId());
        assertThat(again.dispatch()).isEqualTo(1);
        assertThat(outboxRow(kept)).containsEntry("status", "sent");
        assertThat(again.reached()).containsExactly(CUSTOMER);
    }

    /** A row that had failed before the switch is not among the dropped ones; "send again" must not release it either. */
    @Test
    void sendAgainOnARowFromBeforeTheSwitchIsRefused() {
        TestDatabase.Fixture t = tenant();
        Run narrowed = new Run(settings(SmsSettings.Mode.NAMED, Set.of(CUSTOMER), t.tenantId()), day(6));
        narrowed.real.timeOut("provider_timeout");
        String old = receipt(narrowed, t, CUSTOMER);
        narrowed.dispatch();
        assertThat(outboxRow(old)).containsEntry("last_error", "unknown_outcome");

        Run open = named(day(6).plus(Duration.ofMinutes(5)), t.tenantId());
        sendAgain(open, old);
        assertThat(open.dispatch()).isEqualTo(1);
        assertThat(outboxRow(old)).containsEntry("status", "failed").containsEntry("last_error", "backlog_dropped");
        assertThat(open.reached()).isEmpty();
    }

    /** Two starts overlap in a deploy: the one whose configuration is no longer the recorded one stops sending. */
    @Test
    void aRunOvertakenByAnotherConfigurationHoldsItsRowsInsteadOfSending() {
        TestDatabase.Fixture t = tenant();
        Run old = named(day(7), t.tenantId());
        new Run(settings(SmsSettings.Mode.SINK, Set.of()), day(7).plusSeconds(1));
        String key = receipt(old, t, CUSTOMER);
        assertThat(old.dispatch()).isEqualTo(1);
        assertThat(outboxRow(key)).containsEntry("status", "pending");
        assertThat(old.reached()).isEmpty();
    }

    /** The release before this one records its mode through the function of V50: a rollback and back is a new start. */
    @Test
    void theFunctionOfTheOlderReleaseStillWorksAndIsSeenAsAChange() {
        TestDatabase.Fixture t = tenant();
        Run before = named(day(8), t.tenantId());
        String queued = receipt(before, t, CUSTOMER);
        // An older release in allow-list mode, a sending one: leaving named drops too.
        assertThat(jdbc.sql("SELECT sms_channel_mode_changed('allowlist', ?)")
                        .param(Timestamp.from(day(8).plusSeconds(60)))
                        .query(Integer.class)
                        .single())
                .isGreaterThanOrEqualTo(1);
        assertThat(outboxRow(queued)).containsEntry("last_error", "backlog_dropped");
        String meanwhile = receipt(before, t, CUSTOMER);
        named(day(8).plus(Duration.ofMinutes(5)), t.tenantId());
        assertThat(outboxRow(meanwhile)).containsEntry("last_error", "backlog_dropped");
        assertThatThrownBy(() -> jdbc.sql("SELECT sms_channel_mode_changed('named', now())")
                        .query(Integer.class)
                        .single())
                .hasStackTraceContaining("needs its businesses");
    }

    // ---- Who may be listed -----------------------------------------------------------------------------

    @Test
    void aListWithTheDemoOrAnUnknownBusinessSendsNothingForAnyone() {
        TestDatabase.Fixture t = tenant();
        TestDatabase.Fixture demo = tenant();
        demo(demo, true);
        try {
            for (UUID bad : List.of(demo.tenantId(), UUID.randomUUID())) {
                clean();
                long alerts = refusalAlerts();
                Run run = new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), t.tenantId(), bad), day(9));
                assertThat(run.enabled).isFalse();
                assertThat(recordedMode()).isEqualTo("off");
                assertThat(refusalAlerts()).isEqualTo(alerts + 1);
                // At most once a day for the same configuration, however often the API starts.
                new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), t.tenantId(), bad), day(9));
                assertThat(refusalAlerts()).isEqualTo(alerts + 1);
                String key = receipt(run, t, OWN_NUMBER);
                assertThat(run.dispatch()).isZero();
                assertThat(run.test(t, OWN_NUMBER).reason()).isEqualTo("channel_off");
                assertThat(run.reached()).isEmpty();
                // The list corrected: the rows of the meantime are dropped, not released.
                Run fixed = named(day(9).plus(Duration.ofMinutes(5)), t.tenantId());
                assertThat(fixed.enabled).isTrue();
                assertThat(outboxRow(key)).containsEntry("last_error", "backlog_dropped");
            }
        } finally {
            demo(demo, false);
        }
    }

    @Test
    void aBusinessThatBecomesTheDemoAfterTheStartStopsSending() {
        TestDatabase.Fixture t = tenant();
        Run run = new Run(settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), t.tenantId()), day(10));
        String key = receipt(run, t, OWN_NUMBER);
        demo(t, true);
        try {
            run.dispatch();
            assertThat(outboxRow(key)).containsEntry("status", "pending");
            assertThat(run.test(t, OWN_NUMBER).reason()).isEqualTo("channel_off");
            assertThat(run.reached()).isEmpty();
        } finally {
            demo(t, false);
        }
    }

    // ---- The limits on top -----------------------------------------------------------------------------

    @Test
    void aNumberOnTheOptOutListOfAListedBusinessIsNotTexted() {
        TestDatabase.Fixture t = tenant();
        TestDatabase.owner()
                .sql("INSERT INTO sms_opt_outs (id, tenant_id, recipient_hash, scope, source)"
                        + " VALUES (?, ?, ?, 'all', 'number')")
                .params(UUID.randomUUID(), t.tenantId(), hasher.of(OWN_NUMBER))
                .update();
        Run open = named(day(13), t.tenantId());
        String blocked = receipt(open, t, OWN_NUMBER);
        String sent = receipt(open, t, CUSTOMER);
        open.dispatch();
        assertThat(delivery(blocked)).containsEntry("status", "blocked_optout");
        assertThat(delivery(sent)).containsEntry("status", "sent");
        assertThat(open.reached()).containsExactly(CUSTOMER);
        Run narrowed = new Run(
                settings(SmsSettings.Mode.NAMED, Set.of(OWN_NUMBER), t.tenantId()),
                day(13).plus(Duration.ofMinutes(5)));
        assertThat(narrowed.test(t, OWN_NUMBER).reason()).isEqualTo("blocked_optout");
        assertThat(narrowed.reached()).isEmpty();
    }

    /** Listing a business switches nothing on: without the operator's switch, which carries the daily cap, it is off. */
    @Test
    void aListedBusinessStillNeedsBothSwitchesAndIsHeldToItsDailyCap() {
        TestDatabase.Fixture bare = TestDatabase.tenant("sms-named", true);
        TestDatabase.Fixture capped = tenant();
        SmsTenants.operator(capped.tenantId(), true, 1);
        Run run = named(day(11), bare.tenantId(), capped.tenantId());
        assertThat(enqueue(run, bare, CUSTOMER, Outbox.TRANSACTIONAL, "test.sms.named:" + UUID.randomUUID()))
                .isFalse();
        // The tenant's own switch: off again after the row was queued.
        TestDatabase.Fixture off = tenant();
        Run three = named(day(11).plusSeconds(60), bare.tenantId(), capped.tenantId(), off.tenantId());
        String refused = receipt(three, off, CUSTOMER);
        SmsTenants.set(off.tenantId(), Map.of("enabled", false));
        // A receipt may go to twice the cap (ADR-036 decision 13); the next one waits.
        for (int i = 0; i < 3; i++) {
            receipt(three, capped, OWN_NUMBER);
        }
        three.dispatch();
        assertThat(outboxRow(refused)).containsEntry("last_error", "tenant_sms_off");
        assertThat(three.reached()).containsExactly(OWN_NUMBER, OWN_NUMBER);
    }
}
