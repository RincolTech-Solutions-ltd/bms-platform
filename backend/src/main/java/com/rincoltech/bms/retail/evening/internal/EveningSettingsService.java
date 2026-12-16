package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.identity.AdminSecurity;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.PhoneNumbers;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Settings;
import com.rincoltech.bms.retail.evening.internal.EveningApi.SettingsRequest;
import com.rincoltech.bms.retail.reports.EveningFigures;
import java.sql.Array;
import java.sql.Date;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The owner's settings of the evening report (issue #1144, ADR-170): on or off, the time, up to three WhatsApp numbers, the
 * shops, and whether to add the AI lines (off by default). Off by default; switching on is refused until the operator has
 * named the business in {@code BMS_EVENING_REPORT_TENANTS}, and needs a number. Changes take {@code If-Match} and are
 * audited without the numbers. A changed list of numbers needs the step-up of the two-step rule (checked by the controller
 * before the transaction, ADR-046) and every administrator is emailed who changed it and when, never the numbers.
 */
@Service
class EveningSettingsService {

    static final LocalTime DEFAULT_TIME = LocalTime.of(21, 30);
    static final LocalTime EARLIEST = LocalTime.of(12, 0);
    static final LocalTime LATEST = LocalTime.of(23, 45);
    static final int MAX_PHONES = 3;

    private final JdbcClient jdbc;
    private final CurrentTenant tenant;
    private final EveningFigures figures;
    private final EveningNotes notes;
    private final AuditLog audit;
    private final AdminSecurity admins;
    private final Outbox outbox;
    private final BusinessClock clock;
    private final Set<UUID> allowedTenants;

    EveningSettingsService(
            JdbcClient jdbc,
            CurrentTenant tenant,
            EveningFigures figures,
            EveningNotes notes,
            AuditLog audit,
            AdminSecurity admins,
            Outbox outbox,
            BusinessClock clock,
            @Value("${bms.retail.evening-report.tenants:}") String tenants) {
        this.jdbc = jdbc;
        this.tenant = tenant;
        this.figures = figures;
        this.notes = notes;
        this.audit = audit;
        this.admins = admins;
        this.outbox = outbox;
        this.clock = clock;
        this.allowedTenants = tenants(tenants);
    }

    static final String NUMBERS_CHANGED = "retail.evening_numbers_changed";
    private static final DateTimeFormatter WHEN = DateTimeFormatter.ofPattern("d MMM yyyy HH:mm 'UTC'", Locale.ENGLISH);

    /** The operator's list. An entry that is not a UUID names nobody, so a typo only makes the list shorter. */
    static Set<UUID> tenants(String list) {
        if (list == null) {
            return Set.of();
        }
        return Arrays.stream(list.split(","))
                .map(String::strip)
                .filter(e -> e.matches("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"))
                .map(UUID::fromString)
                .collect(Collectors.toUnmodifiableSet());
    }

    /** Whether the operator opened the report for this tenant id; the job asks before it binds anything. */
    boolean allowed(UUID tenantId) {
        return allowedTenants.contains(tenantId);
    }

    boolean allowed() {
        return allowed(tenant.profile().id());
    }

    /** The stored choices, or the defaults when there is no row. */
    record Row(
            boolean enabled,
            LocalTime sendAt,
            List<String> phones,
            List<UUID> branchIds,
            boolean aiLines,
            LocalDate lastSentOn,
            Instant updatedAt,
            int version) {

        static final Row DEFAULT = new Row(false, DEFAULT_TIME, List.of(), null, false, null, null, 0);
    }

    /** Runs in the caller's transaction. The tenant filter is a second guard behind row level security. */
    Row read() {
        return jdbc.sql("""
                        SELECT enabled, send_at, phones, branch_ids, ai_lines, last_sent_on, updated_at, version
                          FROM retail_evening_settings
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid
                        """)
                .query((rs, n) -> {
                    Array phones = rs.getArray("phones");
                    Array branches = rs.getArray("branch_ids");
                    Date last = rs.getDate("last_sent_on");
                    return new Row(
                            rs.getBoolean("enabled"),
                            rs.getTime("send_at").toLocalTime(),
                            phones == null ? List.of() : List.of((String[]) phones.getArray()),
                            branches == null ? null : List.of((UUID[]) branches.getArray()),
                            rs.getBoolean("ai_lines"),
                            last == null ? null : last.toLocalDate(),
                            rs.getTimestamp("updated_at").toInstant(),
                            rs.getInt("version"));
                })
                .optional()
                .orElse(Row.DEFAULT);
    }

    @Transactional(readOnly = true)
    Settings view() {
        return view(read());
    }

    private Settings view(Row row) {
        return new Settings(
                allowed(),
                row.enabled(),
                String.format("%02d:%02d", row.sendAt().getHour(), row.sendAt().getMinute()),
                row.phones(),
                row.branchIds(),
                row.aiLines(),
                notes.available(),
                notes.refusal(),
                row.lastSentOn(),
                row.version());
    }

    /**
     * Whether {@code request} changes the list of numbers (in order or not), read without a lock: the controller asks
     * it to decide on the step-up before the transaction, and {@link #update} decides again on the locked row.
     */
    @Transactional(readOnly = true)
    boolean changesNumbers(SettingsRequest request) {
        return changes(read(), phones(request.phones()));
    }

    private static boolean changes(Row before, List<String> phones) {
        return !new LinkedHashSet<>(before.phones()).equals(new LinkedHashSet<>(phones));
    }

    @Transactional
    Settings update(String ifMatch, SettingsRequest request, boolean proved) {
        int expected = Versions.fromIfMatch(ifMatch);
        jdbc.sql(
                        "SELECT 1 FROM retail_evening_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid FOR UPDATE")
                .query(Integer.class)
                .optional();
        Row before = read();
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        LocalTime at = LocalTime.parse(request.sendAt());
        if (at.isBefore(EARLIEST) || at.isAfter(LATEST)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("send_at", "invalid", "Pick a time from 12:00 to 23:45.")));
        }
        List<String> phones = phones(request.phones());
        List<UUID> branches = branches(request.branchIds());
        if (request.enabled() && !before.enabled() && !allowed()) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "evening_report_not_open",
                    "The evening report is not open for this business",
                    "Ask Rincol Tech to open the evening report for your business, then switch it on here.");
        }
        if (request.enabled() && phones.isEmpty()) {
            throw ApiException.rule("evening_report_needs_number", "Add the WhatsApp number to send the report to.");
        }
        boolean numbersChanged = changes(before, phones);
        if (numbersChanged && !proved) {
            throw ApiException.rule(
                    "proof_required", "Enter your own password or authenticator code to change the numbers.");
        }
        jdbc.sql("""
                        INSERT INTO retail_evening_settings (id, tenant_id, enabled, send_at, phones, branch_ids, ai_lines,
                            updated_by, version)
                        VALUES (:id, current_setting('app.tenant_id')::uuid, :enabled, :at, :phones, :branches, :ai, :by, 1)
                        ON CONFLICT (tenant_id) DO UPDATE SET enabled = EXCLUDED.enabled, send_at = EXCLUDED.send_at,
                            phones = EXCLUDED.phones, branch_ids = EXCLUDED.branch_ids, ai_lines = EXCLUDED.ai_lines,
                            updated_by = EXCLUDED.updated_by, updated_at = now(),
                            version = retail_evening_settings.version + 1
                        """)
                .param("id", UUID.randomUUID())
                .param("enabled", request.enabled())
                .param("at", java.sql.Time.valueOf(at))
                .param("phones", phones.toArray(String[]::new))
                .param("branches", branches == null ? null : branches.toArray(UUID[]::new))
                .param("ai", request.aiLines())
                .param("by", CurrentPrincipal.require().userId())
                .update();
        Row after = read();
        audit.record(new AuditLog.Entry(
                "retail.evening_report.settings_updated",
                "retail.evening",
                null,
                null,
                summary(before),
                summary(after)));
        if (numbersChanged) {
            tellAdministrators(after.phones().size());
        }
        return view(after);
    }

    /** Emails every administrator, the one who made the change included (ADR-046), who changed the numbers and when. */
    private void tellAdministrators(int count) {
        Instant now = clock.now();
        String name = admins.actorName();
        for (AdminSecurity.Holder holder : admins.holders("core.settings.manage")) {
            Map<String, String> params = new LinkedHashMap<>();
            params.put("business_name", tenant.profile().name());
            params.put("who", name == null || name.isBlank() ? "An administrator" : name);
            params.put("when", WHEN.format(now.atZone(ZoneOffset.UTC)));
            params.put("count", count == 0 ? "no number" : count == 1 ? "one number" : count + " numbers");
            outbox.enqueue(new Outbox.Message(
                    Outbox.EMAIL,
                    holder.email(),
                    NUMBERS_CHANGED,
                    params,
                    NUMBERS_CHANGED + ":" + now.toEpochMilli() + ":" + holder.userId(),
                    null,
                    null));
        }
    }

    /** Marks {@code date} as sent, in the caller's transaction. The tenant filter is a second guard behind RLS. */
    @Transactional(propagation = Propagation.MANDATORY)
    void markSent(LocalDate date) {
        jdbc.sql("""
                        UPDATE retail_evening_settings SET last_sent_on = ?
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid
                        """).param(Date.valueOf(date)).update();
    }

    /** What the audit keeps: the choices, and how many numbers, never the numbers. */
    private static Map<String, Object> summary(Row row) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("enabled", row.enabled());
        m.put("send_at", row.sendAt().toString());
        m.put("numbers", row.phones().size());
        m.put(
                "shops",
                row.branchIds() == null ? "all" : String.valueOf(row.branchIds().size()));
        m.put("ai_lines", row.aiLines());
        return m;
    }

    private static List<String> phones(List<String> raw) {
        Set<String> out = new LinkedHashSet<>();
        List<FieldProblem> problems = new ArrayList<>();
        for (String p : raw) {
            PhoneNumbers.forSms(p)
                    .ifPresentOrElse(
                            out::add,
                            () -> problems.add(new FieldProblem(
                                    "phones",
                                    "invalid_phone",
                                    "Type a Uganda mobile number, for example 0772 000 000.")));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems.subList(0, 1));
        }
        if (out.size() > MAX_PHONES) {
            throw ApiException.validation(
                    List.of(new FieldProblem("phones", "too_many", "Add at most three numbers.")));
        }
        return List.copyOf(out);
    }

    /** Null (every shop) stays null; a list must name shops of the business, at least one. */
    private List<UUID> branches(List<UUID> requested) {
        if (requested == null) {
            return null;
        }
        Set<UUID> shops = figures.shops().stream().map(EveningFigures.Shop::id).collect(Collectors.toSet());
        List<UUID> out = requested.stream().distinct().toList();
        if (out.isEmpty() || !shops.containsAll(out)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("branch_ids", "invalid", "Pick at least one of your shops.")));
        }
        return out;
    }
}
