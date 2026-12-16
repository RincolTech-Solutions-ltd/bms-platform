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
 * and a date column are needed; the transaction id, the type, the sender's name and number, and a separate time are read when
 * present. A row whose type says money went out (sent, transfer to, withdrawal, payment to, debit), or whose amount is below
 * zero, is skipped as {@code not_money_in}. SMS: each message is a paragraph (blank lines between messages) or, with no blank
 * line in the text, a line; a message that says money was received is read for the first amount with its currency, the
 * sender after "from", the date and time, and the transaction id ({@code Transaction Id}, {@code TID}, {@code ID}); a
 * message that says money was sent or withdrawn is skipped as {@code not_money_in}. A slash or hyphen date is day first, the
 * way both networks write it in Uganda. A date after today is skipped as {@code future_date}; a second line with an id
 * already read is skipped as {@code duplicate}.
 */
public final class MobileMoneyStatement {

    public static final int MAX_CHARS = 500_000;
    public static final int MAX_LINES = 2000;

    /** One payment into the line. {@code senderPhone} is E.164 when it could be read, else null. */
    public record Payment(
            int line,
            String provider,
            String transactionId,
            long amountMinor,
            LocalDateTime paidAt,
            String senderName,
            String senderPhone) {}

    /** A line not read, with why: {@code not_money_in}, {@code unreadable}, {@code no_date}, {@code future_date}, {@code duplicate}. */
    public record Skipped(int line, String reason) {}

    /** @param format {@code csv} or {@code sms} */
    public record Read(String format, List<Payment> payments, List<Skipped> skipped) {}

    private static final Pattern AMOUNT_WITH_CURRENCY = Pattern.compile(
            "(?:(?:UGX|USH|SHS|USHS)\\.?\\s*(\\d[\\d,]*(?:\\.\\d+)?))|(?:(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:UGX|USH|SHS|USHS)\\b)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern RECEIVED = Pattern.compile("\\breceived?\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern MONEY_OUT = Pattern.compile(
            "\\b(sent|send|transferred|transfer to|withdrawn|withdrawal|withdraw|paid to|payment to|payment sent|debit|debited|cash out)\\b",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern MONEY_IN = Pattern.compile(
            "\\b(received?|receive|deposit|credit|credited|incoming|cash in|payment received)\\b",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern FROM = Pattern.compile(
            "\\bfrom\\s+(.+?)(?=\\s+on\\s+\\d|\\s+at\\s+\\d|\\s*[.,;]?\\s*\\b(?:reason|message|tid|trans|financial|ref|id|bal|new balance|your new|date)\\b|\\.\\s|\\.$|$)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern TXN_ID = Pattern.compile(
            "\\b(?:financial\\s+transaction\\s+id|transaction\\s+id|trans(?:action)?\\.?\\s*id|txn\\s*id|tid|ref(?:erence)?|id)\\b\\s*[:.]?\\s*([A-Za-z0-9][A-Za-z0-9.\\-]{3,39})",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern PHONE = Pattern.compile("\\+?\\d[\\d ]{7,14}\\d");
    private static final Pattern DATE_TIME = Pattern.compile(
            "(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|\\d{1,2}[ -][A-Za-z]{3}[ -]\\d{4})(?:(?:\\s+at\\s+|[ T,]+)(\\d{1,2}:\\d{2}(?::\\d{2})?))?");
    private static final Pattern FORMULA = Pattern.compile("^[=+\\-@]+");

    private static final Map<String, String> COLUMNS = new HashMap<>();

    static {
        for (String s : List.of(
                "transaction_id",
                "txn_id",
                "id",
                "tid",
                "external_id",
                "financial_transaction_id",
                "reference",
                "ref",
                "transaction_reference",
                "receipt_no")) {
            COLUMNS.put(s, "id");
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
        for (String s : List.of("type", "transaction_type", "description", "details", "narration")) {
            COLUMNS.put(s, "type");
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
        Set<String> ids = new HashSet<>();
        for (int n = 1; n < rows.size(); n++) {
            List<String> cells = rows.get(n);
            int line = n + 1;
            if (cells.stream().allMatch(String::isBlank)) {
                continue;
            }
            String type = cell(cells, col.get("type"));
            String rawAmount = cell(cells, col.get("amount"));
            if (rawAmount == null || rawAmount.isBlank()) {
                skipped.add(new Skipped(
                        line, type != null && MONEY_OUT.matcher(type).find() ? "not_money_in" : "unreadable"));
                continue;
            }
            String amountText = rawAmount.strip().replaceAll("(?i)^(ugx|ush|shs)\\.?\\s*|\\s*(ugx|ush|shs)$", "");
            boolean negative = amountText.startsWith("-") || amountText.startsWith("(");
            amountText = amountText.replaceAll("^[-(]|\\)$", "");
            if (negative
                    || (type != null
                            && MONEY_OUT.matcher(type).find()
                            && !MONEY_IN.matcher(type).find())) {
                skipped.add(new Skipped(line, "not_money_in"));
                continue;
            }
            Long amount = CsvTable.amountMinor(amountText, exponent);
            if (amount == null || amount <= 0) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            String dateText = cell(cells, col.get("date"));
            String timeText = cell(cells, col.get("time"));
            Optional<LocalDateTime> at =
                    dateTime(dateText == null ? null : (timeText == null ? dateText : dateText + " " + timeText));
            if (at.isEmpty()) {
                skipped.add(new Skipped(line, "no_date"));
                continue;
            }
            if (at.get().toLocalDate().isAfter(today)) {
                skipped.add(new Skipped(line, "future_date"));
                continue;
            }
            String id = safe(cell(cells, col.get("id")), 40);
            if (id != null && !ids.add(id)) {
                skipped.add(new Skipped(line, "duplicate"));
                continue;
            }
            String from = cell(cells, col.get("from"));
            String number = cell(cells, col.get("from_number"));
            String phone = phoneIn(number).or(() -> phoneIn(from)).orElse(null);
            payments.add(
                    new Payment(line, provider(String.join(" ", cells)), id, amount, at.get(), nameIn(from), phone));
        }
        return new Read("csv", List.copyOf(payments), List.copyOf(skipped));
    }

    private static Read sms(String text, int exponent, LocalDate today) {
        String[] lines = text.split("\n", -1);
        boolean paragraphs = text.matches("(?s).*\n\\s*\n.*");
        List<Payment> payments = new ArrayList<>();
        List<Skipped> skipped = new ArrayList<>();
        Set<String> ids = new HashSet<>();
        int start = -1;
        StringBuilder message = new StringBuilder();
        List<String[]> messages = new ArrayList<>();
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i].strip();
            if (l.isEmpty()) {
                if (start >= 0) {
                    messages.add(new String[] {String.valueOf(start + 1), message.toString()});
                    start = -1;
                    message.setLength(0);
                }
                continue;
            }
            if (!paragraphs) {
                messages.add(new String[] {String.valueOf(i + 1), l});
                continue;
            }
            if (start < 0) {
                start = i;
            } else {
                message.append(' ');
            }
            message.append(l);
        }
        if (start >= 0) {
            messages.add(new String[] {String.valueOf(start + 1), message.toString()});
        }
        if (messages.size() > MAX_LINES) {
            throw invalid(
                    "statement_too_large", "There are more than " + MAX_LINES + " messages; paste them in parts.");
        }
        for (String[] m : messages) {
            int line = Integer.parseInt(m[0]);
            String body = m[1];
            boolean in = RECEIVED.matcher(body).find();
            if (!in) {
                skipped.add(new Skipped(line, MONEY_OUT.matcher(body).find() ? "not_money_in" : "unreadable"));
                continue;
            }
            Matcher amountMatch = AMOUNT_WITH_CURRENCY.matcher(body);
            Long amount = null;
            if (amountMatch.find()) {
                String a = amountMatch.group(1) != null ? amountMatch.group(1) : amountMatch.group(2);
                amount = CsvTable.amountMinor(a, exponent);
            }
            if (amount == null || amount <= 0) {
                skipped.add(new Skipped(line, "unreadable"));
                continue;
            }
            Optional<LocalDateTime> at = dateTime(body);
            if (at.isEmpty()) {
                skipped.add(new Skipped(line, "no_date"));
                continue;
            }
            if (at.get().toLocalDate().isAfter(today)) {
                skipped.add(new Skipped(line, "future_date"));
                continue;
            }
            Matcher idMatch = TXN_ID.matcher(body);
            String id = idMatch.find() ? safe(idMatch.group(1).replaceAll("[.\\-]+$", ""), 40) : null;
            if (id != null && !ids.add(id)) {
                skipped.add(new Skipped(line, "duplicate"));
                continue;
            }
            Matcher fromMatch = FROM.matcher(body);
            String from = fromMatch.find() ? fromMatch.group(1) : null;
            payments.add(new Payment(
                    line,
                    provider(body),
                    id,
                    amount,
                    at.get(),
                    nameIn(from),
                    phoneIn(from).orElse(null)));
        }
        return new Read("sms", List.copyOf(payments), List.copyOf(skipped));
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
        String name = PHONE.matcher(text).replaceAll(" ");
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
