package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.core.notifications.NumberKeys;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.notifications.WhatsAppReplies;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.PhoneNumbers;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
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
 *
 * <p>A message someone sends to our business line comes back the other way (issue #1331, ADR-205): the sender forwards it,
 * the relay normalises the number and hands it to the {@link WhatsAppReplies} beans, and the first that knows the number
 * answers; a number nobody knows gets nothing. Each number may send {@link #PER_NUMBER} messages in {@link #NUMBER_WINDOW}
 * and the line {@link #IN_ALL_PER_MINUTE} a minute in all; beyond either the relay answers nothing and asks nobody, so a
 * flood costs no lookup.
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

    /** The messages one number may send in {@link #NUMBER_WINDOW}; more are answered with nothing. */
    static final int PER_NUMBER = 10;

    static final Duration NUMBER_WINDOW = Duration.ofMinutes(10);

    /** The messages the relay takes in a minute from every number together. */
    static final int IN_ALL_PER_MINUTE = 300;

    /** The longest text looked at; WhatsApp allows far more, and a file is asked for in one word. */
    static final int MAX_TEXT = 200;

    private static final int MAX_NUMBERS_COUNTED = 50_000;

    static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private static final Pattern ERROR = Pattern.compile("[a-z0-9_]{1,40}");
    private static final TypeReference<Map<String, String>> PARAMS = new TypeReference<>() {};

    private final JdbcClient jdbc;
    private final TransactionTemplate transactions;
    private final OutboxTemplates templates;
    private final ObjectProvider<EmailAttachments> files;
    private final ObjectProvider<WhatsAppReplies> replies;
    private final BusinessClock clock;
    private final ObjectMapper mapper;
    private final byte[] token;
    private final NumberKeys numberKeys;

    // The counts of the reply limits, one window at a time; guarded by this.
    private final Map<String, Integer> counted = new HashMap<>();
    private long numberSlot = -1;
    private long minute = -1;
    private int inMinute;

    WhatsAppRelay(
            JdbcClient jdbc,
            TransactionTemplate transactions,
            OutboxTemplates templates,
            ObjectProvider<EmailAttachments> files,
            ObjectProvider<WhatsAppReplies> replies,
            BusinessClock clock,
            ObjectMapper mapper,
            NumberKeys numberKeys,
            @Value("${bms.notifications.whatsapp-relay.token:}") String token) {
        this.numberKeys = numberKeys;
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.templates = templates;
        this.files = files;
        this.replies = replies;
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
            list.add(file(ref, id, n, expires));
        }
        return new Claimed(id, to, text, List.copyOf(list), attempt);
    }

    /** A file named by its kind: a PDF, a workbook (a reply's Export, ADR-205) or the evening picture. */
    private File file(String ref, UUID id, int n, long expires) {
        String path = filePath(id, n, expires);
        if (ref.contains("_pdf:")) {
            return new File("report.pdf", "application/pdf", path);
        }
        if (ref.contains("_xlsx:")) {
            return new File("report.xlsx", XLSX, path);
        }
        return new File("report.png", "image/png", path);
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
     * The answer to a message sent to our business line (issue #1331, ADR-205): one short line to send back, or null for
     * nothing. A sender that is not a Uganda mobile number, a number over its limit, a full minute, and a number no module
     * knows all get nothing.
     */
    String reply(String from, String text) {
        Optional<String> number = number(from);
        if (number.isEmpty()
                // Counted by the number's keyed hash (issue #1333), never the number itself.
                || !admit(numberKeys.full(number.get()))) {
            return null;
        }
        String body = text == null ? "" : text.strip();
        if (body.length() > MAX_TEXT) {
            body = body.substring(0, MAX_TEXT);
        }
        for (WhatsAppReplies source : replies.orderedStream().toList()) {
            Optional<WhatsAppReplies.Answer> answer = source.answer(number.get(), body);
            if (answer.isPresent()) {
                return answer.get().reply();
            }
        }
        return null;
    }

    /**
     * The sender's number as the settings keep it: a WhatsApp address ({@code 2567XXXXXXXX@s.whatsapp.net}, with or without a
     * device part) or a plain number, normalised as a number typed into the evening settings is (ADR-036). Anything else,
     * a WhatsApp internal id included, is empty.
     */
    static Optional<String> number(String from) {
        if (from == null) {
            return Optional.empty();
        }
        String raw = from.strip();
        int at = raw.indexOf('@');
        if (at >= 0) {
            if (!raw.substring(at).equals("@s.whatsapp.net")
                    && !raw.substring(at).equals("@c.us")) {
                return Optional.empty();
            }
            raw = raw.substring(0, at);
        }
        int device = raw.indexOf(':');
        if (device >= 0) {
            raw = raw.substring(0, device);
        }
        return PhoneNumbers.forSms(raw);
    }

    /** Counts one message of the number with this hash; false when the number or the line is over its limit. */
    synchronized boolean admit(String numberHash) {
        long now = clock.now().getEpochSecond();
        long slot = now / NUMBER_WINDOW.toSeconds();
        if (slot != numberSlot) {
            numberSlot = slot;
            counted.clear();
        }
        if (now / 60 != minute) {
            minute = now / 60;
            inMinute = 0;
        }
        if (++inMinute > IN_ALL_PER_MINUTE) {
            return false;
        }
        if (!counted.containsKey(numberHash) && counted.size() >= MAX_NUMBERS_COUNTED) {
            return false;
        }
        return counted.merge(numberHash, 1, Integer::sum) <= PER_NUMBER;
    }

    /** Asks every module to write the rows of what is now ready; one that fails is logged and the poll goes on. */
    void deliverReady() {
        for (WhatsAppReplies source : replies.orderedStream().toList()) {
            try {
                source.deliverReady();
            } catch (RuntimeException e) {
                log.error(
                        "whatsapp replies not delivered source={} error={}",
                        source.getClass().getSimpleName(),
                        e.getClass().getSimpleName());
            }
        }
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
