package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.notifications.internal.SmsConfiguration.SmsProviderRef;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.testsupport.SmsTenants;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The mode {@code named} through the real Spring wiring (issue #1359, ADR-208), as {@link SmsSinkWiringIT} does the sink: a
 * staging context with one listed business sends that business's receipt through the provider and another business's to the
 * sink, and each business is shown what holds for it. No real send is possible here: the provider has no keys, so the
 * application builds no adapter, and a recording one takes its place. The scheduler is off in this context.
 */
@TestPropertySource(
        properties = {
            "bms.environment=staging",
            "bms.sms.mode=named",
            "bms.sms.provider=egosms",
            "bms.sms.named-audience=customers",
            "bms.sms.live-tenants=" + SmsNamedWiringIT.LISTED,
            "db-scheduler.enabled=false"
        })
class SmsNamedWiringIT extends IntegrationTest {

    static final String LISTED = "0b5e7a2c-0000-4000-8000-000000001359";

    @TestConfiguration
    static class RecordingProvider {

        @Bean
        @Primary
        SmsProviderRef recordingProviderRef(SmsSettings settings) {
            return new SmsProviderRef(settings, new RecordingSmsProvider());
        }
    }

    @Autowired
    SmsSettings smsSettings;

    @Autowired
    OutboxDispatcher dispatcher;

    @Autowired
    Outbox outbox;

    @Autowired
    SmsSettingsService settings;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Test
    void theListedBusinessSendsForRealAndTheOtherIsSunk() {
        TestDatabase.Fixture listed = TestDatabase.tenant("sms-nw", true, false, UUID.fromString(LISTED));
        TestDatabase.Fixture other = TestDatabase.tenant("sms-nw", true);
        for (TestDatabase.Fixture t : new TestDatabase.Fixture[] {listed, other}) {
            SmsTenants.operator(t.tenantId(), true, 1000);
            SmsTenants.enable(t.tenantId());
        }
        assertThat(smsSettings.mode()).isEqualTo(SmsSettings.Mode.NAMED);
        assertThat(smsSettings.providerConfigured()).isFalse();
        assertThat(dispatcher.enabledChannels()).contains("sms");

        String real = receipt(listed);
        String sunk = receipt(other);
        dispatcher.dispatchOnly(Outbox.SMS, 50, null);
        assertThat(delivery(real)).isEqualTo("fake sent");
        assertThat(delivery(sunk)).isEqualTo("sink sunk");

        assertThat(TenantContext.callAs(listed.tenantId(), settings::view).mode())
                .isEqualTo("live");
        SmsSettingsService.View others = TenantContext.callAs(other.tenantId(), settings::view);
        assertThat(others.mode()).isEqualTo("sink");
        assertThat(others.testMessageAvailable()).isTrue();
    }

    String receipt(TestDatabase.Fixture t) {
        String key = "test.sms.named.wiring:" + UUID.randomUUID();
        Boolean queued = TenantContext.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(transactionManager)
                        .execute(tx -> outbox.enqueue(new Outbox.Message(
                                Outbox.SMS, "0700000821", "savings.deposit", SmsChannelIT.PARAMS, key))));
        assertThat(queued).isTrue();
        return key;
    }

    String delivery(String key) {
        return TestDatabase.owner()
                .sql("SELECT d.provider || ' ' || d.status FROM sms_deliveries d"
                        + " JOIN notification_outbox o ON o.id = d.outbox_id WHERE o.idempotency_key = ?")
                .param(key)
                .query(String.class)
                .single();
    }
}
