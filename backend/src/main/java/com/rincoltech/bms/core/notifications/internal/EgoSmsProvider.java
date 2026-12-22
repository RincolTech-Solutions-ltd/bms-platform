package com.rincoltech.bms.core.notifications.internal;

import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * EgoSMS (Pahappa, Uganda) over its JSON endpoint (issue #1357, ADR-207): one POST per message with the account, the API
 * key, the number, the text and an optional sender id all in the body, so the body is never logged. The provider answers
 * HTTP 200 for a refusal too, with {@code Status} {@code OK} or {@code Failed}. There is no idempotency key; the line
 * between "certainly not sent" and "maybe sent" is {@link SmsHttp}'s, as for Africa's Talking.
 *
 * <p>{@code Failed} means the provider did not take the message, so it is never {@link Ambiguous}. It carries free text
 * and no code. The text is only matched against a few words to choose a code of ours for the operator, and is never
 * stored, logged or put into an exception. Every refusal is {@link Transient}, also one we do not recognise: the outbox
 * tries three times at most and then marks the row failed, nothing was sent so a retry cannot text twice, and a failed
 * row (unlike a rejected one) can still be sent again by the operator once the cause is fixed.
 */
final class EgoSmsProvider implements SmsProvider {

    static final String NAME = "egosms";

    /** The follow-up code: 40 or 32 hexadecimal characters in the provider's reference; any plain id is kept. */
    private static final Pattern MESSAGE_ID = Pattern.compile("^[A-Za-z0-9_.:-]{1,100}$");

    private static final Pattern NO_CREDIT =
            Pattern.compile("\\b(insufficient|inadequate|not enough|low|no)\\b.{0,40}\\b(balance|credits?|funds)\\b");

    private final URI endpoint;
    private final String username;
    private final String apiKey;
    private final ObjectMapper mapper;
    private final SmsHttp http;

    EgoSmsProvider(URI base, String username, String apiKey, ObjectMapper mapper) {
        this(base, username, apiKey, mapper, SmsHttp.TOTAL_TIMEOUT);
    }

    /** The total time is a parameter only so a test can cut a slow server off in a fraction of a second. */
    EgoSmsProvider(URI base, String username, String apiKey, ObjectMapper mapper, Duration total) {
        this.endpoint = URI.create(base + "/api/v1/json/");
        this.username = username;
        this.apiKey = apiKey;
        this.mapper = mapper;
        this.http = new SmsHttp(total);
    }

    @Override
    public String name() {
        return NAME;
    }

    @Override
    public Outcome send(String to, String body, String senderId, String clientRef) throws Transient, Ambiguous {
        Map<String, Object> message = new LinkedHashMap<>();
        // International form without the plus.
        message.put("number", to.startsWith("+") ? to.substring(1) : to);
        message.put("message", body);
        if (senderId != null && !senderId.isBlank()) {
            message.put("senderid", senderId);
        }
        String json = mapper.writeValueAsString(Map.of(
                "method",
                "SendSms",
                "userdata",
                Map.of("username", username, "password", apiKey),
                "msgdata",
                List.of(message)));
        HttpResponse<String> response = http.send(HttpRequest.newBuilder(endpoint)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json, StandardCharsets.UTF_8)));
        return read(response.statusCode(), response.body());
    }

    Outcome read(int http, String body) throws Transient, Ambiguous {
        SmsHttp.refuseFailure(http);
        if (http / 100 == 5 || http == 408) {
            // Any other server or proxy error, or a timeout in front of the provider, comes after the request was
            // written.
            throw new Ambiguous("provider_http_" + http);
        }
        if (http / 100 != 2) {
            // The provider answers 200 even for a refusal, so a redirect, a 400 or a 404 is about the address or
            // a proxy, never about this message: keep the row so it can go once the address is right, and tell the
            // operator.
            throw new Transient("provider_endpoint_error");
        }
        JsonNode answer;
        try {
            answer = mapper.readTree(body);
        } catch (RuntimeException e) {
            throw new Ambiguous("provider_unreadable_answer");
        }
        String status = answer.path("Status").asString("").strip();
        if (status.equalsIgnoreCase("Failed")) {
            throw new Transient(refusal(answer.path("Message").asString("")));
        }
        if (!status.equalsIgnoreCase("OK")) {
            throw new Ambiguous("provider_unknown_status");
        }
        String id = answer.path("MsgFollowUpUniqueCode").asString("").strip();
        // The answer says nothing about segments; ours are in the delivery log.
        return new Outcome(
                NAME,
                Status.ACCEPTED,
                MESSAGE_ID.matcher(id).matches() ? id : null,
                null,
                cost(answer.path("Cost")),
                null);
    }

    /** A code of ours for the provider's words. The words are never returned: they could quote a number or the text. */
    static String refusal(String message) {
        String words = message.toLowerCase(Locale.ROOT);
        if (words.contains("wrong username or password")) {
            return "provider_auth_failed";
        }
        return NO_CREDIT.matcher(words).find() ? "provider_insufficient_balance" : "provider_refused";
    }

    /**
     * The cost as the {@code UGX 35} string {@link SmsCost} parses. The provider gives a bare number, whole or
     * fractional, in the account's credit, which is Uganda shillings; anything that is not a plain amount gives null, so a
     * message the provider took is never lost over its cost.
     */
    private static String cost(JsonNode node) {
        String raw = node.isNumber() || node.isString() ? node.asString().strip() : "";
        if (raw.isEmpty() || raw.length() > 40) {
            return null;
        }
        try {
            BigDecimal amount = new BigDecimal(raw).stripTrailingZeros();
            boolean plain =
                    amount.signum() >= 0 && amount.scale() <= 8 && amount.precision() - (long) amount.scale() <= 12;
            return plain ? "UGX " + amount.toPlainString() : null;
        } catch (NumberFormatException | ArithmeticException e) {
            return null;
        }
    }

    /**
     * Reads one delivery report (ADR-207 decision 4): a JSON object with {@code MsgFollowUpUniqueCode}, {@code number},
     * {@code Status} and {@code deliveryDate}. Only the code and the status are read: the number is never read, kept or
     * logged. {@code Success} (in any case, as {@code OK} and {@code Failed} are read) is the only status word the
     * provider documents, so it is the only one mapped; every other word, a failure included, is counted as unknown
     * until we have seen what it is.
     *
     * @throws UnreadableReport {@code malformed} without a usable id or status, {@code unknown_status} for another word
     */
    static DeliveryReport readDeliveryReport(byte[] body, ObjectMapper mapper) throws UnreadableReport {
        JsonNode report;
        try {
            report = mapper.readTree(body);
        } catch (RuntimeException e) {
            throw new UnreadableReport("malformed");
        }
        String id = report.path("MsgFollowUpUniqueCode").asString("").strip();
        String status = report.path("Status").asString("").strip();
        if (!MESSAGE_ID.matcher(id).matches() || status.isEmpty()) {
            throw new UnreadableReport("malformed");
        }
        if (!status.equalsIgnoreCase("Success")) {
            throw new UnreadableReport("unknown_status");
        }
        return new DeliveryReport(id, "delivered", null);
    }
}
