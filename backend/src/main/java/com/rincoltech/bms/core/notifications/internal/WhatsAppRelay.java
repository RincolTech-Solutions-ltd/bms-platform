package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.kernel.BusinessClock;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * The WhatsApp relay (issue #1144, ADR-170). The platform holds no WhatsApp sender, so a {@link Outbox#WHATSAPP} row waits,
 * pending, for our business line's sender, which polls here with {@code BMS_WHATSAPP_RELAY_TOKEN}. It claims rows through the
 * outbox's own definer functions, so a claimed row carries the dispatcher's lease, attempt count, backoff and expiry: a sender
 * that dies mid-send leaves the row to come back after the lease, and one that fails three times leaves it in the operator's
 * list of failures. Each claimed row comes with its text, rendered from the template now, and a signed download link per
 * file, valid for a day; a file is read for the row's own tenant through the {@link EmailAttachments} source of its kind, and
 * only while the row is pending. Nothing here logs a number, a text or a token.
 */
@Service
class WhatsAppRelay {

    private static final Logger log = LoggerFactory.getLogger(WhatsAppRelay.class);

    /** A relay token shorter than this is treated as unset: the routes stay off rather than guessable. */
    static final int MIN_TOKEN = 32;

    /** How long a claimed row is held for the sender before it is due again. */
    static final Duration LEASE = Duration.ofMinutes(10);

    /** How long a file link works. */
    static final Duration LINK_LIFE = Duration.ofHours(24);

    static final int MAX_BATCH = 20;

    private static final Pattern ERROR = Pattern.compile("[a-z0-9_]{1,40}");
    private static final TypeReference<Map<String, String>> PARAMS = new TypeReference<>() {};

    private final JdbcClient jdbc;
    private final TransactionTemplate transactions;
    private final OutboxTemplates templates;
    private final ObjectProvider<EmailAttachments> files;
    private final BusinessClock clock;
    private final ObjectMapper mapper;
    private final byte[] token;

    WhatsAppRelay(
            JdbcClient jdbc,
            TransactionTemplate transactions,
            OutboxTemplates templates,
            ObjectProvider<EmailAttachments> files,
            BusinessClock clock,
            ObjectMapper mapper,
            @Value("${bms.notifications.whatsapp-relay.token:}") String token) {
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.templates = templates;
        this.files = files;
        this.clock = clock;
        this.mapper = mapper;
        String t = token == null ? "" : token.strip();
        if (!t.isEmpty() && t.length() < MIN_TOKEN) {
            log.warn("BMS_WHATSAPP_RELAY_TOKEN is shorter than {} characters; the WhatsApp relay is off", MIN_TOKEN);
        }
        this.token = t.length() < MIN_TOKEN ? new byte[0] : t.getBytes(StandardCharsets.UTF_8);
    }

    /** True when a token is configured. */
    boolean on() {
        return token.length > 0;
    }

    /** The presented token, compared in constant time; false when the relay is off. */
    boolean accepts(String presented) {
        return on()
                && presented != null
                && MessageDigest.isEqual(sha256(token), sha256(presented.strip().getBytes(StandardCharsets.UTF_8)));
    }

    /** A file of a claimed row: its name, type and the path to fetch it with. */
    record File(String name, String contentType, String path) {}

    /** A claimed row: send {@code text} with the files to {@code to}, then report the result with {@code id}. */
    record Claimed(UUID id, String to, String text, List<File> files, int attempt) {

        @Override
        public String toString() {
            return "Claimed[id=" + id + ", files=" + files.size() + "]";
        }
    }

    /** Claims up to {@code max} due rows, each in its own short transaction, as the dispatcher does. */
    List<Claimed> claim(int max) {
        List<Claimed> out = new ArrayList<>();
        int limit = Math.max(1, Math.min(max, MAX_BATCH));
        while (out.size() < limit) {
            Instant now = clock.now();
            Optional<Claimed> row =
                    transactions.execute(status -> jdbc.sql("SELECT id, recipient, template_key, params, attempts"
                                    + " FROM notification_outbox_claim(?, ?, ?, ?)")
                            .params(
                                    new String[] {Outbox.WHATSAPP},
                                    OutboxDispatcher.MAX_ATTEMPTS,
                                    Timestamp.from(now),
                                    Timestamp.from(now.plus(LEASE)))
                            .query((rs, n) -> claimed(
                                    rs.getObject("id", UUID.class),
                                    rs.getString("recipient"),
                                    rs.getString("template_key"),
                                    rs.getString("params"),
                                    rs.getInt("attempts"),
                                    now))
                            .optional());
            if (row == null || row.isEmpty()) {
                break;
            }
            out.add(row.get());
        }
        return out;
    }

    private Claimed claimed(UUID id, String to, String templateKey, String params, int attempt, Instant now) {
        Map<String, String> values = mapper.readValue(params, PARAMS);
        String text = templates.render(Outbox.WHATSAPP, templateKey, values).text();
        List<File> list = new ArrayList<>();
        long expires = now.plus(LINK_LIFE).getEpochSecond();
        int n = 0;
        for (String param : List.of(EmailAttachments.PARAM, EmailAttachments.SECOND_PARAM)) {
            n++;
            String ref = values.get(param);
            if (ref == null) {
                continue;
            }
            String name = ref.contains("_pdf:") ? "report.pdf" : "report.png";
            String type = name.endsWith(".pdf") ? "application/pdf" : "image/png";
            list.add(new File(name, type, filePath(id, n, expires)));
        }
        return new Claimed(id, to, text, List.copyOf(list), attempt);
    }

    /** {@code /api/v1/channels/whatsapp/files/<row>/<n>?expires=<epoch>&sig=<hex>}. */
    String filePath(UUID id, int n, long expires) {
        return WhatsAppRelayController.BASE + "/files/" + id + "/" + n + "?expires=" + expires + "&sig="
                + sign(id, n, expires);
    }

    String sign(UUID id, int n, long expires) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(token, "HmacSHA256"));
            return HexFormat.of()
                    .formatHex(mac.doFinal((id + "|" + n + "|" + expires).getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is part of every Java platform", e);
        }
    }

    boolean signed(UUID id, int n, long expires, String sig) {
        return on()
                && sig != null
                && expires > clock.now().getEpochSecond()
                && MessageDigest.isEqual(
                        sign(id, n, expires).getBytes(StandardCharsets.UTF_8), sig.getBytes(StandardCharsets.UTF_8));
    }

    /** The {@code n}th file of a pending WhatsApp row, read for its own tenant; empty when the row or the file is gone. */
    Optional<EmailAttachments.Attachment> file(UUID id, int n) {
        String param = n == 1 ? EmailAttachments.PARAM : n == 2 ? EmailAttachments.SECOND_PARAM : null;
        if (param == null) {
            return Optional.empty();
        }
        Optional<Row> row = row(id);
        if (row.isEmpty()) {
            return Optional.empty();
        }
        String ref = row.get().params().get(param);
        if (ref == null || ref.indexOf(':') < 1) {
            return Optional.empty();
        }
        String kind = ref.substring(0, ref.indexOf(':'));
        String ref2 = ref.substring(ref.indexOf(':') + 1);
        return files.orderedStream()
                .filter(f -> f.kind().equals(kind))
                .findFirst()
                .flatMap(f -> f.read(row.get().tenantId(), ref2));
    }

    private record Row(UUID tenantId, Map<String, String> params) {}

    private Optional<Row> row(UUID id) {
        return transactions.execute(status -> jdbc.sql(
                        "SELECT tenant_id, params FROM notification_outbox_whatsapp_row(?)")
                .param(id)
                .query((rs, n) -> new Row(
                        rs.getObject("tenant_id", UUID.class), mapper.readValue(rs.getString("params"), PARAMS)))
                .optional());
    }

    /**
     * Records what the sender did with a row it holds: {@code sent}, or {@code failed} with a short code, retried after the
     * dispatcher's backoff until the attempts are used up. Answers the row's status after it, or empty when it is not a
     * pending WhatsApp row (already recorded, or another channel's).
     */
    Optional<String> record(UUID id, boolean sent, String error) {
        if (row(id).isEmpty()) {
            return Optional.empty();
        }
        String code = error == null || !ERROR.matcher(error).matches() ? "relay_failed" : error;
        Instant now = clock.now();
        String status =
                transactions.execute(tx -> jdbc.sql("SELECT notification_outbox_record_result(?, ?, ?, ?, ?, ?, ?)")
                        .params(
                                id,
                                sent ? "sent" : "failed",
                                sent ? null : code,
                                OutboxDispatcher.MAX_ATTEMPTS,
                                Timestamp.from(now.plus(OutboxDispatcher.BACKOFF.getLast())),
                                Timestamp.from(now),
                                null)
                        .query(String.class)
                        .optional()
                        .orElse(null));
        log.info("whatsapp relay row recorded: id={} outcome={} status={}", id, sent ? "sent" : "failed", status);
        return Optional.ofNullable(status);
    }

    private static byte[] sha256(byte[] value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
