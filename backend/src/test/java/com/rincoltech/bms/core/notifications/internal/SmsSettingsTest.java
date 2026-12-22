package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.notifications.internal.SmsSettings.Mode;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * The startup guard of ADR-036 decision 4 (FR-NTF-12, FR-NTF-18, spec section 4.4): staging must
 * never be able to text a real phone. Each refusal is a case here, in every mode, and the same
 * refusal stops a Spring context from starting through the real property names.
 */
class SmsSettingsTest {

    static final String SANDBOX = "https://api.sandbox.africastalking.com";
    static final String LIVE = "https://api.africastalking.com";

    static SmsProperties props(String provider, String mode, String baseUrl, String username, String allowlist) {
        return new SmsProperties(
                provider,
                mode,
                allowlist,
                null,
                new SmsProperties.AfricasTalking(baseUrl, username, "test-api-key"),
                null,
                null,
                null);
    }

    /** Acceptance: staging refuses the live provider URL in allowlist mode, and in every other mode too. */
    @ParameterizedTest
    @ValueSource(strings = {"off", "sink", "allowlist", "live", ""})
    void stagingRefusesTheLiveUrlInEveryMode(String mode) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", props("africastalking", mode, LIVE, null, null)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_AT_BASE_URL")
                .hasMessageNotContaining(LIVE);
    }

    @ParameterizedTest
    @ValueSource(strings = {"off", "sink", "allowlist", "live", ""})
    void stagingRefusesAnyAccountButTheSandboxInEveryMode(String mode) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", props("africastalking", mode, SANDBOX, "acme", null)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_AT_USERNAME")
                .hasMessageNotContaining("acme");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://api.africastalking.com/",
                "https://api.sandbox.africastalking.com.evil.test",
                "https://api.sandbox.africastalking.com@evil.test",
                "https://evil.test/api.sandbox.africastalking.com",
                "http://api.sandbox.africastalking.com",
                "https://api.sandbox.africastalking.com:8443",
                "https://sandbox.africastalking.com",
                "not a url"
            })
    void aLookAlikeOfTheSandboxHostIsNotTheSandbox(String url) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", props("africastalking", "off", url, null, null)))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void stagingAcceptsTheSandboxAndDefaultsToTheSink() {
        SmsSettings s = SmsSettings.resolve("staging", props("africastalking", null, SANDBOX, "sandbox", null));
        assertThat(s.mode()).isEqualTo(Mode.SINK);
        assertThat(s.baseUrl().getHost()).isEqualTo("api.sandbox.africastalking.com");
        // With nothing set at all, staging is the sink and the provider is the sandbox by default.
        SmsSettings bare = SmsSettings.resolve("staging", props("africastalking", null, null, null, null));
        assertThat(bare.mode()).isEqualTo(Mode.SINK);
        assertThat(bare.baseUrl().getHost()).isEqualTo("api.sandbox.africastalking.com");
        assertThat(bare.providerConfigured()).isFalse();
        // The allow-list is possible on staging against the sandbox.
        assertThat(SmsSettings.resolve(
                                "staging",
                                props("africastalking", "allowlist", SANDBOX, "sandbox", "+256700000001, 0700000002"))
                        .allowlist())
                .containsExactlyInAnyOrder("+256700000001", "+256700000002");
    }

    @Test
    void stagingRefusesLiveAndEveryOtherNonProductionEnvironmentToo() {
        for (String env : new String[] {"staging", "", "dev", "local", "test", "preproduction"}) {
            assertThatThrownBy(
                            () -> SmsSettings.resolve(env, props("africastalking", "live", SANDBOX, "sandbox", null)))
                    .as("live in %s", env)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("live");
            assertThatThrownBy(() -> SmsSettings.resolve(env, props("africastalking", "off", LIVE, null, null)))
                    .as("live URL in %s", env)
                    .isInstanceOf(IllegalStateException.class);
        }
    }

    @Test
    void productionRefusesTheSinkTheFakeAndTheSandbox() {
        assertThatThrownBy(() -> SmsSettings.resolve("production", props("africastalking", "sink", null, null, null)))
                .hasMessageContaining("sink");
        assertThatThrownBy(() -> SmsSettings.resolve("production", props("fake", "live", null, null, null)))
                .hasMessageContaining("fake");
        assertThatThrownBy(() -> SmsSettings.resolve("production", props("fake", "off", null, null, null)))
                .hasMessageContaining("fake");
        assertThatThrownBy(
                        () -> SmsSettings.resolve("production", props("africastalking", "live", SANDBOX, null, null)))
                .hasMessageContaining("sandbox");
        assertThatThrownBy(() ->
                        SmsSettings.resolve("production", props("africastalking", "allowlist", LIVE, "sandbox", null)))
                .hasMessageContaining("sandbox");
    }

    @Test
    void productionMayGoLiveOrCheckWithAnAllowListOnTheLiveHost() {
        SmsSettings live = SmsSettings.resolve("production", props("africastalking", "live", null, "acme", null));
        assertThat(live.mode()).isEqualTo(Mode.LIVE);
        assertThat(live.baseUrl().getHost()).isEqualTo("api.africastalking.com");
        assertThat(live.providerConfigured()).isTrue();
        SmsSettings pilot =
                SmsSettings.resolve("production", props("africastalking", "allowlist", LIVE, "acme", "+256700000003"));
        assertThat(pilot.mode()).isEqualTo(Mode.ALLOWLIST);
        // Production defaults to off, never to a mode that sends.
        assertThat(SmsSettings.resolve("production", props(null, null, null, null, null))
                        .mode())
                .isEqualTo(Mode.OFF);
    }

    @Test
    void unsetVariablesTurnTheAdapterOffWithoutFailing() {
        SmsSettings none = SmsSettings.resolve("", props(null, null, null, null, null));
        assertThat(none.mode()).isEqualTo(Mode.OFF);
        assertThat(none.providerConfigured()).isFalse();
        assertThatCode(() -> SmsSettings.resolve("production", props("africastalking", "live", null, null, null)))
                .doesNotThrowAnyException();
        assertThat(SmsSettings.resolve("production", props("africastalking", "live", null, null, null))
                        .providerConfigured())
                .isFalse();
        assertThat(SmsConfiguration.providerFor(SmsSettings.resolve("", props(null, null, null, null, null)), null))
                .isNull();
        assertThat(SmsConfiguration.providerFor(
                        SmsSettings.resolve("production", props("africastalking", "live", null, null, null)), null))
                .isNull();
    }

    @Test
    void unknownNamesAndBadAllowListEntriesAreRefusedWithoutEchoingThem() {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", props("twilio", null, null, null, null)))
                .hasMessageContaining("BMS_SMS_PROVIDER")
                .hasMessageNotContaining("twilio");
        assertThatThrownBy(() -> SmsSettings.resolve("staging", props(null, "broadcast", null, null, null)))
                .hasMessageContaining("BMS_SMS_MODE");
        assertThatThrownBy(() -> SmsSettings.resolve(
                        "staging", props(null, "allowlist", null, null, "+256700000001, 0712345678901")))
                .hasMessageContaining("entry 2")
                .hasMessageNotContaining("0712345678901");
        assertThatThrownBy(() ->
                        SmsSettings.resolve("staging", new SmsProperties(null, null, null, -1, null, null, null, null)))
                .hasMessageContaining("BMS_SMS_PLATFORM_DAILY_CAP");
    }

    @Test
    void theApiKeyIsNeverPrinted() {
        SmsProperties p = props("africastalking", "off", SANDBOX, "sandbox", null);
        assertThat(p.toString()).doesNotContain("test-api-key");
        assertThat(p.africasTalking().toString()).doesNotContain("test-api-key");
        assertThat(SmsSettings.resolve("staging", p).toString()).doesNotContain("test-api-key");
    }

    // ---- EgoSMS (issue #1357, ADR-207) --------------------------------------------------------------

    static final String EGOSMS_SANDBOX = "https://comms-test.pahappa.net";
    static final String EGOSMS_LIVE = "https://comms.egosms.co";

    /** Both providers' credentials set together, as a host that can switch has them. */
    static SmsProperties both(String provider, String mode, String atUser, String egoSmsBase) {
        return new SmsProperties(
                provider,
                mode,
                null,
                null,
                new SmsProperties.AfricasTalking(null, atUser, "test-api-key"),
                new SmsProperties.EgoSms(egoSmsBase, "acme-ego", "test-ego-key"),
                null,
                null);
    }

    @Test
    void theChosenProvidersValuesAreUsedWithBothSet() {
        SmsSettings ego = SmsSettings.resolve("production", both("egosms", "live", "acme", null));
        assertThat(ego.provider()).isEqualTo(SmsSettings.Kind.EGOSMS);
        assertThat(ego.baseUrl()).hasToString(EGOSMS_LIVE);
        assertThat(ego.username()).isEqualTo("acme-ego");
        assertThat(ego.apiKey()).isEqualTo("test-ego-key");
        assertThat(ego.providerConfigured()).isTrue();
        SmsSettings at = SmsSettings.resolve("production", both("africastalking", "live", "acme", null));
        assertThat(at.baseUrl()).hasToString(LIVE);
        assertThat(at.username()).isEqualTo("acme");
        assertThat(at.apiKey()).isEqualTo("test-api-key");
        // Only the chosen provider's credentials are required, and the other's do not stand in for them.
        SmsSettings missing = SmsSettings.resolve("production", props("egosms", "live", null, "acme", null));
        assertThat(missing.providerConfigured()).isFalse();
        // The other provider's leftover sandbox account does not stop a production that does not use it.
        assertThat(SmsSettings.resolve("production", both("egosms", "live", "sandbox", null))
                        .providerConfigured())
                .isTrue();
    }

    /** The staging guard holds for the EgoSMS URL in every mode, chosen or not. */
    @ParameterizedTest
    @ValueSource(strings = {"off", "sink", "allowlist", "live", ""})
    void stagingRefusesTheLiveEgoSmsUrlInEveryModeWhicheverProviderIsChosen(String mode) {
        for (String provider : new String[] {"egosms", "africastalking", ""}) {
            assertThatThrownBy(() -> SmsSettings.resolve("staging", both(provider, mode, null, EGOSMS_LIVE)))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("BMS_SMS_EGOSMS_BASE_URL")
                    .hasMessageNotContaining(EGOSMS_LIVE);
        }
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://comms-test.pahappa.net.evil.test",
                "https://comms-test.pahappa.net@evil.test",
                "http://comms-test.pahappa.net",
                "https://comms-test.pahappa.net:8443",
                "https://comms-test.pahappa.net/api/v1/json/",
                "not a url"
            })
    void anEgoSmsUrlThatIsNotExactlyTheSandboxHostIsRefusedOnStaging(String url) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", both("egosms", "allowlist", null, url)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_EGOSMS_BASE_URL");
    }

    @Test
    void egoSmsDefaultsToTheSandboxOutsideProductionAndProductionRefusesTheSandbox() {
        assertThat(SmsSettings.resolve("staging", both("egosms", "allowlist", null, null))
                        .baseUrl())
                .hasToString(EGOSMS_SANDBOX);
        assertThat(SmsSettings.resolve("staging", both("egosms", "allowlist", null, EGOSMS_SANDBOX + "/"))
                        .baseUrl())
                .hasToString(EGOSMS_SANDBOX);
        assertThatThrownBy(() -> SmsSettings.resolve("staging", both("egosms", "live", null, null)))
                .hasMessageContaining("live");
        assertThatThrownBy(() -> SmsSettings.resolve("production", both("egosms", "live", null, EGOSMS_SANDBOX)))
                .hasMessageContaining("EgoSMS sandbox");
    }

    @Test
    void theEgoSmsKeyIsNeverPrinted() {
        SmsProperties p = both("egosms", "allowlist", null, null);
        assertThat(p.toString() + p.egosms() + SmsSettings.resolve("staging", p))
                .doesNotContain("test-ego-key");
    }

    /** The real property names bind, and switching is the provider's name alone. */
    @ParameterizedTest
    @ValueSource(strings = {"africastalking", "egosms"})
    void aProductionContextWithBothProvidersStartsWithTheChosenOne(String provider) {
        runner().withPropertyValues(
                        "bms.environment=production",
                        "bms.sms.mode=live",
                        "bms.sms.provider=" + provider,
                        "bms.sms.africas-talking.username=acme",
                        "bms.sms.africas-talking.api-key=test-api-key",
                        "bms.sms.egosms.username=acme-ego",
                        "bms.sms.egosms.api-key=test-ego-key")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    SmsSettings settings = context.getBean(SmsSettings.class);
                    assertThat(settings.providerConfigured()).isTrue();
                    assertThat(settings.username()).isEqualTo(provider.equals("egosms") ? "acme-ego" : "acme");
                });
    }

    // ---- The mode named (issue #1359, ADR-208) -----------------------------------------------------

    static final String BUSINESS = "0b5e7a2c-0000-4000-8000-000000001359";
    static final UUID BUSINESS_ID = UUID.fromString(BUSINESS);

    static SmsProperties named(String provider, String atUser, String atBase, String egoBase, String list) {
        return with("named", provider, atUser, atBase, egoBase, list, null);
    }

    /** With the audience that fits the allow-list, so each test fails for its own reason. */
    static SmsProperties with(
            String mode, String provider, String atUser, String atBase, String egoBase, String list, String allowlist) {
        boolean named = mode.equals("named");
        return with(
                mode,
                provider,
                atUser,
                atBase,
                egoBase,
                list,
                allowlist,
                !named ? null : allowlist == null ? "customers" : "allowlist");
    }

    static SmsProperties with(
            String mode,
            String provider,
            String atUser,
            String atBase,
            String egoBase,
            String list,
            String allowlist,
            String audience) {
        return new SmsProperties(
                provider,
                mode,
                allowlist,
                null,
                new SmsProperties.AfricasTalking(atBase, atUser, "test-api-key"),
                new SmsProperties.EgoSms(egoBase, "acme-ego", "test-ego-key"),
                list,
                audience);
    }

    static SmsProperties audience(String audience, String allowlist) {
        return with("named", "egosms", null, null, null, BUSINESS, allowlist, audience);
    }

    /** The must-fix of the review of #1362: a lost, empty or mistyped line must never read as "every customer". */
    @Test
    void namedNeedsItsAudienceSaidInSoManyWords() {
        for (String allowlist : new String[] {null, "", "+256700000001"}) {
            for (String unset : new String[] {null, "", "  "}) {
                assertThatThrownBy(() -> SmsSettings.resolve("staging", audience(unset, allowlist)))
                        .isInstanceOf(IllegalStateException.class)
                        .hasMessageContaining("BMS_SMS_NAMED_AUDIENCE");
            }
            for (String unknown : new String[] {"all", "*", "everyone", "customer", "live", "allowlist,customers"}) {
                assertThatThrownBy(() -> SmsSettings.resolve("staging", audience(unknown, allowlist)))
                        .isInstanceOf(IllegalStateException.class)
                        .hasMessageContaining("BMS_SMS_NAMED_AUDIENCE is not one of");
            }
        }
        assertThat(SmsSettings.resolve("staging", audience(" Customers ", null)).audience())
                .isEqualTo(SmsSettings.Audience.CUSTOMERS);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "  ", ",", " , ; "})
    void theAudienceAllowlistNeedsANumber(String allowlist) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", audience("allowlist", allowlist)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_ALLOWLIST");
        assertThatThrownBy(() -> SmsSettings.resolve("staging", audience("allowlist", null)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_ALLOWLIST");
    }

    @ParameterizedTest
    @ValueSource(strings = {"+256700000001", "+256700000001,0700000002", ","})
    void theAudienceCustomersNeedsTheAllowListEmpty(String allowlist) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", audience("customers", allowlist)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_ALLOWLIST")
                .hasMessageNotContaining("700000001");
    }

    @Test
    void anUnknownAudienceIsRefusedInEveryModeAndAnyInProduction() {
        for (String mode : new String[] {"off", "sink", "allowlist", ""}) {
            assertThatThrownBy(() -> SmsSettings.resolve(
                            "staging", with(mode, "egosms", null, null, null, null, null, "everyone")))
                    .as(mode)
                    .hasMessageContaining("BMS_SMS_NAMED_AUDIENCE");
            // Left behind when the mode is switched off, it opens nothing.
            SmsSettings off =
                    SmsSettings.resolve("staging", with(mode, "egosms", null, null, null, BUSINESS, null, "customers"));
            assertThat(off.modeFor(BUSINESS_ID)).isNotEqualTo(Mode.LIVE);
        }
        assertThatThrownBy(() -> SmsSettings.resolve(
                        "production", with("live", "egosms", null, null, null, null, null, "allowlist")))
                .hasMessageContaining("BMS_SMS_NAMED_AUDIENCE");
    }

    /** The fake would record a customer's message as sent and send nothing. */
    @Test
    void namedNeedsARealProvider() {
        for (String provider : new String[] {null, "", "fake"}) {
            assertThatThrownBy(() -> SmsSettings.resolve("staging", named(provider, null, null, null, BUSINESS)))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("BMS_SMS_PROVIDER");
        }
    }

    @Test
    void namedOnStagingUsesTheChosenProvidersLiveHost() {
        for (String base : new String[] {null, EGOSMS_LIVE, EGOSMS_LIVE + "/"}) {
            SmsSettings ego = SmsSettings.resolve("staging", named("egosms", null, null, base, BUSINESS));
            assertThat(ego.mode()).isEqualTo(Mode.NAMED);
            assertThat(ego.baseUrl()).hasToString(EGOSMS_LIVE);
            assertThat(ego.liveTenants()).containsExactly(BUSINESS_ID);
            assertThat(ego.providerConfigured()).isTrue();
        }
        for (String base : new String[] {null, LIVE}) {
            SmsSettings at = SmsSettings.resolve("staging", named("africastalking", "acme", base, null, BUSINESS));
            assertThat(at.baseUrl()).hasToString(LIVE);
            assertThat(at.username()).isEqualTo("acme");
        }
        assertThat(SmsSettings.resolve(
                                "staging",
                                named("egosms", null, null, null, BUSINESS + ", 0B5E7A2C-0000-4000-8000-000000001360"))
                        .liveTenants())
                .hasSize(2);
    }

    /** The list never means "everybody": empty, a star, a slug, a shortened id or one bad entry among good ones. */
    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                "  ",
                ",",
                "*",
                "all",
                "acme-shop",
                "1-1-1-1-1",
                "0b5e7a2c00004000800000000000135",
                "{0b5e7a2c-0000-4000-8000-000000001359}",
                "0b5e7a2c-0000-4000-8000-000000001359,acme-shop",
                "0b5e7a2c-0000-4000-8000-000000001359,*"
            })
    void namedRefusesAnEmptyOrMalformedListWithoutEchoingIt(String list) {
        for (String provider : new String[] {"egosms", "africastalking"}) {
            assertThatThrownBy(() -> SmsSettings.resolve("staging", named(provider, null, null, null, list)))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("BMS_SMS_LIVE_TENANTS")
                    .hasMessageNotContaining("acme");
        }
    }

    @Test
    void aMalformedListIsRefusedInEveryModeAndAnyListInProduction() {
        for (String mode : new String[] {"off", "sink", "allowlist", ""}) {
            assertThatThrownBy(() ->
                            SmsSettings.resolve("staging", with(mode, "egosms", null, null, null, "acme-shop", null)))
                    .as(mode)
                    .hasMessageContaining("BMS_SMS_LIVE_TENANTS entry 1");
            // A good list may stay behind when the mode is switched off; it opens nothing.
            assertThat(SmsSettings.resolve("staging", with(mode, "egosms", null, null, null, BUSINESS, null))
                            .baseUrl())
                    .hasToString(EGOSMS_SANDBOX);
        }
        assertThatThrownBy(() ->
                        SmsSettings.resolve("production", with("live", "egosms", null, null, null, BUSINESS, null)))
                .hasMessageContaining("BMS_SMS_LIVE_TENANTS");
    }

    @ParameterizedTest
    @ValueSource(strings = {"production", "", "dev", "test", "preproduction"})
    void namedIsRefusedEverywhereButStaging(String environment) {
        assertThatThrownBy(() -> SmsSettings.resolve(environment, named("egosms", null, null, null, BUSINESS)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_MODE=named");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://comms-test.pahappa.net",
                "http://comms.egosms.co",
                "https://comms.egosms.co.evil.test",
                "https://comms.egosms.co@evil.test",
                "https://comms.egosms.co:8443",
                "https://comms.egosms.co/api/v1/json/",
                "https://api.africastalking.com",
                "not a url"
            })
    void namedTakesNothingButTheLiveHostOfEgoSms(String url) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", named("egosms", null, null, url, BUSINESS)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_EGOSMS_BASE_URL");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://api.sandbox.africastalking.com",
                "http://api.africastalking.com",
                "https://api.africastalking.com.evil.test",
                "https://api.africastalking.com@evil.test",
                "https://api.africastalking.com:8443",
                "https://comms.egosms.co"
            })
    void namedTakesNothingButTheLiveHostOfAfricasTalking(String url) {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", named("africastalking", "acme", url, null, BUSINESS)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_AT_BASE_URL");
    }

    /** The opening is for the chosen provider only: the other one is still held to its sandbox. */
    @Test
    void namedOpensOnlyTheChosenProvider() {
        assertThatThrownBy(() -> SmsSettings.resolve("staging", named("egosms", null, LIVE, null, BUSINESS)))
                .hasMessageContaining("BMS_SMS_AT_BASE_URL");
        assertThatThrownBy(() -> SmsSettings.resolve("staging", named("egosms", "acme", null, null, BUSINESS)))
                .hasMessageContaining("BMS_SMS_AT_USERNAME");
        assertThatThrownBy(() ->
                        SmsSettings.resolve("staging", named("africastalking", "acme", null, EGOSMS_LIVE, BUSINESS)))
                .hasMessageContaining("BMS_SMS_EGOSMS_BASE_URL");
        assertThatThrownBy(
                        () -> SmsSettings.resolve("staging", named("africastalking", "sandbox", null, null, BUSINESS)))
                .hasMessageContaining("BMS_SMS_AT_USERNAME");
    }

    /** A list on a mode that is not named does not open the live host. */
    @ParameterizedTest
    @ValueSource(strings = {"off", "sink", "allowlist", "live", ""})
    void aListWithoutTheModeNamedOpensNothing(String mode) {
        assertThatThrownBy(() -> SmsSettings.resolve(
                        "staging", with(mode, "egosms", null, null, EGOSMS_LIVE, BUSINESS, "+256700000001")))
                .hasMessageContaining("BMS_SMS_EGOSMS_BASE_URL");
    }

    @Test
    void eachBusinessHasItsOwnModeAndAnAllowListNarrowsTheListedOnes() {
        SmsSettings open = SmsSettings.resolve("staging", named("egosms", null, null, null, BUSINESS));
        assertThat(open.modeFor(BUSINESS_ID)).isEqualTo(Mode.LIVE);
        assertThat(open.modeFor(UUID.randomUUID())).isEqualTo(Mode.SINK);
        assertThat(open.modeFor(null)).isEqualTo(Mode.SINK);
        SmsSettings narrowed =
                SmsSettings.resolve("staging", with("named", "egosms", null, null, null, BUSINESS, "+256700000001"));
        assertThat(narrowed.modeFor(BUSINESS_ID)).isEqualTo(Mode.ALLOWLIST);
        assertThat(narrowed.modeFor(UUID.randomUUID())).isEqualTo(Mode.SINK);
        assertThat(narrowed.namedScope()).isNotEqualTo(open.namedScope());
        // Every other mode treats all businesses alike.
        assertThat(SmsSettings.resolve("production", both("egosms", "live", null, null))
                        .modeFor(UUID.randomUUID()))
                .isEqualTo(Mode.LIVE);
    }

    @Test
    void namedWithoutABusinessCannotBeBuiltAtAll() {
        assertThatThrownBy(() ->
                        new SmsSettings("staging", Mode.NAMED, SmsSettings.Kind.FAKE, Set.of(), 100, null, null, null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("BMS_SMS_LIVE_TENANTS");
    }

    @Test
    void theModeNamedBindsThroughTheRealPropertyNames() {
        ApplicationContextRunner staging = runner().withPropertyValues(
                        "bms.environment=staging",
                        "bms.sms.mode=named",
                        "bms.sms.provider=egosms",
                        "bms.sms.egosms.username=acme-ego",
                        "bms.sms.egosms.api-key=test-ego-key");
        staging.run(context -> assertThat(context).hasFailed());
        staging.withPropertyValues("bms.sms.live-tenants=acme-shop")
                .run(context -> assertThat(context).hasFailed());
        ApplicationContextRunner listed = staging.withPropertyValues("bms.sms.live-tenants=" + BUSINESS);
        // What compose passes when both lines are lost from .env: empty values.
        listed.withPropertyValues("bms.sms.named-audience=", "bms.sms.allowlist=")
                .run(context -> assertThat(context).hasFailed());
        listed.withPropertyValues("bms.sms.named-audience=allowlist", "bms.sms.allowlist=")
                .run(context -> assertThat(context).hasFailed());
        listed.withPropertyValues("bms.sms.named-audience=customers").run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(context.getBean(SmsSettings.class).liveTenants()).containsExactly(BUSINESS_ID);
            assertThat(context.getBean(SmsSettings.class).modeFor(BUSINESS_ID)).isEqualTo(Mode.LIVE);
        });
    }

    // ---- The same refusal, through Spring's property binding ----------------------------------

    @Configuration(proxyBeanMethods = false)
    @EnableConfigurationProperties(SmsProperties.class)
    static class GuardOnly {

        @Bean
        SmsSettings smsSettings(SmsProperties properties, @Value("${bms.environment:}") String environment) {
            return new SmsConfiguration().smsSettings(properties, environment);
        }
    }

    ApplicationContextRunner runner() {
        return new ApplicationContextRunner().withUserConfiguration(GuardOnly.class);
    }

    /** Startup test (spec section 8): a staging context with the live URL does not start, in any mode. */
    @ParameterizedTest
    @ValueSource(strings = {"off", "sink", "allowlist", "live"})
    void aStagingContextWithTheLiveUrlDoesNotStart(String mode) {
        runner().withPropertyValues(
                        "bms.environment=staging",
                        "bms.sms.mode=" + mode,
                        "bms.sms.provider=africastalking",
                        "bms.sms.africas-talking.base-url=" + LIVE,
                        "bms.sms.africas-talking.username=sandbox",
                        "bms.sms.africas-talking.api-key=test-api-key")
                .run(context -> {
                    assertThat(context).hasFailed();
                    assertThat(context.getStartupFailure()).hasStackTraceContaining("SMS configuration refused");
                    assertThat(context.getStartupFailure().toString()).doesNotContain("test-api-key");
                });
    }

    @Test
    void aStagingContextWithTheLiveAccountDoesNotStartButTheSandboxDoes() {
        runner().withPropertyValues(
                        "bms.environment=staging",
                        "bms.sms.provider=africastalking",
                        "bms.sms.africas-talking.username=acme")
                .run(context -> assertThat(context).hasFailed());
        runner().withPropertyValues(
                        "bms.environment=staging",
                        "bms.sms.provider=africastalking",
                        "bms.sms.africas-talking.base-url=" + SANDBOX,
                        "bms.sms.africas-talking.username=sandbox",
                        "bms.sms.africas-talking.api-key=test-api-key")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context.getBean(SmsSettings.class).mode()).isEqualTo(Mode.SINK);
                });
    }

    @Test
    void aProductionContextWithTheSinkOrTheFakeDoesNotStart() {
        runner().withPropertyValues("bms.environment=production", "bms.sms.mode=sink")
                .run(context -> assertThat(context).hasFailed());
        runner().withPropertyValues("bms.environment=production", "bms.sms.provider=fake")
                .run(context -> assertThat(context).hasFailed());
        runner().withPropertyValues("bms.environment=production")
                .run(context -> assertThat(context).hasNotFailed());
    }
}
