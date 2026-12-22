package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.kernel.PhoneNumbers;
import java.net.URI;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * The SMS channel's resolved settings and the startup guard that makes a real send from the wrong
 * place impossible (ADR-036 decision 4, FR-NTF-12, FR-NTF-18, spec section 4.4). {@link #resolve}
 * throws {@link IllegalStateException} at start, whatever the mode, for each of these:
 *
 * <ul>
 *   <li>outside production (staging, a laptop, an unset {@code BMS_ENVIRONMENT}): any
 *       {@code BMS_SMS_AT_BASE_URL} other than the provider's sandbox host, and any
 *       {@code BMS_SMS_AT_USERNAME} other than the sandbox account, even with the mode {@code off}
 *       or {@code sink}, because an allow-list on the live URL is still a real send; the same for a
 *       {@code BMS_SMS_EGOSMS_BASE_URL} other than the EgoSMS sandbox host (its sandbox has accounts of
 *       its own, so there is no one account name to hold it to), whichever provider is chosen. The mode {@code named},
 *       below, is the one exception;
 *   <li>mode {@code live} anywhere but production;
 *   <li>mode {@code named} (ADR-208) anywhere but staging, without a business in {@code BMS_SMS_LIVE_TENANTS}, without a
 *       real provider chosen, or without {@code BMS_SMS_NAMED_AUDIENCE} saying who may be texted: {@code allowlist} needs a
 *       number in {@code BMS_SMS_ALLOWLIST}, {@code customers} needs that list empty, so that no single lost or mistyped
 *       line turns a test on our own number into texts to customers. In this mode alone, and for the chosen provider alone, the live host
 *       and a live account are accepted, and then nothing but the live host is;
 *   <li>an entry of {@code BMS_SMS_LIVE_TENANTS} that is not a full id (a slug, {@code *}) or an unknown audience, in every
 *       mode, and either of the two at all in production, where it would read as a limit that is not there;
 *   <li>production: mode {@code sink}, the recording fake provider, and (when it can send) the
 *       sandbox URL or account of the chosen provider;
 *   <li>a provider name or a mode that is not one of the known ones, and an allow-list entry that is
 *       not a number we send to.
 * </ul>
 *
 * The credentials of both providers may be set together; {@code baseUrl}, {@code username} and
 * {@code apiKey} here are the chosen provider's (ADR-207). Messages name the variable and never
 * print a value, a number or a key.
 */
record SmsSettings(
        String environment,
        Mode mode,
        Kind provider,
        Set<String> allowlist,
        int platformDailyCap,
        URI baseUrl,
        String username,
        String apiKey,
        Set<UUID> liveTenants,
        Audience audience) {

    /** Fails closed however it is built: the mode {@code named} without a business or a stated audience does not exist. */
    SmsSettings {
        liveTenants = Set.copyOf(liveTenants);
        if (mode == Mode.NAMED && liveTenants.isEmpty()) {
            throw refuse("BMS_SMS_MODE=named needs at least one business id in BMS_SMS_LIVE_TENANTS");
        }
        if (mode == Mode.NAMED && audience == null) {
            throw refuse("BMS_SMS_MODE=named needs BMS_SMS_NAMED_AUDIENCE, allowlist or customers");
        }
        if (mode == Mode.NAMED && audience == Audience.ALLOWLIST && allowlist.isEmpty()) {
            throw refuse("BMS_SMS_NAMED_AUDIENCE=allowlist needs at least one number in BMS_SMS_ALLOWLIST");
        }
        if (mode == Mode.NAMED && audience == Audience.CUSTOMERS && !allowlist.isEmpty()) {
            throw refuse("BMS_SMS_NAMED_AUDIENCE=customers needs BMS_SMS_ALLOWLIST empty");
        }
    }

    /** Every mode but {@code named}: no business is listed. */
    SmsSettings(
            String environment,
            Mode mode,
            Kind provider,
            Set<String> allowlist,
            int platformDailyCap,
            URI baseUrl,
            String username,
            String apiKey) {
        this(environment, mode, provider, allowlist, platformDailyCap, baseUrl, username, apiKey, Set.of(), null);
    }

    private static final Pattern UUID_FORM =
            Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    static final String SANDBOX_HOST = "api.sandbox.africastalking.com";
    static final String SANDBOX_USERNAME = "sandbox";
    static final String LIVE_HOST = "api.africastalking.com";
    static final String EGOSMS_SANDBOX_HOST = "comms-test.pahappa.net";
    static final String EGOSMS_LIVE_HOST = "comms.egosms.co";
    static final int DEFAULT_PLATFORM_DAILY_CAP = 2000;

    enum Mode {
        OFF,
        SINK,
        ALLOWLIST,
        /** Staging only: real messages for the businesses in {@code BMS_SMS_LIVE_TENANTS}, the sink for the rest (ADR-208). */
        NAMED,
        LIVE;

        /** Allowlist, named and live can reach a real phone; off and sink cannot. */
        boolean sending() {
            return this == ALLOWLIST || this == NAMED || this == LIVE;
        }

        String key() {
            return name().toLowerCase(Locale.ROOT);
        }
    }

    /** Whom a listed business may text in the mode {@code named}. There is no default (ADR-208). */
    enum Audience {
        /** Only the numbers in {@code BMS_SMS_ALLOWLIST}: the test on our own number. */
        ALLOWLIST,
        /** The business's own customers. */
        CUSTOMERS
    }

    enum Kind {
        NONE,
        AFRICASTALKING,
        EGOSMS,
        FAKE
    }

    /** True when the provider can be reached: a username, a key and a base URL are all set. */
    boolean providerConfigured() {
        return switch (provider) {
            case NONE -> false;
            case FAKE -> true;
            case AFRICASTALKING, EGOSMS -> present(username) && present(apiKey) && baseUrl != null;
        };
    }

    /**
     * What this configuration does with one business's messages. Every mode treats all businesses alike except
     * {@code named}: a business that is not listed (or not known, null) is in the sink; a listed one is limited to
     * {@code BMS_SMS_ALLOWLIST}, and live only when the audience says {@code customers}. Never {@code named} itself.
     */
    Mode modeFor(UUID tenantId) {
        if (mode != Mode.NAMED) {
            return mode;
        }
        if (tenantId == null || !liveTenants.contains(tenantId)) {
            return Mode.SINK;
        }
        return audience == Audience.CUSTOMERS ? Mode.LIVE : Mode.ALLOWLIST;
    }

    /**
     * What the mode {@code named} covers: the provider and its host, whether it can send, the businesses, the audience and the
     * numbers.
     * A change of any of them is a new start, which drops the queued rows. It holds numbers, so only its keyed hash leaves
     * the application.
     */
    String namedScope() {
        return String.join(
                "|",
                provider.name(),
                baseUrl == null ? "" : baseUrl.toString(),
                providerConfigured() ? "set" : "unset",
                new TreeSet<>(liveTenants).toString(),
                String.valueOf(audience),
                new TreeSet<>(allowlist).toString());
    }

    static SmsSettings resolve(String environment, SmsProperties p) {
        String env = environment == null ? "" : environment.trim().toLowerCase(Locale.ROOT);
        boolean production = env.equals("production");
        boolean staging = env.equals("staging");

        Mode mode = mode(p.mode(), staging);
        Kind kind = kind(p.provider());
        String username = trimmed(p.africasTalking().username());
        String rawBase = trimmed(p.africasTalking().baseUrl());
        String egoBase = trimmed(p.egosms().baseUrl());

        boolean sandboxHost = rawBase != null && isHost(rawBase, SANDBOX_HOST);
        boolean egoSandboxHost = egoBase != null && isHost(egoBase, EGOSMS_SANDBOX_HOST);
        boolean sandboxUser = SANDBOX_USERNAME.equals(username);

        Set<UUID> liveTenants = liveTenants(p.liveTenants());
        Set<String> numbers = allowlist(p.allowlist());
        Audience audience = audience(p.namedAudience());
        boolean named = mode == Mode.NAMED;
        if (named && !staging) {
            throw refuse("BMS_SMS_MODE=named is allowed only when BMS_ENVIRONMENT=staging");
        }
        if (named && (kind == Kind.NONE || kind == Kind.FAKE)) {
            // The fake would record a customer's message as sent and send nothing.
            throw refuse("BMS_SMS_MODE=named needs BMS_SMS_PROVIDER, africastalking or egosms");
        }
        if (named && numbers.isEmpty() && trimmed(p.allowlist()) != null) {
            // Separators only: somebody meant to name a number, so it must not read as an empty list.
            throw refuse("BMS_SMS_ALLOWLIST is set but holds no number");
        }
        if (production && (!liveTenants.isEmpty() || audience != null)) {
            throw refuse("BMS_SMS_LIVE_TENANTS and BMS_SMS_NAMED_AUDIENCE are for BMS_SMS_MODE=named on staging; they"
                    + " limit nothing in production");
        }
        // The only opening outside production (ADR-208): the chosen provider, in the mode named, on its live host.
        boolean atLive = named && kind == Kind.AFRICASTALKING;
        boolean egoLive = named && kind == Kind.EGOSMS;
        if (atLive) {
            if (rawBase != null && !isHost(rawBase, LIVE_HOST)) {
                throw refuse("BMS_SMS_AT_BASE_URL must be the Africa's Talking live host, or unset, with"
                        + " BMS_SMS_MODE=named");
            }
            if (sandboxUser) {
                throw refuse("BMS_SMS_AT_USERNAME must not be the sandbox account with BMS_SMS_MODE=named");
            }
        }
        if (egoLive && egoBase != null && !isHost(egoBase, EGOSMS_LIVE_HOST)) {
            throw refuse("BMS_SMS_EGOSMS_BASE_URL must be the EgoSMS live host, or unset, with BMS_SMS_MODE=named");
        }

        if (!production) {
            if (rawBase != null && !sandboxHost && !atLive) {
                throw refuse(
                        "BMS_SMS_AT_BASE_URL must be the Africa's Talking sandbox host outside production, in every"
                                + " mode (BMS_ENVIRONMENT is not production)");
            }
            if (username != null && !sandboxUser && !atLive) {
                throw refuse("BMS_SMS_AT_USERNAME must be the sandbox account outside production, in every mode"
                        + " (BMS_ENVIRONMENT is not production)");
            }
            if (egoBase != null && !egoSandboxHost && !egoLive) {
                throw refuse("BMS_SMS_EGOSMS_BASE_URL must be the EgoSMS sandbox host outside production, in every mode"
                        + " (BMS_ENVIRONMENT is not production)");
            }
            if (mode == Mode.LIVE) {
                throw refuse("BMS_SMS_MODE=live is allowed only when BMS_ENVIRONMENT=production");
            }
        } else {
            if (mode == Mode.SINK) {
                throw refuse("BMS_SMS_MODE=sink is not allowed in production");
            }
            if (kind == Kind.FAKE) {
                throw refuse("BMS_SMS_PROVIDER=fake is not allowed in production");
            }
            if (kind != Kind.EGOSMS && mode.sending() && (sandboxHost || sandboxUser)) {
                throw refuse("production must not send through the Africa's Talking sandbox host or account");
            }
            if (kind == Kind.EGOSMS && mode.sending() && egoSandboxHost) {
                throw refuse("production must not send through the EgoSMS sandbox host");
            }
        }

        URI base = null;
        String apiKey = p.africasTalking().apiKey();
        if (kind == Kind.AFRICASTALKING) {
            base = base("BMS_SMS_AT_BASE_URL", rawBase, production || named ? LIVE_HOST : SANDBOX_HOST);
        } else if (kind == Kind.EGOSMS) {
            base = base(
                    "BMS_SMS_EGOSMS_BASE_URL", egoBase, production || named ? EGOSMS_LIVE_HOST : EGOSMS_SANDBOX_HOST);
            if (!base.getRawPath().isEmpty() || base.getRawQuery() != null || base.getRawFragment() != null) {
                // Their documentation prints the whole endpoint; the adapter adds the path itself.
                throw refuse("BMS_SMS_EGOSMS_BASE_URL must be the host only, without a path");
            }
            username = p.egosms().username();
            apiKey = p.egosms().apiKey();
        }
        int cap = p.platformDailyCap() == null ? DEFAULT_PLATFORM_DAILY_CAP : p.platformDailyCap();
        if (cap < 0) {
            throw refuse("BMS_SMS_PLATFORM_DAILY_CAP must be 0 or more");
        }
        return new SmsSettings(
                env, mode, kind, numbers, cap, base, trimmed(username), trimmed(apiKey), liveTenants, audience);
    }

    /** The chosen provider's base URL without a trailing slash, or the default host's; https and no user info. */
    private static URI base(String variable, String raw, String defaultHost) {
        String chosen = raw != null ? raw : "https://" + defaultHost;
        URI base;
        try {
            base = URI.create(chosen.endsWith("/") ? chosen.substring(0, chosen.length() - 1) : chosen);
        } catch (IllegalArgumentException e) {
            throw refuse(variable + " is not a URL");
        }
        if (!"https".equalsIgnoreCase(base.getScheme()) || base.getHost() == null || base.getRawUserInfo() != null) {
            throw refuse(variable + " must be an https URL without user info");
        }
        return base;
    }

    private static Mode mode(String raw, boolean staging) {
        String m = trimmed(raw);
        if (m == null) {
            return staging ? Mode.SINK : Mode.OFF;
        }
        return switch (m.toLowerCase(Locale.ROOT)) {
            case "off" -> Mode.OFF;
            case "sink" -> Mode.SINK;
            case "allowlist" -> Mode.ALLOWLIST;
            case "named" -> Mode.NAMED;
            case "live" -> Mode.LIVE;
            default -> throw refuse("BMS_SMS_MODE is not one of off, sink, allowlist, named, live");
        };
    }

    private static Audience audience(String raw) {
        String a = trimmed(raw);
        if (a == null) {
            return null;
        }
        return switch (a.toLowerCase(Locale.ROOT)) {
            case "allowlist" -> Audience.ALLOWLIST;
            case "customers" -> Audience.CUSTOMERS;
            default -> throw refuse("BMS_SMS_NAMED_AUDIENCE is not one of allowlist, customers");
        };
    }

    private static Kind kind(String raw) {
        String k = trimmed(raw);
        if (k == null) {
            return Kind.NONE;
        }
        return switch (k.toLowerCase(Locale.ROOT)) {
            case "africastalking" -> Kind.AFRICASTALKING;
            case "egosms" -> Kind.EGOSMS;
            case "fake" -> Kind.FAKE;
            default -> throw refuse("BMS_SMS_PROVIDER is not one of africastalking, egosms, fake");
        };
    }

    private static Set<String> allowlist(String raw) {
        Set<String> numbers = new LinkedHashSet<>();
        if (trimmed(raw) == null) {
            return numbers;
        }
        int entry = 0;
        for (String part : raw.split("[,;\\s]+")) {
            if (part.isBlank()) {
                continue;
            }
            entry++;
            int position = entry;
            numbers.add(PhoneNumbers.forSms(part)
                    .orElseThrow(() -> refuse("BMS_SMS_ALLOWLIST entry " + position + " is not a number we send to")));
        }
        return Set.copyOf(numbers);
    }

    /** Full ids only: a slug, a star or a shortened id (which {@code UUID.fromString} takes) is refused, never skipped. */
    private static Set<UUID> liveTenants(String raw) {
        Set<UUID> ids = new LinkedHashSet<>();
        if (trimmed(raw) == null) {
            return ids;
        }
        int entry = 0;
        for (String part : raw.split("[,;\\s]+")) {
            if (part.isBlank()) {
                continue;
            }
            entry++;
            if (!UUID_FORM.matcher(part).matches()) {
                throw refuse("BMS_SMS_LIVE_TENANTS entry " + entry + " is not a business id (a full UUID)");
            }
            ids.add(UUID.fromString(part));
        }
        return ids;
    }

    /** Exactly this host over https, with no user info, and the default port: no look-alike passes. */
    static boolean isHost(String url, String host) {
        try {
            URI uri = URI.create(url);
            return "https".equalsIgnoreCase(uri.getScheme())
                    && host.equalsIgnoreCase(uri.getHost())
                    && uri.getRawUserInfo() == null
                    && (uri.getPort() == -1 || uri.getPort() == 443);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static String trimmed(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }

    private static boolean present(String s) {
        return s != null && !s.isBlank();
    }

    private static IllegalStateException refuse(String message) {
        return new IllegalStateException("SMS configuration refused: " + message);
    }

    @Override
    public String toString() {
        return "SmsSettings[environment=" + environment + ", mode=" + mode + ", provider=" + provider + "]";
    }
}
