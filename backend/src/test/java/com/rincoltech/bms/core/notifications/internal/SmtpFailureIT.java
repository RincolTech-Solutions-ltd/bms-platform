package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.Outbox;
import jakarta.mail.AuthenticationFailedException;
import jakarta.mail.MessagingException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.eclipse.angus.mail.smtp.SMTPSendFailedException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Why an SMTP send failed, as the outbox keeps it (ADR-187), against fake SMTP servers on this machine: one that
 * accepts and never answers (a timeout, bounded by {@code bms.notifications.smtp-timeout}), one that answers in plain
 * text where TLS is expected (port 465 is implicit TLS), and a closed port. Each failure is a short code, never the
 * provider's text, and the dispatcher records it on the row as {@code SendFailure: <code>}, which the weekly copy reads
 * as its reason (DataExportIT). Every address is fabricated.
 */
class SmtpFailureIT extends IntegrationTest {

    @Autowired
    Outbox outbox;

    @Autowired
    OutboxDispatcher dispatcher;

    @Autowired
    PlatformTransactionManager transactionManager;

    /** A fake SMTP server on a free local port; {@code greeting} null accepts and stays silent. */
    static final class FakeSmtp implements AutoCloseable {

        final ServerSocket server;
        final List<Socket> accepted = new CopyOnWriteArrayList<>();

        FakeSmtp(String greeting) throws IOException {
            server = new ServerSocket(0, 10, InetAddress.getLoopbackAddress());
            Thread accepting = new Thread(() -> {
                while (!server.isClosed()) {
                    try {
                        Socket socket = server.accept();
                        accepted.add(socket);
                        if (greeting != null) {
                            OutputStream out = socket.getOutputStream();
                            out.write(greeting.getBytes(StandardCharsets.US_ASCII));
                            out.flush();
                        }
                    } catch (IOException e) {
                        return;
                    }
                }
            });
            accepting.setDaemon(true);
            accepting.start();
        }

        int port() {
            return server.getLocalPort();
        }

        @Override
        public void close() throws IOException {
            server.close();
            for (Socket socket : accepted) {
                socket.close();
            }
        }
    }

    static SmtpEmailChannel sender(int port, Duration timeout) {
        NotificationProperties properties = new NotificationProperties(
                new NotificationProperties.Smtp("127.0.0.1", port, "u", "fabricated-01", "no-reply@example.test"),
                null,
                "");
        SmtpEmailChannel smtp = new SmtpEmailChannel(
                properties, new OutboxTemplates(), EmailLayoutTest.HOSTS, null, null, null, null, "");
        smtp.timeout(timeout);
        return smtp;
    }

    static OutboxChannel.Delivery delivery() {
        return new OutboxChannel.Delivery("test-owner@example.test", "s", "t", "test.smtp:" + UUID.randomUUID());
    }

    @Test
    void aServerThatNeverAnswersFailsAsATimeoutWithinTheSetting() throws Exception {
        try (FakeSmtp silent = new FakeSmtp(null)) {
            SmtpEmailChannel smtp = sender(silent.port(), Duration.ofMillis(500));
            Instant started = Instant.now();
            assertThatThrownBy(() -> smtp.send(delivery()))
                    .isInstanceOf(OutboxChannel.SendFailure.class)
                    .hasMessage("smtp_timeout");
            assertThat(Duration.between(started, Instant.now()))
                    .as("bounded by bms.notifications.smtp-timeout, not the 20 second default")
                    .isLessThan(Duration.ofSeconds(5));
        }
    }

    @Test
    void aServerThatAnswersInPlainTextWhereTlsIsExpectedFailsAsTls() throws Exception {
        try (FakeSmtp plain = new FakeSmtp("220 fake.example.test ESMTP\r\n")) {
            SmtpEmailChannel smtp = sender(plain.port(), Duration.ofSeconds(2));
            assertThatThrownBy(() -> smtp.send(delivery()))
                    .isInstanceOf(OutboxChannel.SendFailure.class)
                    .hasMessage("smtp_tls_failed");
        }
    }

    @Test
    void aClosedPortFailsAsAConnectionFailure() throws Exception {
        int port;
        try (ServerSocket free = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            port = free.getLocalPort();
        }
        SmtpEmailChannel smtp = sender(port, Duration.ofSeconds(2));
        assertThatThrownBy(() -> smtp.send(delivery()))
                .isInstanceOf(OutboxChannel.SendFailure.class)
                .hasMessage("smtp_connect_failed");
    }

    @Test
    void aRefusedSignInAndARejectedMessageKeepOnlyTheirCodes() {
        assertThat(SmtpEmailChannel.failure(new AuthenticationFailedException("535 fabricated")))
                .isEqualTo("smtp_auth_failed");
        assertThat(SmtpEmailChannel.failure(new SMTPSendFailedException(
                        "DATA", 550, "550 the example.test domain is not verified", null, null, null, null)))
                .as("the reply code only, never the provider's text, which names the domain")
                .isEqualTo("smtp_rejected_550");
        assertThat(SmtpEmailChannel.failure(new MessagingException("anything else")))
                .isEqualTo("smtp_failed");
    }

    @Test
    void theDispatcherRecordsTheTimeoutOnTheRowAndRetriesIt() throws Exception {
        String key = "test.smtp:" + UUID.randomUUID();
        new TransactionTemplate(transactionManager)
                .executeWithoutResult(status -> outbox.enqueue(new Outbox.Message(
                        Outbox.EMAIL,
                        "test-owner@example.test",
                        "onboarding.operator_alert",
                        Map.of(
                                "reference", "A-TEST0002",
                                "business_name", "Test Smtp Shop",
                                "modules", "retail",
                                "portal_url", "https://localhost/platform/applications/x"),
                        key)));
        try (FakeSmtp silent = new FakeSmtp(null)) {
            SmtpEmailChannel smtp = sender(silent.port(), Duration.ofMillis(500));
            // Only this row goes to the silent server. The claim takes the oldest due rows first, and earlier tests
            // leave email rows pending (no sender is on in tests), so those are deferred an hour each, never claimed
            // twice, until the run reaches this row.
            OutboxChannel ours = new OutboxChannel() {
                @Override
                public String channel() {
                    return Outbox.EMAIL;
                }

                @Override
                public boolean enabled() {
                    return true;
                }

                @Override
                public Result send(Delivery delivery) throws Exception {
                    return key.equals(delivery.idempotencyKey())
                            ? smtp.send(delivery)
                            : Result.deferred(Instant.now().plus(Duration.ofHours(1)));
                }
            };
            Instant deadline = Instant.now().plus(Duration.ofMinutes(2));
            while (attempts(key) == 0 && Instant.now().isBefore(deadline)) {
                if (dispatcher.dispatch(List.of(ours), 200) == 0) {
                    break;
                }
            }
        }
        Map<String, Object> row = TestDatabase.owner()
                .sql("SELECT status, attempts, last_error FROM notification_outbox WHERE idempotency_key = ?")
                .param(key)
                .query()
                .singleRow();
        assertThat(row.get("attempts")).isEqualTo(1);
        assertThat(row.get("last_error")).isEqualTo("SendFailure: smtp_timeout");
        assertThat(row.get("status")).as("a timeout is retried at the backoff").isEqualTo("pending");
    }

    int attempts(String key) {
        return TestDatabase.owner()
                .sql("SELECT attempts FROM notification_outbox WHERE idempotency_key = ?")
                .param(key)
                .query(Integer.class)
                .single();
    }
}
