package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.notifications.internal.SmsProvider.Ambiguous;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Outcome;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Status;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Transient;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * The provider selection of ADR-036 decision 4: the sink sends nothing, the allow-list sends only to
 * its numbers and sinks the rest, the fake records and can fail, and the configuration builds the
 * provider that matches the mode.
 */
class SmsProvidersTest {

    static final String LISTED = "+256700000001";
    static final String OTHER = "+256700000002";

    @Test
    void theSinkAnswersSunkAndHoldsNothingThatCouldReachANetwork() {
        Outcome outcome = new SinkSmsProvider().send(LISTED, "Test text", null, "key-1");
        assertThat(outcome.status()).isEqualTo(Status.SUNK);
        assertThat(outcome.provider()).isEqualTo("sink");
        assertThat(outcome.costRaw()).isNull();
        // By construction: no field of the sink is a client, a URL or a credential.
        assertThat(SinkSmsProvider.class.getDeclaredFields())
                .filteredOn(f -> !f.isSynthetic())
                .allSatisfy(f -> assertThat(f.getName()).isEqualTo("NAME"));
    }

    @Test
    void theAllowListSendsOnlyToItsNumbersAndSinksTheRest() throws Exception {
        RecordingSmsProvider real = new RecordingSmsProvider();
        AllowlistSmsProvider provider = new AllowlistSmsProvider(real, new SinkSmsProvider(), Set.of(LISTED));
        assertThat(provider.send(LISTED, "Test text", null, "key-1").status()).isEqualTo(Status.ACCEPTED);
        assertThat(provider.send(OTHER, "Test text", null, "key-2").status()).isEqualTo(Status.SUNK);
        assertThat(real.sent()).extracting(RecordingSmsProvider.Sent::to).containsExactly(LISTED);
    }

    @Test
    void theFakeRecordsAndCanBeToldToFailOrTimeOut() throws Exception {
        RecordingSmsProvider fake = new RecordingSmsProvider();
        Outcome first = fake.send(LISTED, "Test text", "TESTCO", "key-1");
        assertThat(first.messageId()).isEqualTo("fake-1");
        assertThat(first.costRaw()).isEqualTo("UGX 32.0000");
        assertThat(fake.sent()).containsExactly(new RecordingSmsProvider.Sent(LISTED, "Test text", "TESTCO", "key-1"));
        fake.failWith("provider_http_503");
        assertThatThrownBy(() -> fake.send(LISTED, "x", null, "key-2")).isInstanceOf(Transient.class);
        fake.timeOut("provider_timeout");
        assertThatThrownBy(() -> fake.send(LISTED, "x", null, "key-3")).isInstanceOf(Ambiguous.class);
        // Every call is recorded, including the ones that failed.
        assertThat(fake.sent()).hasSize(3);
    }

    @Test
    void theConfigurationBuildsTheProviderThatMatchesTheMode() {
        ObjectMapper mapper = new ObjectMapper();
        assertThat(provider("staging", null, "fake", null)).isInstanceOf(SinkSmsProvider.class);
        assertThat(provider("staging", "off", "fake", null)).isNull();
        assertThat(provider("staging", "sink", "africastalking", null)).isInstanceOf(SinkSmsProvider.class);
        assertThat(provider("production", "live", "africastalking", null)).isNull();
        assertThat(SmsConfiguration.providerFor(
                        SmsSettings.resolve(
                                "staging",
                                new SmsProperties("fake", "allowlist", "+256700000001", null, null, null, null, null)),
                        mapper))
                .isInstanceOf(AllowlistSmsProvider.class);
        assertThat(SmsConfiguration.providerFor(
                        SmsSettings.resolve(
                                "production",
                                new SmsProperties(
                                        "africastalking",
                                        "live",
                                        null,
                                        null,
                                        new SmsProperties.AfricasTalking(null, "acme", "test-api-key"),
                                        null,
                                        null,
                                        null)),
                        mapper))
                .isInstanceOf(AfricasTalkingSmsProvider.class);
    }

    /** Issue #1357: with both providers' credentials set, BMS_SMS_PROVIDER alone decides, there and back. */
    @Test
    void theProviderIsSwitchedByItsNameAloneWithBothCredentialsSet() {
        assertThat(live("africastalking")).isInstanceOf(AfricasTalkingSmsProvider.class);
        assertThat(live("egosms")).isInstanceOf(EgoSmsProvider.class);
        assertThat(live(" EgoSMS ")).isInstanceOf(EgoSmsProvider.class);
        assertThat(live("africastalking").name()).isEqualTo("africastalking");
        assertThat(live("egosms").name()).isEqualTo("egosms");
        // The chosen provider's credentials missing: no provider, whatever the other one has.
        assertThat(provider("production", "live", "egosms", null)).isNull();
    }

    // ---- The mode named (issue #1359, ADR-208) ---------------------------------------------------------

    static final UUID NAMED = UUID.fromString("0b5e7a2c-0000-4000-8000-000000001359");
    static final UUID UNNAMED = UUID.fromString("0b5e7a2c-0000-4000-8000-000000001360");

    /** Both real adapters: a listed business gets it, any other a sink, which holds no client and no address. */
    @Test
    void inTheModeNamedOnlyAListedBusinessIsGivenTheRealProvider() {
        for (String kind : List.of("africastalking", "egosms")) {
            Class<?> adapter = kind.equals("egosms") ? EgoSmsProvider.class : AfricasTalkingSmsProvider.class;
            SmsConfiguration.SmsProviderRef open = named(kind, null);
            assertThat(open.configured()).isTrue();
            assertThat(open.forTenant(NAMED)).isInstanceOf(adapter);
            assertThat(open.forTenant(UNNAMED)).isInstanceOf(SinkSmsProvider.class);
            assertThat(open.forTenant(null)).isInstanceOf(SinkSmsProvider.class);
            // With the audience allowlist, a listed business is held to those numbers too.
            SmsConfiguration.SmsProviderRef narrowed = named(kind, LISTED);
            assertThat(narrowed.forTenant(NAMED)).isInstanceOf(AllowlistSmsProvider.class);
            assertThat(narrowed.forTenant(UNNAMED)).isInstanceOf(SinkSmsProvider.class);
        }
    }

    private static SmsConfiguration.SmsProviderRef named(String kind, String allowlist) {
        boolean ego = kind.equals("egosms");
        SmsSettings settings = SmsSettings.resolve(
                "staging",
                new SmsProperties(
                        kind,
                        "named",
                        allowlist,
                        null,
                        new SmsProperties.AfricasTalking(null, ego ? null : "acme", "test-api-key"),
                        new SmsProperties.EgoSms(null, "acme-ego", "test-ego-key"),
                        NAMED.toString(),
                        allowlist == null ? "customers" : "allowlist"));
        return new SmsConfiguration().smsProviderRef(settings, new ObjectMapper());
    }

    private static SmsProvider live(String kind) {
        return SmsConfiguration.providerFor(
                SmsSettings.resolve(
                        "production",
                        new SmsProperties(
                                kind,
                                "live",
                                null,
                                null,
                                new SmsProperties.AfricasTalking(null, "acme", "test-api-key"),
                                new SmsProperties.EgoSms(null, "acme-ego", "test-ego-key"),
                                null,
                                null)),
                new ObjectMapper());
    }

    private static SmsProvider provider(String env, String mode, String kind, String allow) {
        return SmsConfiguration.providerFor(
                SmsSettings.resolve(env, new SmsProperties(kind, mode, allow, null, null, null, null, null)),
                new ObjectMapper());
    }
}
