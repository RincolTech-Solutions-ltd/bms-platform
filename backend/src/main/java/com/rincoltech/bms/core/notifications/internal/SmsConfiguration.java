package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.kernel.BusinessClock;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.ObjectMapper;

/**
 * Wires the SMS channel (ADR-036). The settings bean is where the startup guard runs: a
 * configuration that could text a real phone from the wrong place (spec section 4.4) stops the
 * application from starting, in every mode. The provider follows the mode: {@code off} has none,
 * {@code sink} the non-sending sink, {@code allowlist} the real provider for the listed numbers and
 * the sink for the rest, {@code named} the real provider for the listed businesses and the sink for every other one
 * ({@link SmsProviderRef}, ADR-208), {@code live} the real provider. A real provider with unset keys is no
 * provider: the channel is off and its rows stay pending, as email is without its SMTP values.
 */
@Configuration(proxyBeanMethods = false)
class SmsConfiguration {

    private static final Logger log = LoggerFactory.getLogger(SmsConfiguration.class);

    @Bean
    SmsSettings smsSettings(SmsProperties properties, @Value("${bms.environment:}") String environment) {
        SmsSettings settings = SmsSettings.resolve(environment, properties);
        log.info(
                "SMS channel: environment={} mode={} provider={} credentials={}",
                settings.environment().isBlank() ? "unset" : settings.environment(),
                settings.mode().key(),
                settings.provider().name().toLowerCase(java.util.Locale.ROOT),
                settings.providerConfigured() ? "set" : "unset");
        if (settings.mode() == SmsSettings.Mode.NAMED) {
            log.warn(
                    "SMS mode named: real messages for {} named business(es), to {}; every other business is in the"
                            + " sink",
                    settings.liveTenants().size(),
                    settings.audience() == SmsSettings.Audience.CUSTOMERS
                            ? "their customers"
                            : settings.allowlist().size() + " allow-listed number(s) only");
        }
        return settings;
    }

    /**
     * The one provider of this run, shared by the channel and the test message, and the one way to it: a caller has to say
     * whose message it is. In the mode {@code named} a business that is not listed gets a sink, which holds no client and
     * no address, so its message cannot reach the real provider whatever the caller does next (ADR-208).
     */
    static final class SmsProviderRef {

        private final SmsSettings settings;
        private final SmsProvider provider;

        SmsProviderRef(SmsSettings settings, SmsProvider provider) {
            this.settings = settings;
            this.provider = provider;
        }

        /** False when the channel cannot send at all: the mode {@code off}, or unset keys. */
        boolean configured() {
            return provider != null;
        }

        /** The provider for this business's messages, or null when {@link #configured()} is false. */
        SmsProvider forTenant(UUID tenantId) {
            boolean unlisted =
                    settings.mode() == SmsSettings.Mode.NAMED && settings.modeFor(tenantId) == SmsSettings.Mode.SINK;
            return provider != null && unlisted ? new SinkSmsProvider() : provider;
        }
    }

    @Bean
    SmsProviderRef smsProviderRef(SmsSettings settings, ObjectMapper mapper) {
        return new SmsProviderRef(settings, providerFor(settings, mapper));
    }

    @Bean
    OutboxChannel smsOutboxChannel(
            JdbcClient jdbc,
            PlatformTransactionManager transactionManager,
            SmsSettings settings,
            OutboxTemplates templates,
            BusinessClock clock,
            SmsTenantConfig tenantConfig,
            TenantJobs tenantJobs,
            SmsRecipientHash hasher,
            Outbox outbox,
            SmsProviderRef providerRef) {
        if (!providerRef.configured()
                && settings.mode() != SmsSettings.Mode.OFF
                && settings.mode() != SmsSettings.Mode.SINK) {
            log.warn(
                    "SMS mode {} but no provider is configured: the SMS sender stays off and rows stay pending",
                    settings.mode().key());
        }
        return new SmsOutboxChannel(
                jdbc,
                transactionManager,
                settings,
                providerRef,
                templates,
                clock,
                tenantConfig,
                tenantJobs,
                hasher,
                outbox);
    }

    /**
     * The provider for a resolved configuration, or null when the channel cannot send. For the mode {@code named} it is the
     * one of the listed businesses (behind the allow-list unless the audience is their customers), so only {@link SmsProviderRef} may hold it.
     */
    static SmsProvider providerFor(SmsSettings settings, ObjectMapper mapper) {
        return switch (settings.mode()) {
            case OFF -> null;
            case SINK -> new SinkSmsProvider();
            case ALLOWLIST, NAMED, LIVE -> {
                SmsProvider real = real(settings, mapper);
                boolean everyNumber = settings.mode() == SmsSettings.Mode.LIVE
                        || (settings.mode() == SmsSettings.Mode.NAMED
                                && settings.audience() == SmsSettings.Audience.CUSTOMERS);
                yield real == null || everyNumber
                        ? real
                        : new AllowlistSmsProvider(real, new SinkSmsProvider(), settings.allowlist());
            }
        };
    }

    private static SmsProvider real(SmsSettings settings, ObjectMapper mapper) {
        return switch (settings.provider()) {
            case NONE -> null;
            case FAKE -> new RecordingSmsProvider();
            case AFRICASTALKING ->
                settings.providerConfigured()
                        ? new AfricasTalkingSmsProvider(
                                settings.baseUrl(), settings.username(), settings.apiKey(), mapper)
                        : null;
            case EGOSMS ->
                settings.providerConfigured()
                        ? new EgoSmsProvider(settings.baseUrl(), settings.username(), settings.apiKey(), mapper)
                        : null;
        };
    }
}
