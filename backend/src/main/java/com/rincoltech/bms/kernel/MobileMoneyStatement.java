package com.rincoltech.bms.kernel;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.format.ResolverStyle;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads the money that came in on a mobile money line from what a person pasted (issue #1147, ADR-175): the statement an MTN
 * MoMo or Airtel Money account exports as CSV, or the SMS lines of the phone copied one after another. Deterministic and
 * pure: no network, no clock (the caller passes today), nothing stored. A line it cannot read with certainty is listed as
 * skipped with its reason, never guessed and never dropped silently; there is no AI reading here.
 *
 * <p>CSV: a header row names the columns (the usual names, any case, spaces or hyphens for underscores): an amount column
 * and a date column are needed; the transaction id, the type, the status, the network, the sender's name and number, and a
 * separate time are read when present. The id comes only from a column the network fills ({@code Transaction ID},
 * {@code TID}, {@code Financial Transaction Id}, {@code Receipt No}), never from a reference or external id column, which
 * holds what the payer typed. In a file with a status column, a row whose status is blank or holds no completed word
 * ("Successful", "Transaction Successful", "Completed successfully", any case), or holds a failed, pending, reversed or
 * "not" word, is skipped as
 * {@code not_completed}. The network comes from a provider or network column, else from the header row, never from a name or
 * a description. A row whose type says money went out (sent, transfer to, withdrawal, payment to, debit), or whose amount is
 * below zero, is skipped as {@code not_money_in}; a row's line is the physical line it starts on, a quoted cell's line breaks
 * counted. SMS: with no blank line in the text each line is a message; with blank lines each block is a message, and a line
 * that opens a payment (a received or sent word with an amount and its currency) starts a new one inside a block that
 * already holds one. The words of the transaction are the message without the reason or message the sender typed
 * ({@code Reason:}, {@code Message:}, {@code Note:} up to the next sentence or field), so "Reason: sent for sugar" never
 * hides a payment. The transaction phrase is the first sentence of those words holding an amount with its currency: when it
 * holds a money-out word (sent, withdrawn, paid to and the rest, but not "has sent you") the message is skipped as
 * {@code not_money_in}, even when a later sentence says "received"; a money-out word in a later sentence never hides a
 * payment. One whose transaction words say failed, unsuccessful, cancelled, declined, reversed or reversal is skipped as
 * {@code not_completed}. The network is read from the transaction words without the sender's name. A message whose
 * transaction phrase says received (or "sent you", or "credited with") is read for the first amount with its currency,
 * the sender after "from", the date and time (AM and PM honoured), and the transaction id only from the field the network
 * writes ({@code Financial Transaction Id:}, {@code Transaction Id:}, {@code TID:}, a value holding a digit), never from a
 * bare "id" or "ref" nor from what the sender typed. Any number of sentences may say money came in ("received ...
 * credited with UGX 5,000"); when two of them give different amounts, senders or times, or the typed text holds an amount
 * with its currency (a typed "Reason: Shs. 2,000" too), the message may hold two payments and is skipped as
 * {@code unreadable}, never read as one. A full stop after a currency word with its amount next ("Shs. 5,000") or after a
 * title ("from Mr. TEST BUYER") never ends a sentence, a typed text or a sender's name. A slash or hyphen date is day
 * first, the way both networks write it in Uganda. A date after today is skipped as {@code future_date}; a second line
 * with an id already read, or a CSV row or an SMS without an id with the amount, time of day and sender of one already
 * read, is skipped as {@code duplicate}. A line with a date only and no id is never skipped as a duplicate: when it has
 * the amount, day and sender of one already read it is kept and flagged {@code possibleDuplicate}. In a CSV with a debit
 * column, a row with a blank amount (credit) cell and an amount in the debit cell is {@code not_money_in}; an amount may
 * carry UGX, USH, SHS or USHS before or after it. A description, details or narration cell, which the payer can fill,
 * never decides a row's direction when the file has a type or a debit column; in a file with neither, a positive row
 * whose description holds a money-out word and no money-in word is {@code unreadable}, never guessed.
 * A message over {@link #MAX_MESSAGE_CHARS} characters is skipped as
 * {@code unreadable} before any pattern runs, and every pattern scans in time linear in what it reads, so no pasted text
 * can hold a request for long.
 */
public final class MobileMoneyStatement {

    public static final int MAX_CHARS = 500_000;
    public static final int MAX_LINES = 2000;
    /**
     * The longest message read, in characters: a real MoMo or Airtel SMS is under 500. A longer one is {@code unreadable}
     * before any pattern runs, so no pasted text costs more than a bounded scan.
     */
    public static final int MAX_MESSAGE_CHARS = 2000;
    /** The longest CSV amount, date, status or name cell read; a longer one is not read. */
    private static final int MAX_CELL_CHARS = 200;

    // JUSTIFICATION-A3: the eighth PR 1175 review: a date-only line like one read before is kept and flagged, not
    // dropped.
    /**
     * One payment into the line. {@code senderPhone} is E.164 when it could be read, else null. {@code possibleDuplicate}:
     * a line with a date and no time, and no transaction id, with the amount, day and sender of a line read before it. It
     * is kept, since without a time or an id two genuine payments look the same, and flagged so the person checks it.
     * {@code hasTime}: false for a line with a date only, whose {@code paidAt} is the start of its day (issue #1360), so no
     * screen shows a time the statement never gave.
     */
    public record Payment(
            int line,
            String provider,
            String transactionId,
            long amountMinor,
            LocalDateTime paidAt,
            boolean hasTime,
            String senderName,
            String senderPhone,
            boolean possibleDuplicate) {

        /** A payment with a time of day, not flagged as a possible duplicate. */
        public Payment(
                int line,
                String provider,
                String transactionId,
                long amountMinor,
                LocalDateTime paidAt,
                String senderName,
                String senderPhone) {
            this(line, provider, transactionId, amountMinor, paidAt, true, senderName, senderPhone, false);
        }
    }

    /**
     * A line not read, with why: {@code not_money_in}, {@code not_completed}, {@code unreadable}, {@code no_date},
     * {@code future_date}, {@code duplicate}.
     */
    public record Skipped(int line, String reason) {}

    /** @param format {@code csv} or {@code sms} */
    public record Read(String format, List<Payment> payments, List<Skipped> skipped) {}

    /**
     * An amount with its currency. The quantifiers are possessive and a bare amount starts only where a run of digits
     * starts, so a long run of digits is scanned once, never once from each of its digits.
     */
    private static final Pattern AMOUNT_WITH_CURRENCY = Pattern.compile(
            "(?:(?:UGX|USH|SHS|USHS)\\.?\\s*+(\\d[\\d,]*+(?:\\.\\d++)?+))"
                    + "|(?:(?<![\\d,.])(\\d[\\d,]*+(?:\\.\\d++)?+)\\s*+(?:UGX|USH|SHS|USHS)\\b)",
            Pattern.CASE_INSENSITIVE);
    /** A word saying money came in: received, or "credited with" (an account credit notice). */
    private static final Pattern RECEIVED =
            Pattern.compile("\\b(?:received?|credited\\s+with)\\b", Pattern.CASE_INSENSITIVE);

    private static final Pattern MONEY_OUT = Pattern.compile(
            "\\b(sent|send|transferred|transfer to|withdrawn|withdrawal|withdraw|paid to|payment to|payment sent|debit|debited|cash out)\\b",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern MONEY_IN = Pattern.compile(
            "\\b(received?|receive|deposit|credit|credited|incoming|cash in|payment received)\\b",
            Pattern.CASE_INSENSITIVE);
    /** A currency word; a full stop after it with an amount next only shortens it ("Shs. 5,000"). */
    private static final String CURRENCY = "UGX|USH|SHS|USHS";
    /** A title before a name; a full stop after it only shortens it ("Mr. TEST BUYER"). */
    private static final String TITLE = "Mr|Mrs|Ms|Dr|Prof|Rev|Hon";
    /**
     * A full stop and a space ending a sentence: never after a title, nor after a currency word with its amount next. The
     * spaces are possessive, so none is given back.
     */
    private static final String STOP =
            "(?<!\\b(?:" + CURRENCY + "|" + TITLE + "))\\.\\s++|(?<=\\b(?:" + CURRENCY + "))\\.\\s++(?!\\d)";

    private static final Pattern FROM = Pattern.compile(
            "\\bfrom\\s+(.+?)(?=\\s+on\\s+\\d|\\s+at\\s+\\d|\\s*[.,;]?\\s*\\b(?:reason|message|tid|trans|financial|ref|id|bal|new balance|your new|date)\\b|"
                    + STOP + "|\\.$|$)",
            Pattern.CASE_INSENSITIVE);
    /**
     * "has sent you": the payer's side of a payment told to the payee, money in although it holds "sent". Removed from the
     * transaction phrase before the money-out words are looked for.
     */
    private static final Pattern SENT_YOU =
            Pattern.compile("\\b(?:has\\s+|have\\s+)?sent\\s+you\\b", Pattern.CASE_INSENSITIVE);
    /**
     * The transaction id only in the field the network writes, a label with its colon and a value holding a digit: MTN's
     * {@code Financial Transaction Id:}, Airtel's {@code TID:} and the plain {@code Transaction Id:} or {@code Txn Id:}. A bare
     * "id" or "ref" is never read, since a sender types those ("Reason: id card").
     */
    private static final Pattern TXN_ID = Pattern.compile(
            "\\b(?:financial\\s+transaction\\s+id|transaction\\s+id|trans\\.?\\s+id|txn\\s*id|tid)\\s*:\\s*((?=[A-Za-z0-9.\\-]{0,39}\\d)[A-Za-z0-9][A-Za-z0-9.\\-]{3,39})",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern PHONE = Pattern.compile("\\+?\\d[\\d ]{7,14}\\d");
    private static final Pattern DATE_TIME = Pattern.compile(
            "(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|\\d{1,2}[ -][A-Za-z]{3}[ -]\\d{4})(?:(?:\\s+at\\s+|[ T,]+)(\\d{1,2}:\\d{2}(?::\\d{2})?)(?:\\s*([AaPp])\\.?\\s?[Mm]\\.?(?![A-Za-z]))?)?");
    /**
     * The reason or message a sender typed, up to the next sentence or the next field the network writes (a field name with
     * its colon, so a typed "TID 12345" or "balance for rent" stays inside the typed text).
     */
    private static final Pattern SENDER_TEXT = Pattern.compile(
            "\\b(?:reason|message|note)\\s*:.*?(?=" + STOP
                    + "|\\.$|\\b(?:your new balance|new balance|balance|bal|financial transaction id|transaction id|tid|date)\\s*:|$)",
            Pattern.CASE_INSENSITIVE);

    /**
     * The end of a sentence: a full stop and a space, except after a title ("Mr. TEST BUYER") or after a currency word with
     * its amount next ("Shs. 5,000", "UGX. 2,000"), where the full stop only shortens the word.
     */
    private static final Pattern SENTENCE_END = Pattern.compile(STOP, Pattern.CASE_INSENSITIVE);

    /**
     * A word of a CSV status saying the money arrived, any case ("Successful", "Transaction Successful", "Completed
     * successfully"). A status holding none, or holding a word of {@code NOT_DONE}, is not read.
     */
    private static final Pattern COMPLETED = Pattern.compile(
            "\\b(?:success|successful|successfully|succeeded|complete|completed|ok|done|approved|posted|confirmed|paid)\\b",
            Pattern.CASE_INSENSITIVE);
    /** A word of a CSV status saying the money did not arrive; it wins over a completed word ("Not successful"). */
    private static final Pattern NOT_DONE = Pattern.compile(
            "\\b(?:not|failed|failure|fail|unsuccessful|incomplete|pending|processing|reversed|reversal|cancell?ed"
                    + "|declined|rejected|expired|timeout|timed)\\b",
            Pattern.CASE_INSENSITIVE);
    /** Words of an SMS saying the transaction did not go through or was taken back. */
    private static final Pattern NOT_COMPLETED = Pattern.compile(
            "\\b(?:failed|unsuccessful|reversed|reversal|cancell?ed|declined)\\b", Pattern.CASE_INSENSITIVE);

    /** The currency word before or after a CSV amount ("USHS 5,000", "5,000 UGX"), the longest word first. */
    private static final String CURRENCY_AROUND = "(?i)^(ushs|ugx|ush|shs)\\.?\\s*|\\s*(ushs|ugx|ush|shs)$";

    private static final Pattern FORMULA = Pattern.compile("^[=+\\-@]+");
    private static final Pattern BLANK_LINE = Pattern.compile("\n[ \t]*\n");
    private static final Pattern WHITESPACE = Pattern.compile("\\s+");

    private static final Map<String, String> COLUMNS = new HashMap<>();

    static {
        // The id only from a column the network fills with its own transaction id. A reference or external id column
        // holds what the payer typed ("goods"), so two real payments would be one duplicate: it is never read.
        for (String s : List.of("transaction_id", "txn_id", "id", "tid", "financial_transaction_id", "receipt_no")) {
            COLUMNS.put(s, "id");
        }
        for (String s : List.of("status", "transaction_status", "txn_status")) {
            COLUMNS.put(s, "status");
        }
        for (String s : List.of("provider", "network", "operator", "wallet")) {
            COLUMNS.put(s, "provider");
        }
        for (String s :
                List.of("date", "transaction_date", "date_time", "datetime", "timestamp", "created", "date_and_time")) {
            COLUMNS.put(s, "date");
        }
        COLUMNS.put("time", "time");
        COLUMNS.put("transaction_time", "time");
        for (String s : List.of("amount", "amount_ugx", "credit", "credit_amount", "received", "amount_received")) {
            COLUMNS.put(s, "amount");
        }
        // A statement with a separate column for money out: a row with a blank credit cell and an amount here went out.
        for (String s : List.of("debit", "debit_amount", "amount_sent", "paid_out", "money_out")) {
            COLUMNS.put(s, "debit");
        }
        // The type the network writes decides a row's direction. A description, details or narration column can hold
        // what the payer typed ("Sent by ...", "Paid to shop"), so it never does beside a type or a debit column.
        for (String s : List.of("type", "transaction_type", "txn_type", "direction")) {
            COLUMNS.put(s, "type");
        }
        for (String s : List.of("description", "details", "narration", "remarks")) {
            COLUMNS.put(s, "description");
        }
        for (String s :
                List.of("from", "from_name", "sender", "sender_name", "name", "payer", "payer_name", "customer")) {
            COLUMNS.put(s, "from");
        }
        for (String s : List.of(
                "from_number",
                "from_msisdn",
                "sender_number",
                "sender_msisdn",
                "msisdn",
                "phone",
                "from_phone",
                "payer_number",
                "mobile_number")) {
            COLUMNS.put(s, "from_number");
        }
    }

    private static final DateTimeFormatter MONTH_NAME = new DateTimeFormatterBuilder()
            .parseCaseInsensitive()
            .appendPattern("d MMM uuuu")
            .toFormatter(Locale.ENGLISH)
            .withResolverStyle(ResolverStyle.STRICT);

    private MobileMoneyStatement() {}

    /** The decimals of an ISO currency (0 for UGX), 0 when Java does not know it. */
    public static int exponentOf(String currency) {
        try {
            return Math.max(0, java.util.Currency.getInstance(currency).getDefaultFractionDigits());
        } catch (IllegalArgumentException | NullPointerException e) {
            return 0;
        }
    }

    /**
     * @param text what the person pasted, or the CSV file as text
     * @param exponent the decimals of the currency (0 for UGX)
     * @param today the business day in the tenant's zone
     * @throws ApiException 422 {@code statement_empty} or {@code statement_too_large}
     */
    public static Read read(String text, int exponent, LocalDate today) {
        if (text == null || text.isBlank()) {
            throw invalid("statement_empty", "Paste the statement or the SMS lines first.");
        }
        if (text.length() > MAX_CHARS) {
            throw invalid("statement_too_large", "The statement is too long; paste it in parts.");
        }
        String clean = text.startsWith("\uFEFF") ? text.substring(1) : text;
        clean = clean.replace("\r\n", "\n").replace('\r', '\n');
        List<List<String>> rows = CsvTable.parse(clean);
        Map<String, Integer> header = rows.isEmpty() ? Map.of() : header(rows.getFirst());
        if (header.containsKey("amount") && header.containsKey("date")) {
            return csv(rows, header, exponent, today);
        }
        return sms(clean, exponent, today);
    }

    private static Map<String, Integer> header(List<String> cells) {
        Map<String, Integer> found = new HashMap<>();
        for (int i = 0; i < cells.size(); i++) {
            String key = cells.get(i).strip().toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "_");
            key = key.replaceAll("^_+|_+$", "");
            String field = COLUMNS.get(key);
            if (field != null) {
                found.putIfAbsent(field, i);
            }
        }
        return found;
    }

    private static Read csv(List<List<String>> rows, Map<String, Integer> col, int exponent, LocalDate today) {
        if (rows.size() - 1 > MAX_LINES) {
            throw invalid(
                    "statement_too_large", "The statement has more than " + MAX_LINES + " lines; paste it in parts.");
        }
        List<Payment> payments = new ArrayList<>();
        List<Skipped> skipped = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        // The network from the file's own header (MTN's "Financial Transaction Id", a column named after the network),
        // or a row's provider column; never from a name, a type or a description, which a payer can fill.
        String fileNetwork = provider(String.join(" ", rows.getFirst()));
        int next = 1 + span(rows.getFirst());
        for (int n = 1; n < rows.size(); n++) {
            List<String> cells = rows.get(n);
            // The physical line the row starts on, since a quoted cell can hold line breaks.
            int line = next;
            next += span(cells);
            if (cells.stream().allMatch(String::isBlank)) {
                continue;
            }
            // A failed, pending or reversed row never brought the money in, whatever its amount; nor does a blank
            // status in a file that has a status column, since it holds no completed word.
            String status = cell(cells, col.get("status"));
            if (col.containsKey("status")
                    && (status == null
                            || status.length() > MAX_CELL_CHARS
                            || NOT_DONE.matcher(status).find()
                            || !COMPLETED.matcher(status).find())) {
                skipped.add(new Skipped(line, "not_completed"));
                continue;
            }
            String type = cell(cells, col.get("type"));
            // Free text only when the file has nothing better: no type column and no debit column.
            boolean freeTextOnly = !col.containsKey("type") && !col.containsKey("debit");
            String description = freeTextOnly ? cell(cells, col.get("description")) : null;
            String rawAmount = cell(cells, col.get("amount"));
            if (rawAmount != null && rawAmount.length() > MAX_CELL_CHARS) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            if (rawAmount == null || rawAmount.isBlank()) {
                // A blank credit cell beside a debit cell holding an amount is money that went out.
                boolean out = (type != null && MONEY_OUT.matcher(type).find())
                        || debited(cell(cells, col.get("debit")), exponent);
                skipped.add(new Skipped(line, out ? "not_money_in" : "unreadable"));
                continue;
            }
            String amountText = rawAmount.strip().replaceAll(CURRENCY_AROUND, "");
            boolean negative = amountText.startsWith("-") || amountText.startsWith("(");
            amountText = amountText.replaceAll("^[-(]|\\)$", "");
            if (negative
                    || (type != null
                            && MONEY_OUT.matcher(type).find()
                            && !MONEY_IN.matcher(type).find())) {
                skipped.add(new Skipped(line, "not_money_in"));
                continue;
            }
            // JUSTIFICATION-A3: the ninth PR 1175 review: a payer's free text never decides a row's direction.
            // With only a description to go on, a money-out word in it may be the network's ("Transfer to ...") or the
            // payer's ("Sent by ..."): the row is not guessed either way.
            if (description != null && outWordOnly(description)) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            Long amount = CsvTable.amountMinor(amountText, exponent);
            if (amount == null || amount <= 0) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            String dateText = cell(cells, col.get("date"));
            String timeText = cell(cells, col.get("time"));
            String when = dateText == null ? null : (timeText == null ? dateText : dateText + " " + timeText);
            Optional<LocalDateTime> at = dateTime(when);
            if (at.isEmpty()) {
                skipped.add(new Skipped(line, "no_date"));
                continue;
            }
            if (at.get().toLocalDate().isAfter(today)) {
                skipped.add(new Skipped(line, "future_date"));
                continue;
            }
            String id = safe(cell(cells, col.get("id")), 40);
            String from = cell(cells, col.get("from"));
            String number = cell(cells, col.get("from_number"));
            String phone = phoneIn(number).or(() -> phoneIn(from)).orElse(null);
            String name = nameIn(from);
            boolean timed = timed(when);
            Boolean again = again(seen, id, amount, at.get(), phone, name, timed);
            if (again == null) {
                skipped.add(new Skipped(line, "duplicate"));
                continue;
            }
            String column = cell(cells, col.get("provider"));
            String network = column == null ? fileNetwork : provider(column);
            payments.add(new Payment(line, network, id, amount, at.get(), timed, name, phone, again));
        }
        return new Read("csv", List.copyOf(payments), List.copyOf(skipped));
    }

    /**
     * What makes two lines the same payment: the transaction id when there is one, else the amount, the time and the sender
     * (the number when read, else the name, any case), for a CSV row and an SMS alike.
     */
    private static String key(String id, long amount, LocalDateTime at, String phone, String name) {
        if (id != null) {
            return "id:" + id;
        }
        return "at:" + amount + "|" + at + "|"
                + (phone != null ? phone : name == null ? "" : name.toLowerCase(Locale.ROOT));
    }

    // JUSTIFICATION-A3: the eighth PR 1175 review: one duplicate rule for CSV and SMS, and the debit column of a
    // statement.
    /**
     * Whether a line is one already read: null when it is a duplicate to skip (the same transaction id, or with no id the
     * same amount, time and sender of a line with a time of day), true when it may be one (a date and no time, no id, and
     * the amount, day and sender of a line read before: without a time or an id two genuine payments of one price look the
     * same, so it is kept and flagged), false when it is new.
     */
    private static Boolean again(
            Set<String> seen, String id, long amount, LocalDateTime at, String phone, String name, boolean timed) {
        if (seen.add(key(id, amount, at, phone, name))) {
            return false;
        }
        return id == null && !timed ? Boolean.TRUE : null;
    }

    /** Whether free text holds a money-out word and no money-in word, or is too long to read. */
    private static boolean outWordOnly(String text) {
        return text.length() > MAX_CELL_CHARS
                || (MONEY_OUT.matcher(text).find() && !MONEY_IN.matcher(text).find());
    }

    /** Whether a debit cell holds an amount above zero. */
    private static boolean debited(String debit, int exponent) {
        if (debit == null || debit.length() > MAX_CELL_CHARS) {
            return false;
        }
        String text = debit.replaceAll(CURRENCY_AROUND, "").replaceAll("^[-(]|\\)$", "");
        Long amount = CsvTable.amountMinor(text, exponent);
        return amount != null && amount > 0;
    }

    /** One pasted message and the physical line it starts on, from 1. */
    private record Message(int line, String body) {}

    private static Read sms(String text, int exponent, LocalDate today) {
        List<Message> messages = messages(text);
        if (messages.size() > MAX_LINES) {
            throw invalid(
                    "statement_too_large", "There are more than " + MAX_LINES + " messages; paste them in parts.");
        }
        List<Payment> payments = new ArrayList<>();
        List<Skipped> skipped = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Message m : messages) {
            int line = m.line();
            // A message longer than any real SMS is not read, before any pattern runs on it: no pasted text can make
            // the scans below cost more than a bounded amount. Runs of spaces are one space, so no pattern rescans
            // them.
            if (m.body().length() > MAX_MESSAGE_CHARS) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            String body = WHITESPACE.matcher(m.body()).replaceAll(" ");
            // The words of the transaction only: the reason or message the sender typed ("sent for sugar") never
            // decides
            // whether money came in. A typed text holding an amount with its currency may hide a second payment, so the
            // message is not read rather than read as one.
            Matcher typed = SENDER_TEXT.matcher(body);
            boolean typedAmount = false;
            StringBuilder transaction = new StringBuilder();
            while (typed.find()) {
                typedAmount |= AMOUNT_WITH_CURRENCY.matcher(typed.group()).find();
                typed.appendReplacement(transaction, " ");
            }
            typed.appendTail(transaction);
            String words = transaction.toString();
            // The transaction phrase decides the direction: the first sentence holding an amount with its currency. A
            // money-out word there wins over "received" ("You have sent ... The recipient has received it" is not money
            // in),
            // and one in a later sentence ("Withdraw charges apply") never hides a payment; "has sent you" is money in.
            String phrase = phrase(words);
            String inPhrase = SENT_YOU.matcher(phrase).replaceAll(" received ");
            if (MONEY_OUT.matcher(inPhrase).find()) {
                skipped.add(new Skipped(line, "not_money_in"));
                continue;
            }
            // A payment the network says failed, was cancelled or was reversed never brought the money in.
            if (NOT_COMPLETED.matcher(words).find()) {
                skipped.add(new Skipped(line, "not_completed"));
                continue;
            }
            // The transaction phrase must say money came in, and every sentence that says so with an amount must tell
            // of the same payment: two payments run together are never read as one.
            if (typedAmount || !RECEIVED.matcher(inPhrase).find() || !onePayment(words)) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            Matcher amountMatch = AMOUNT_WITH_CURRENCY.matcher(words);
            Long amount = null;
            if (amountMatch.find()) {
                String a = amountMatch.group(1) != null ? amountMatch.group(1) : amountMatch.group(2);
                amount = CsvTable.amountMinor(a, exponent);
            }
            if (amount == null || amount <= 0) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            // The date, the id and the sender come from the network's words only, never from what the sender typed.
            Optional<LocalDateTime> at = dateTime(words);
            if (at.isEmpty()) {
                skipped.add(new Skipped(line, "no_date"));
                continue;
            }
            if (at.get().toLocalDate().isAfter(today)) {
                skipped.add(new Skipped(line, "future_date"));
                continue;
            }
            String id = transactionId(words);
            Matcher fromMatch = FROM.matcher(words);
            String from = null;
            String network = words;
            if (fromMatch.find()) {
                from = fromMatch.group(1);
                network = words.substring(0, fromMatch.start(1)) + " " + words.substring(fromMatch.end(1));
            }
            String name = nameIn(from);
            String phone = phoneIn(from).orElse(null);
            boolean timed = timed(words);
            Boolean again = again(seen, id, amount, at.get(), phone, name, timed);
            if (again == null) {
                skipped.add(new Skipped(line, "duplicate"));
                continue;
            }
            // The network from the words it wrote only: never the reason the sender typed nor the sender's name
            // ("MOMO SHOP", "Airtel Spares"), neither after "from" nor before "has sent you".
            network = withoutPayerBeforeSentYou(network);
            payments.add(new Payment(line, provider(network), id, amount, at.get(), timed, name, phone, again));
        }
        return new Read("sms", List.copyOf(payments), List.copyOf(skipped));
    }

    /**
     * The messages of pasted SMS text. With no blank line in the text each line is a message. With blank lines a block is a
     * message, except that a line opening a payment (a received or sent word with an amount and its currency) starts a new
     * message when the one being read already holds one: ten messages pasted one a line above a blank line stay ten.
     */
    private static List<Message> messages(String text) {
        String[] lines = text.split("\n", -1);
        boolean paragraphs = BLANK_LINE.matcher(text).find();
        List<Message> out = new ArrayList<>();
        int start = -1;
        boolean opened = false;
        StringBuilder body = new StringBuilder();
        for (int i = 0; i <= lines.length; i++) {
            String l = i < lines.length ? lines[i].strip() : "";
            boolean opens = !l.isEmpty() && l.length() <= MAX_MESSAGE_CHARS && opensAPayment(l);
            if (l.isEmpty() || !paragraphs || (opens && opened)) {
                if (start >= 0) {
                    out.add(new Message(start + 1, body.toString()));
                }
                start = -1;
                opened = false;
                body.setLength(0);
                if (l.isEmpty()) {
                    continue;
                }
            }
            if (start < 0) {
                start = i;
            } else {
                body.append(' ');
            }
            body.append(l);
            opened |= opens;
        }
        return out;
    }

    // JUSTIFICATION-A3: the sixth PR 1175 review: this scan replaces a lazy pattern that was quadratic on hostile text.
    /**
     * The text without the payer's name in front of each "has sent you", from the start of its sentence (or the end of the
     * last one removed). One pass of a plain scan back to the last full stop, so it costs the length of the text whatever
     * it holds, where a lazy pattern tried from every position would cost its square.
     */
    static String withoutPayerBeforeSentYou(String text) {
        Matcher m = SENT_YOU.matcher(text);
        StringBuilder out = new StringBuilder(text.length());
        int kept = 0;
        while (m.find()) {
            int start = m.start();
            while (start > kept && text.charAt(start - 1) != '.') {
                start--;
            }
            out.append(text, kept, start).append(' ');
            kept = m.start();
        }
        return out.append(text, kept, text.length()).toString();
    }

    /** The transaction phrase: the first sentence holding an amount with its currency, empty when none does. */
    private static String phrase(String words) {
        for (String sentence : SENTENCE_END.split(words)) {
            if (AMOUNT_WITH_CURRENCY.matcher(sentence).find()) {
                return sentence;
            }
        }
        return "";
    }

    // JUSTIFICATION-A3: the seventh PR 1175 review: "received" and "credited with" in one notice is one payment.
    /**
     * Whether every sentence saying money came in with an amount and its currency tells of one payment: the same amount,
     * and the same sender and time wherever two sentences each state one. "You have received UGX 5,000 ... Your account has
     * been credited with UGX 5,000" is one payment; two payments run together on one line are not.
     */
    private static boolean onePayment(String words) {
        String[] known = new String[3];
        for (String sentence : SENTENCE_END.split(words)) {
            String in = SENT_YOU.matcher(sentence).replaceAll(" received ");
            Matcher amount = AMOUNT_WITH_CURRENCY.matcher(in);
            if (!RECEIVED.matcher(in).find() || !amount.find()) {
                continue;
            }
            Matcher from = FROM.matcher(in);
            String[] said = {
                (amount.group(1) != null ? amount.group(1) : amount.group(2)).replace(",", ""),
                from.find() ? from.group(1).strip().toLowerCase(Locale.ROOT) : null,
                dateTime(in).map(LocalDateTime::toString).orElse(null)
            };
            for (int i = 0; i < said.length; i++) {
                if (said[i] != null && known[i] != null && !known[i].equals(said[i])) {
                    return false;
                }
                known[i] = known[i] == null ? said[i] : known[i];
            }
        }
        return true;
    }

    /** Whether the date text holds a time of day as well as the day. */
    private static boolean timed(String text) {
        Matcher m = DATE_TIME.matcher(text);
        return m.find() && m.group(2) != null;
    }

    /** The id in the network's own field (the first one, MTN's financial id before its external one), else null. */
    private static String transactionId(String words) {
        Matcher m = TXN_ID.matcher(words);
        return m.find() ? safe(m.group(1).replaceAll("[.\\-]+$", ""), 40) : null;
    }

    private static boolean opensAPayment(String line) {
        return (RECEIVED.matcher(line).find() || MONEY_OUT.matcher(line).find())
                && AMOUNT_WITH_CURRENCY.matcher(line).find();
    }

    /** The physical lines a parsed row took: one, and one more for each line break inside a quoted cell. */
    private static int span(List<String> cells) {
        int lines = 1;
        for (String c : cells) {
            lines += (int) c.chars().filter(ch -> ch == '\n').count();
        }
        return lines;
    }

    /** {@code mtn}, {@code airtel} or null when the text does not say. */
    static String provider(String text) {
        String t = text.toLowerCase(Locale.ROOT);
        if (t.contains("airtel")) {
            return "airtel";
        }
        if (t.contains("mtn") || t.contains("momo") || t.contains("y'ello") || t.contains("financial transaction id")) {
            return "mtn";
        }
        return null;
    }

    static Optional<LocalDateTime> dateTime(String text) {
        if (text == null) {
            return Optional.empty();
        }
        Matcher m = DATE_TIME.matcher(text);
        if (!m.find()) {
            return Optional.empty();
        }
        Optional<LocalDate> day = date(m.group(1));
        if (day.isEmpty()) {
            return Optional.empty();
        }
        LocalTime time = LocalTime.MIDNIGHT;
        if (m.group(2) != null) {
            String[] parts = m.group(2).split(":");
            int h = Integer.parseInt(parts[0]);
            int min = Integer.parseInt(parts[1]);
            int s = parts.length > 2 ? Integer.parseInt(parts[2]) : 0;
            if (h > 23 || min > 59 || s > 59) {
                return Optional.empty();
            }
            // "10:31 PM" is 22:31 and "12:05 AM" is 00:05; an hour of 0 or above 12 with AM or PM is not a time.
            if (m.group(3) != null) {
                if (h < 1 || h > 12) {
                    return Optional.empty();
                }
                h = h % 12 + (m.group(3).equalsIgnoreCase("p") ? 12 : 0);
            }
            time = LocalTime.of(h, min, s);
        }
        return Optional.of(LocalDateTime.of(day.get(), time));
    }

    private static Optional<LocalDate> date(String d) {
        try {
            if (d.matches("\\d{4}-\\d{2}-\\d{2}")) {
                return Optional.of(LocalDate.parse(d));
            }
            if (d.matches("\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}")) {
                String[] p = d.split("[/-]");
                return Optional.of(
                        LocalDate.of(Integer.parseInt(p[2]), Integer.parseInt(p[1]), Integer.parseInt(p[0])));
            }
            return Optional.of(LocalDate.parse(d.replace('-', ' ').replaceAll("\\s+", " "), MONTH_NAME));
        } catch (java.time.DateTimeException e) {
            return Optional.empty();
        }
    }

    private static Optional<String> phoneIn(String text) {
        if (text == null) {
            return Optional.empty();
        }
        Matcher m = PHONE.matcher(text);
        while (m.find()) {
            Optional<String> e164 = PhoneNumbers.normaliseUganda(m.group());
            if (e164.isPresent()) {
                return e164;
            }
        }
        return Optional.empty();
    }

    /** The sender's name without the number, brackets and punctuation around it; null when nothing is left. */
    private static String nameIn(String text) {
        if (text == null) {
            return null;
        }
        // A name is short: only the start of a long cell is read, so the trims below never rescan a long run.
        String head = text.length() > MAX_CELL_CHARS ? text.substring(0, MAX_CELL_CHARS) : text;
        String name = PHONE.matcher(head).replaceAll(" ");
        name = name.replaceAll("[()\\[\\],;:]", " ").replaceAll("\\s+", " ").strip();
        name = name.replaceAll("^[-.\\s]+|[-.\\s]+$", "");
        return safe(name, 100);
    }

    private static String safe(String value, int max) {
        if (value == null) {
            return null;
        }
        String v = FORMULA.matcher(value.strip()).replaceAll("").strip();
        if (v.isEmpty()) {
            return null;
        }
        return v.length() > max ? v.substring(0, max) : v;
    }

    private static String cell(List<String> cells, Integer index) {
        if (index == null || index >= cells.size()) {
            return null;
        }
        String v = cells.get(index).strip();
        return v.isEmpty() ? null : v;
    }

    private static ApiException invalid(String code, String detail) {
        return new ApiException(
                org.springframework.http.HttpStatus.UNPROCESSABLE_ENTITY, code, "Statement not read", detail);
    }
}
