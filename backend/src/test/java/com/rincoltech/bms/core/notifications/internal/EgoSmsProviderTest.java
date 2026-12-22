package com.rincoltech.bms.core.notifications.internal;

import static com.rincoltech.bms.core.notifications.internal.AfricasTalkingSmsProviderTest.reply;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.notifications.internal.SmsProvider.Ambiguous;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.DeliveryReport;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Outcome;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Status;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Transient;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.UnreadableReport;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The EgoSMS adapter (issue #1357, ADR-207) against a local HTTP stub with fabricated answers in the shape of the
 * provider's public reference: the request, the answer mapping, the line between a clean failure and an ambiguous one,
 * the delivery report, and that no key, number, text or provider message reaches an exception or an outcome.
 */
class EgoSmsProviderTest {

    static final String KEY = "test-ego-key-0001";
    static final String TO = "+256700000001";
    static final String BODY = "Test Lender: Deposit of UGX 5,000. \"Secret-words-here\"";
    static final String CODE = "fab0000000000000000000000000000000000001";

    final ObjectMapper mapper = new ObjectMapper();

    record Seen(String method, String path, String query, String contentType, String body) {}

    HttpServer server;
    final List<Seen> seen = new CopyOnWriteArrayList<>();

    URI start(Consumer<HttpExchange> handler) throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            seen.add(new Seen(
                    exchange.getRequestMethod(),
                    exchange.getRequestURI().getPath(),
                    exchange.getRequestURI().getQuery(),
                    exchange.getRequestHeaders().getFirst("Content-Type"),
                    body));
            handler.accept(exchange);
        });
        server.start();
        return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
    }

    @AfterEach
    void stop() {
        if (server != null) {
            server.stop(0);
        }
    }

    EgoSmsProvider provider(URI base) {
        return new EgoSmsProvider(base, "acme-ego", KEY, mapper);
    }

    /** What an exception may carry: a short code of ours, never this adapter's key, the number or the text. */
    static void assertSafe(Exception e) {
        AfricasTalkingSmsProviderTest.assertSafe(e);
        assertThat(e.toString()).doesNotContain(KEY).doesNotContain("acme-ego");
    }

    /** The outcome of a send the stub answers with this status and body. */
    Outcome answered(int http, String body) throws Exception {
        URI base = start(e -> reply(e, http, body));
        try {
            return provider(base).send(TO, BODY, null, "key-1");
        } finally {
            stop();
        }
    }

    static String accepted(String cost) {
        return "{\"Status\":\"OK\",\"Cost\":" + cost + ",\"MsgFollowUpUniqueCode\":\"" + CODE + "\"}";
    }

    @Test
    void theRequestIsOneJsonMessageWithoutThePlusAndWithTheKeyOnlyInTheBody() throws Exception {
        URI base = start(e -> reply(e, 200, accepted("35")));
        Outcome outcome = provider(base).send(TO, BODY, "TESTCO", "key-1");

        assertThat(seen).hasSize(1);
        Seen request = seen.getFirst();
        assertThat(request.method()).isEqualTo("POST");
        assertThat(request.path()).isEqualTo("/api/v1/json/");
        assertThat(request.query()).isNull();
        assertThat(request.contentType()).isEqualTo("application/json");
        JsonNode sent = mapper.readTree(request.body());
        assertThat(sent).isEqualTo(mapper.readTree("""
            {"method":"SendSms","userdata":{"username":"acme-ego","password":"test-ego-key-0001"},
             "msgdata":[{"number":"256700000001","senderid":"TESTCO",
                         "message":"Test Lender: Deposit of UGX 5,000. \\"Secret-words-here\\""}]}
            """));
        assertThat(outcome).isEqualTo(new Outcome("egosms", Status.ACCEPTED, CODE, null, "UGX 35", null));

        // No sender id: the provider's default sender, no senderid at all.
        seen.clear();
        provider(base).send(TO, BODY, null, "key-2");
        assertThat(seen.getFirst().body()).doesNotContain("senderid");
    }

    @ParameterizedTest
    @CsvSource({
        "35, UGX 35, 35",
        "35.0, UGX 35, 35",
        "35.5, UGX 35.5, 36",
        "0.09, UGX 0.09, 0",
        "0, UGX 0, 0",
        "'\"35\"', UGX 35, 35"
    })
    void theCostIsTheRawStringTheCostParserReads(String cost, String raw, long minor) throws Exception {
        Outcome outcome = answered(200, accepted(cost));
        assertThat(outcome.costRaw()).isEqualTo(raw);
        assertThat(SmsCost.parse(raw)).contains(new SmsCost.Cost("UGX", minor));
    }

    /** A message the provider took is never lost over a cost or an id we cannot read. */
    @ParameterizedTest
    @ValueSource(
            strings = {"null", "-1", "1e300", "1e2147483647", "0.123456789", "\"thirty five\"", "{}", "[35]", "true"})
    void aStrangeCostOrIdIsDroppedAndTheMessageStaysAccepted(String cost) throws Exception {
        Outcome outcome = answered(200, accepted(cost).replace(CODE, "an id <b>with</b> spaces"));
        assertThat(outcome.status()).isEqualTo(Status.ACCEPTED);
        assertThat(outcome.costRaw()).isNull();
        assertThat(outcome.messageId()).isNull();
        assertThat(answered(200, "{\"Status\":\"OK\"}").status()).isEqualTo(Status.ACCEPTED);
    }

    /** Failed: certainly not taken, so never ambiguous; our code only, never the provider's words. */
    @ParameterizedTest
    @CsvSource({
        "Wrong Username or Password., provider_auth_failed",
        "Insufficient balance on your account, provider_insufficient_balance",
        "You have insufficient credits, provider_insufficient_balance",
        "Your account balance is too odd to say, provider_refused",
        "Number 256700000001 is not valid for Secret-words-here, provider_refused",
        "'', provider_refused"
    })
    void aRefusalIsACleanFailureWithACodeOfOurs(String words, String code) {
        assertThatThrownBy(() -> answered(200, "{\"Status\":\"Failed\",\"Message\":\"" + words + "\"}"))
                .isInstanceOf(Transient.class)
                .hasMessage(code)
                .hasNoCause()
                .satisfies(e -> assertSafe((Exception) e));
    }

    @Test
    void aRefusalWithoutAMessageIsStillClean() {
        assertThatThrownBy(() -> answered(200, "{\"Status\":\"Failed\"}"))
                .isInstanceOf(Transient.class)
                .hasMessage("provider_refused");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "<html>ok</html>",
                "",
                "[]",
                "{}",
                "{\"Status\":\"Queued\",\"Message\":\"Secret-words-here 256700000001\"}",
                "{\"Status\":"
            })
    void anAnswerWeCannotReadIsAmbiguous(String body) {
        assertThatThrownBy(() -> answered(200, body))
                .isInstanceOf(Ambiguous.class)
                .hasNoCause()
                .satisfies(e -> assertSafe((Exception) e));
    }

    @Test
    void httpStatusesSplitIntoCleanAndAmbiguousFailures() throws Exception {
        for (int http : new int[] {401, 403, 429, 503}) {
            assertThatThrownBy(() -> answered(http, "{}")).as("http %d", http).isInstanceOf(Transient.class);
        }
        for (int http : new int[] {408, 500, 502, 504, 520, 524}) {
            assertThatThrownBy(() -> answered(http, "{}")).as("http %d", http).isInstanceOf(Ambiguous.class);
        }
        // The provider says 200 even for a refusal: these are about the address, so the message is kept for a retry.
        for (int http : new int[] {301, 302, 400, 404, 405, 409, 410}) {
            assertThatThrownBy(() -> answered(http, "Secret-words-here 256700000001"))
                    .as("http %d", http)
                    .isInstanceOf(Transient.class)
                    .hasMessage("provider_endpoint_error")
                    .satisfies(e -> assertSafe((Exception) e));
        }
    }

    @Test
    void aSlowProviderIsCutOffAndTheOutcomeIsAmbiguous() throws Exception {
        URI base = start(e -> {
            try {
                Thread.sleep(5000);
                reply(e, 200, accepted("35"));
            } catch (InterruptedException | RuntimeException ignored) {
                // the client has gone
            }
        });
        EgoSmsProvider slow = new EgoSmsProvider(base, "acme-ego", KEY, mapper, Duration.ofMillis(400));
        long started = System.nanoTime();
        assertThatThrownBy(() -> slow.send(TO, BODY, null, "key-1"))
                .isInstanceOf(Ambiguous.class)
                .satisfies(e -> assertSafe((Exception) e));
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(4));
    }

    @Test
    void aConnectionThatCannotBeMadeIsCleanButOneThatBreaksAfterTheRequestIsAmbiguous() throws Exception {
        int port;
        try (java.net.ServerSocket probe = new java.net.ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            port = probe.getLocalPort();
        }
        assertThatThrownBy(
                        () -> provider(URI.create("http://127.0.0.1:" + port)).send(TO, BODY, null, "key-1"))
                .isInstanceOf(Transient.class)
                .satisfies(e -> assertSafe((Exception) e));
        URI base = start(HttpExchange::close);
        assertThatThrownBy(() -> provider(base).send(TO, BODY, null, "key-1"))
                .isInstanceOf(Ambiguous.class)
                .satisfies(e -> assertSafe((Exception) e));
    }

    // ---- Delivery reports ----------------------------------------------------------------------------

    DeliveryReport report(String body) throws UnreadableReport {
        return EgoSmsProvider.readDeliveryReport(body.getBytes(StandardCharsets.UTF_8), mapper);
    }

    static String reported(String code, String status) {
        return "{\"MsgFollowUpUniqueCode\":\"" + code + "\",\"number\":\"256700000101\",\"Status\":\"" + status
                + "\",\"deliveryDate\":\"2026-11-05T08:58:23.679Z\"}";
    }

    @Test
    void aSuccessReportIsDeliveredAndNeverHoldsTheNumber() throws Exception {
        DeliveryReport report = report(reported(CODE, "Success"));
        assertThat(report).isEqualTo(new DeliveryReport(CODE, "delivered", null));
        assertThat(report.toString()).doesNotContain("700000101");
        assertThat(report(reported(CODE, "success"))).isEqualTo(report);
        assertThat(report(reported(CODE, "SUCCESS"))).isEqualTo(report);
    }

    /** Only Success is documented: a failure word is counted until we know what the provider calls it. */
    @ParameterizedTest
    @ValueSource(strings = {"Failed", "Pending", "Unsuccessful", "256700000101"})
    void anyOtherStatusWordIsUnknownAndNotRepeated(String word) {
        assertThatThrownBy(() -> report(reported(CODE, word)))
                .isInstanceOf(UnreadableReport.class)
                .hasMessage("unknown_status");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                "not json",
                "[]",
                "id=ATXid_test0001&status=Success",
                "{\"Status\":\"Success\"}",
                "{\"MsgFollowUpUniqueCode\":\"fab01\"}",
                "{\"MsgFollowUpUniqueCode\":\"not an id; DROP TABLE\",\"Status\":\"Success\"}",
                "{\"MsgFollowUpUniqueCode\":{\"a\":1},\"Status\":\"Success\"}"
            })
    void aBodyWithoutAUsableIdOrStatusIsMalformed(String body) {
        assertThatThrownBy(() -> report(body))
                .isInstanceOf(UnreadableReport.class)
                .hasMessage("malformed")
                .hasNoCause();
    }
}
