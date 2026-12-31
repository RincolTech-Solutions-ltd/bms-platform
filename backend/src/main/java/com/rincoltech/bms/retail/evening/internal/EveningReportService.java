package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.core.notifications.NumberKeys;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Expense;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Seller;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import com.rincoltech.bms.retail.evening.internal.EveningApi.SoldAtList;
import com.rincoltech.bms.retail.reports.EveningFigures;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * The evening close report of the bound business (issue #1144, ADR-170): a day's report built from {@link EveningFigures}, the
 * day before and the same day last week beside it, read live as every screen is; the copy sent to WhatsApp read back as it
 * was sent; and the evening send, once per business and day, at or after the owner's time. The send runs in steps, so a
 * failure never draws twice: the report is made with its What to look at lines and the picture and PDF drawn, all outside any
 * transaction; the day is stored with its files in one transaction; then one WhatsApp outbox row is queued per number and the day marked sent in another. A rerun finds the stored day and only queues. The outbox key names the
 * business, the day and a hash of the number, so a rerun never sends twice and no key carries a number. A send after the
 * owner's time by more than {@link #LATE} (the application was not running) says so in its caption, and days missed
 * altogether are audited.
 */
@Service
class EveningReportService {

    private static final Logger log = LoggerFactory.getLogger(EveningReportService.class);

    static final String TEMPLATE = "retail.evening_report";
    static final String PNG_KIND = "retail_evening_png";
    static final String PDF_KIND = "retail_evening_pdf";

    private final EveningFigures figures;
    private final EveningSettingsService settings;
    private final EveningPicture picture;
    private final EveningLinks links;
    private final Outbox outbox;
    private final AuditLog audit;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final JdbcClient jdbc;
    private final ObjectMapper mapper;
    private final TransactionTemplate reading;
    private final TransactionTemplate writing;
    private final TransactionTemplate alone;
    private final NumberKeys numberKeys;
    private final Branches places;

    EveningReportService(
            EveningFigures figures,
            EveningSettingsService settings,
            EveningPicture picture,
            EveningLinks links,
            Outbox outbox,
            AuditLog audit,
            CurrentTenant tenant,
            BusinessClock clock,
            JdbcClient jdbc,
            ObjectMapper mapper,
            PlatformTransactionManager transactions,
            NumberKeys numberKeys,
            Branches places) {
        this.places = places;
        this.numberKeys = numberKeys;
        this.figures = figures;
        this.settings = settings;
        this.picture = picture;
        this.links = links;
        this.outbox = outbox;
        this.audit = audit;
        this.tenant = tenant;
        this.clock = clock;
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.reading = new TransactionTemplate(transactions);
        this.reading.setReadOnly(true);
        this.writing = new TransactionTemplate(transactions);
        // The link and its failure's audit always in a transaction of their own (issue #1314): a failure costs the
        // link,
        // never the report, even if a caller ever wraps the send in a transaction again.
        this.alone = new TransactionTemplate(transactions);
        this.alone.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    /**
     * The report of {@code date} as the page shows it: the live figures of the shops the owner chose, with no What to look at
     * lines and naming when a copy was sent; or, with {@code asSent}, that copy (404 when none was sent). A day after today is refused.
     */
    Report report(LocalDate date, boolean asSent) {
        LocalDate day = day(date);
        return reading.execute(status -> {
            Optional<Report> sent = stored(day);
            if (asSent) {
                return sent.orElseThrow(EveningReportService::noCopy);
            }
            Report live = build(day, settings.read().branchIds());
            return live.withSentCopy(sent.map(Report::sentAt).orElse(null));
        });
    }

    private LocalDate day(LocalDate date) {
        LocalDate day = date == null ? today() : date;
        if (day.isAfter(today())) {
            throw ApiException.rule("evening_report_future", "Pick today or an earlier day.");
        }
        return day;
    }

    private static ApiException noCopy() {
        return new ApiException(
                HttpStatus.NOT_FOUND,
                "evening_report_not_sent",
                "No copy of this day was sent",
                "The report of this day was not sent to WhatsApp. The live figures are shown instead.");
    }

    /** A file of the page: the picture or the PDF, of the live figures or of the copy sent. */
    record File(LocalDate date, byte[] bytes) {}

    /** The picture or the PDF only, never both: the sent copy's stored file, or drawn now from the live figures. */
    File file(LocalDate date, boolean pdf, boolean asSent) {
        LocalDate day = day(date);
        if (asSent) {
            byte[] bytes = storedFile(day, pdf).orElseThrow(EveningReportService::noCopy);
            return new File(day, bytes);
        }
        Report live = report(day, false);
        return new File(day, pdf ? picture.pdf(live) : picture.png(live));
    }

    /** The copy sent, or empty when none was. Runs in the caller's transaction; the tenant filter is a second guard. */
    Optional<Report> stored(LocalDate date) {
        return jdbc.sql("""
                        SELECT report, ai_provider, queued_at FROM retail_evening_reports
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND business_date = ?
                           AND queued_at IS NOT NULL
                        """)
                .param(Date.valueOf(date))
                .query((rs, n) -> read(rs).sent(rs.getTimestamp("queued_at").toInstant()))
                .optional();
    }

    /** A stored day. The lines an AI wrote, before our code wrote them, are never shown again (issue #1378). */
    private Report read(ResultSet rs) throws SQLException {
        Report made = mapper.readValue(rs.getString("report"), Report.class);
        return rs.getString("ai_provider") == null ? made : made.withLines(List.of());
    }

    /** The day made for sending, queued or not, or empty. Runs in the caller's transaction. */
    private Optional<Report> made(LocalDate date) {
        return jdbc.sql("""
                        SELECT report, ai_provider FROM retail_evening_reports
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND business_date = ?
                        """)
                .param(Date.valueOf(date))
                .query((rs, n) -> read(rs))
                .optional();
    }

    /**
     * The stored picture or PDF of the copy sent, read in a transaction of its own. One that holds lines an AI wrote is drawn
     * again from the same stored figures without them.
     */
    Optional<byte[]> storedFile(LocalDate date, boolean pdf) {
        String column = pdf ? "pdf" : "png";
        record Stored(byte[] bytes, Report withoutLines) {}
        Optional<Stored> found = reading.execute(status -> jdbc.sql("SELECT " + column
                        + ", report, ai_provider FROM retail_evening_reports"
                        + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND business_date = ?"
                        + " AND queued_at IS NOT NULL")
                .param(Date.valueOf(date))
                .query((rs, n) -> new Stored(rs.getBytes(1), rs.getString("ai_provider") == null ? null : read(rs)))
                .optional());
        return found.map(f -> f.withoutLines() == null
                ? f.bytes()
                : pdf ? picture.pdf(f.withoutLines()) : picture.png(f.withoutLines()));
    }

    /** Builds the report of {@code date} for the shops {@code branchIds} (every shop when null). Reads; writes nothing. */
    Report build(LocalDate date, List<UUID> branchIds) {
        EveningFigures.Day day = figures.day(branchIds, date);
        Map<UUID, EveningFigures.ShopDay> before = byShop(figures.day(branchIds, date.minusDays(1)));
        Map<UUID, EveningFigures.ShopDay> lastWeek = byShop(figures.day(branchIds, date.minusWeeks(1)));
        List<ShopDay> shops = new ArrayList<>();
        for (EveningFigures.ShopDay s : day.shops()) {
            shops.add(shopDay(s, date, before.get(s.branchId()), lastWeek.get(s.branchId())));
        }
        return new Report(
                date,
                tenant.profile().name(),
                day.currency(),
                tenant.profile().timezone().getId(),
                total(shops, date),
                shops,
                day.topItems().stream()
                        .map(i -> new Item(i.name(), i.unit(), i.quantity(), i.salesMinor()))
                        .toList(),
                day.runningOut().stream()
                        .map(o -> new RunningOut(o.shop(), o.name(), o.unit(), o.left(), o.daysLeft()))
                        .toList(),
                day.owing().stream()
                        .map(o -> new Owing(o.name(), o.owedMinor(), o.overdueMinor(), o.oldestDays()))
                        .toList(),
                day.sellers().stream()
                        .map(s -> new Seller(s.name(), s.salesMinor(), s.saleCount()))
                        .toList(),
                day.cancels().stream()
                        .map(k -> new Cancel(
                                k.kind(), k.saleNo(), k.shop(), k.at(), k.by(), k.seller(), k.reason(), k.valueMinor()))
                        .toList(),
                List.of(),
                null,
                null,
                FiguresCover.named(
                        shops.stream().map(ShopDay::name).toList(),
                        figures.shops().size(),
                        // The report holds open shops only: a shop closed since has its sales of that day left out.
                        places.all().stream().anyMatch(b -> !b.active() && b.sellsGoods())),
                day.soldAtLists().stream()
                        .map(l -> new SoldAtList(l.name(), l.salesMinor()))
                        .toList());
    }

    private static Map<UUID, EveningFigures.ShopDay> byShop(EveningFigures.Day day) {
        Map<UUID, EveningFigures.ShopDay> out = new LinkedHashMap<>();
        day.shops().forEach(s -> out.put(s.branchId(), s));
        return out;
    }

    private static ShopDay shopDay(
            EveningFigures.ShopDay s, LocalDate date, EveningFigures.ShopDay before, EveningFigures.ShopDay lastWeek) {
        ShopDayCash.Cash cash = s.cash();
        return new ShopDay(
                s.branchId(),
                s.name(),
                s.salesMinor(),
                s.saleCount(),
                s.cashMinor(),
                s.mobileMoneyMinor(),
                s.creditMinor(),
                s.otherMinor(),
                s.profitMinor(),
                cash.expensesMinor(),
                cash.expenses().stream()
                        .map(e -> new Expense(e.category(), e.amountMinor()))
                        .toList(),
                cash.savingsMinor(),
                cash.cashExpectedMinor(),
                cash.expectedToBankMinor(),
                cash.bankedMinor(),
                compare(date.minusDays(1), before),
                compare(date.minusWeeks(1), lastWeek));
    }

    private static Compare compare(LocalDate date, EveningFigures.ShopDay s) {
        return s == null ? new Compare(date, 0, 0) : new Compare(date, s.salesMinor(), s.profitMinor());
    }

    /** Every shop added up, the expense categories merged by name in the order they first appear. */
    static ShopDay total(List<ShopDay> shops, LocalDate date) {
        long[] f = new long[13];
        Map<String, Long> expenses = new LinkedHashMap<>();
        for (ShopDay s : shops) {
            long[] v = {
                s.salesMinor(),
                s.saleCount(),
                s.cashMinor(),
                s.mobileMoneyMinor(),
                s.creditMinor(),
                s.otherMinor(),
                s.profitMinor(),
                s.expensesMinor(),
                s.savingsMinor(),
                s.cashExpectedMinor(),
                s.expectedToBankMinor(),
                s.bankedMinor(),
                0
            };
            for (int i = 0; i < v.length; i++) {
                f[i] = Math.addExact(f[i], v[i]);
            }
            for (Expense e : s.expenses()) {
                expenses.merge(e.category(), e.amountMinor(), Math::addExact);
            }
        }
        long ySales = shops.stream().mapToLong(s -> s.yesterday().salesMinor()).sum();
        long yProfit =
                shops.stream().mapToLong(s -> s.yesterday().profitMinor()).sum();
        long wSales = shops.stream().mapToLong(s -> s.lastWeek().salesMinor()).sum();
        long wProfit = shops.stream().mapToLong(s -> s.lastWeek().profitMinor()).sum();
        return new ShopDay(
                null,
                shops.size() == 1 ? shops.getFirst().name() : "All shops",
                f[0],
                f[1],
                f[2],
                f[3],
                f[4],
                f[5],
                f[6],
                f[7],
                expenses.entrySet().stream()
                        .map(e -> new Expense(e.getKey(), e.getValue()))
                        .toList(),
                f[8],
                f[9],
                f[10],
                f[11],
                new Compare(date.minusDays(1), ySales, yProfit),
                new Compare(date.minusWeeks(1), wSales, wProfit));
    }

    /** What one evening tick did for the bound business. */
    enum Outcome {
        OFF,
        NOT_YET,
        DONE_TODAY,
        QUEUED
    }

    /**
     * The evening send of the bound business, when it is allowed and on, has a number, its time has come and today has not
     * gone. Call outside a transaction: the drawing takes a few seconds.
     */
    Outcome sendIfDue() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            // Issue #1314: inside a transaction a failed link would roll the report back with it (issue #1313).
            throw new IllegalStateException("the evening send runs outside a transaction");
        }
        EveningSettingsService.Row row = reading.execute(status -> settings.read());
        if (!settings.allowed() || !row.enabled() || row.phones().isEmpty()) {
            return Outcome.OFF;
        }
        ZoneId zone = tenant.profile().timezone();
        ZonedDateTime now = clock.now().atZone(zone);
        LocalDate today = now.toLocalDate();
        if (today.equals(row.lastSentOn())) {
            return Outcome.DONE_TODAY;
        }
        if (now.toLocalTime().isBefore(row.sendAt())) {
            return Outcome.NOT_YET;
        }
        if (reading.execute(status -> made(today)).isEmpty()) {
            Report report = reading.execute(status -> build(today, row.branchIds()));
            Report made = row.aiLines() ? report.withLines(lines(report, row.branchIds(), now.toLocalTime())) : report;
            EveningPicture.Picture drawn = picture.render(made);
            writing.executeWithoutResult(status -> store(today, made, drawn));
        }
        boolean late = now.toLocalTime().isAfter(row.sendAt().plus(LATE));
        List<LocalDate> missed = missed(row, today, zone);
        Map<String, String> link = links(today, row.phones());
        int queued = writing.execute(status -> queue(today, row, late, missed, link));
        log.info("evening report queued date={} messages={} late={} missed={}", today, queued, late, missed.size());
        return Outcome.QUEUED;
    }

    /** What to look at on {@code report}, a day still open at {@code at}: set against the same hours of last week. */
    List<String> lines(Report report, List<UUID> branchIds, LocalTime at) {
        return reading.execute(status -> EveningLines.of(
                report,
                new EveningLines.Moment(
                        at,
                        figures.salesUntil(branchIds, report.businessDate().minusWeeks(1), at),
                        figures.creditWhenPaid(report.businessDate()),
                        branchIds != null
                                && report.shops().size() < figures.shops().size())));
    }

    /** A send this long after the owner's time says it is late. */
    static final java.time.Duration LATE = java.time.Duration.ofMinutes(30);

    /**
     * The days after the last one sent (or the last change of the settings, when later) and before today on which nothing
     * was sent: the application was not running all evening. At most a month is listed.
     */
    static List<LocalDate> missed(EveningSettingsService.Row row, LocalDate today, ZoneId zone) {
        if (row.lastSentOn() == null) {
            return List.of();
        }
        LocalDate from = row.lastSentOn();
        if (row.updatedAt() != null) {
            LocalDate changed = row.updatedAt().atZone(zone).toLocalDate();
            if (changed.isAfter(from)) {
                from = changed;
            }
        }
        List<LocalDate> out = new ArrayList<>();
        for (LocalDate d = from.plusDays(1); d.isBefore(today) && out.size() < 31; d = d.plusDays(1)) {
            out.add(d);
        }
        return out;
    }

    /** Stores the day with its lines, picture and PDF, once; a second instance that raced this one keeps the first. */
    private void store(LocalDate today, Report report, EveningPicture.Picture drawn) {
        jdbc.sql("""
                        INSERT INTO retail_evening_reports (id, tenant_id, business_date, report, png, pdf,
                            created_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, CAST(? AS jsonb), ?, ?, ?)
                        ON CONFLICT (tenant_id, business_date) DO NOTHING
                        """)
                .params(
                        UUID.randomUUID(),
                        Date.valueOf(today),
                        mapper.writeValueAsString(report.sent(null)),
                        drawn.png(),
                        drawn.pdf(),
                        Timestamp.from(clock.now()))
                .update();
    }

    /** Audited when the day went out without its link; the operator's monitor alerts on it (issue #1313). */
    static final String LINK_FAILED = "retail.evening_report.link_failed";

    /**
     * The day's link of each number (issue #1307, ADR-204; one per number since issue #1314), made in its own transaction so
     * that a failure costs the links and never the evening report (issue #1313): logged, audited as {@link #LINK_FAILED}
     * for the operator's monitor, and the messages go without the link line. Empty when they could not be made. A send
     * tried again for the same day gets the same links back, not new ones.
     */
    private Map<String, String> links(LocalDate today, List<String> phones) {
        try {
            return alone.execute(status -> links.make(today, phones));
        } catch (RuntimeException e) {
            String error = e.getClass().getSimpleName();
            log.error("evening report link failed date={} error={}; sending without it", today, error);
            try {
                alone.executeWithoutResult(status -> audit.record(AuditLog.Entry.created(
                        LINK_FAILED, "retail.evening", null, null, Map.of("date", today.toString(), "error", error))));
            } catch (RuntimeException again) {
                log.error(
                        "evening report link failure not audited error={}",
                        again.getClass().getSimpleName());
            }
            return Map.of();
        }
    }

    private int queue(
            LocalDate today,
            EveningSettingsService.Row row,
            boolean late,
            List<LocalDate> missed,
            Map<String, String> link) {
        Report sent = made(today).orElseThrow(() -> new IllegalStateException("the evening report was not stored"));
        jdbc.sql("""
                        UPDATE retail_evening_reports SET queued_at = ?
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND business_date = ?
                           AND queued_at IS NULL
                        """).params(Timestamp.from(clock.now()), Date.valueOf(today)).update();
        Instant expires = clock.now().plus(java.time.Duration.ofHours(36));
        String base = "retail.evening:" + tenant.profile().id() + ":" + today + ":";
        int queued = 0;
        for (String phone : row.phones()) {
            Map<String, String> params = new LinkedHashMap<>();
            // A link that opens this day in the app for the owner (issue #1307, ADR-204), the number's own (issue
            // #1314);
            // the address holds only a token. None when it could not be made: the report still goes (issue #1313).
            params.put("text", EveningText.caption(sent, late ? row.sendAt() : null, link.get(phone), links.days()));
            params.put(EmailAttachments.PARAM, PNG_KIND + ":" + today);
            params.put(EmailAttachments.SECOND_PARAM, PDF_KIND + ":" + today);
            if (outbox.enqueue(new Outbox.Message(
                    Outbox.WHATSAPP, phone, TEMPLATE, params, base + numberKeys.of(phone), null, expires))) {
                queued++;
            }
        }
        settings.markSent(today);
        if (!missed.isEmpty()) {
            audit.record(AuditLog.Entry.created(
                    "retail.evening_report.missed",
                    "retail.evening",
                    null,
                    null,
                    Map.of("dates", missed.stream().map(LocalDate::toString).toList())));
        }
        audit.record(AuditLog.Entry.created(
                "retail.evening_report.queued",
                "retail.evening",
                null,
                null,
                Map.of(
                        "date",
                        today.toString(),
                        "messages",
                        queued,
                        "ai_lines",
                        sent.aiLines().size(),
                        "late",
                        late)));
        return queued;
    }
}
