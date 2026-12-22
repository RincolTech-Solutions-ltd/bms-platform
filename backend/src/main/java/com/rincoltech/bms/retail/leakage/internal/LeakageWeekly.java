package com.rincoltech.bms.retail.leakage.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.PushNotice;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import java.time.Duration;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.IsoFields;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Component;

/**
 * The owner's private weekly note of Where money is leaking (issue #1152, ADR-195): every Sunday at 18:00 on the Kampala
 * clock, for each active business with the retail module, the findings over the whole business. With none, nothing is
 * sent. Otherwise an in-app notice goes to the Owner (or, with no Owner named, to the administrators who also read profit),
 * with the count only, as every notice on a lock screen (ADR-050); and when the business has the evening report on (ADR-170),
 * the top three findings go as text to its numbers through the same WhatsApp relay, with no person named. The week is the
 * notice's event reference and the message's idempotency key, so a rerun of the same week sends nothing twice. The
 * WhatsApp goes only to a business the operator opened the evening report for ({@code BMS_EVENING_REPORT_TENANTS}, the
 * same list the evening job reads, section 7.11.21): a business taken off the list, or the list set to {@code off}, gets
 * the in-app notice only.
 */
@Component
class LeakageWeekly {

    static final String TEMPLATE = "retail.leakage_weekly";
    static final String ADMINS = "core.settings.manage";

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.UK);

    private final LeakageService service;
    private final LeakageRepository repo;
    private final ApplicationEventPublisher events;
    private final Outbox outbox;
    private final AuditLog audit;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final Set<UUID> eveningTenants;

    LeakageWeekly(
            LeakageService service,
            LeakageRepository repo,
            ApplicationEventPublisher events,
            Outbox outbox,
            AuditLog audit,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value("${bms.retail.evening-report.tenants:}") String eveningTenants) {
        this.service = service;
        this.repo = repo;
        this.events = events;
        this.outbox = outbox;
        this.audit = audit;
        this.tenant = tenant;
        this.clock = clock;
        this.eveningTenants = tenants(eveningTenants);
    }

    /**
     * The operator's evening list, read as the evening job reads it: an entry that is not a UUID names nobody, so
     * {@code off} or a typo sends no WhatsApp.
     */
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

    /** The note of the bound business, in the caller's transaction; returns the number of findings. */
    int send() {
        LeakageService.Computed computed = service.forBusiness();
        // A shop with no banking recorded is told so on the card, not every Sunday; and one that stopped recording
        // them, once.
        List<Draft> drafts = computed.drafts().stream()
                .filter(d -> !d.kind().equals(LeakageRules.NO_BANKINGS))
                .filter(d -> d.once() == null || !repo.told(d.branchId(), d.kind(), d.once()))
                .toList();
        if (drafts.isEmpty()) {
            return 0;
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        String week = today.get(IsoFields.WEEK_BASED_YEAR) + "-W" + today.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR);
        UUID owner = repo.owner();
        PushNotice.Audience audience = owner != null
                ? new PushNotice.Users(Set.of(owner))
                : new PushNotice.Holders(ADMINS, null, null, Set.of(LeakageService.PROFIT_READ));
        events.publishEvent(new PushNotice(
                TEMPLATE,
                week,
                audience,
                Map.of("count_words", countWords(drafts.size()), "path", "/staff/retail/evaluation")));
        List<String> phones = eveningTenants.contains(tenant.profile().id()) ? repo.eveningPhones() : List.of();
        if (!phones.isEmpty()) {
            String text = text(drafts, computed.shops(), today);
            String base = "retail.leakage:" + tenant.profile().id() + ":" + week + ":";
            for (String phone : phones) {
                outbox.enqueue(new Outbox.Message(
                        Outbox.WHATSAPP,
                        phone,
                        TEMPLATE,
                        Map.of("text", text),
                        base + phone.replaceAll("\\D", ""),
                        null,
                        clock.now().plus(Duration.ofHours(36))));
            }
        }
        drafts.stream()
                .filter(d -> d.once() != null)
                .forEach(d -> audit.record(AuditLog.Entry.created(
                        LeakageRepository.TOLD,
                        "retail.leakage",
                        d.branchId(),
                        d.branchId(),
                        Map.of("kind", d.kind(), "last_banking", d.once()))));
        return drafts.size();
    }

    /** "1 thing", "4 things". */
    static String countWords(int n) {
        return n == 1 ? "1 thing" : n + " things";
    }

    /** The WhatsApp text: the shops by name, a person never (the message leaves the app). */
    static String text(List<Draft> drafts, Map<UUID, String> shops, LocalDate today) {
        Names names = new Names() {
            @Override
            public String shop(UUID branchId) {
                return branchId == null ? "All shops" : shops.getOrDefault(branchId, "A shop");
            }

            @Override
            public String seller(UUID userId) {
                return "one person";
            }
        };
        StringBuilder out = new StringBuilder("Where money is leaking, the 4 weeks to " + DAY.format(today) + ":\n");
        for (int i = 0; i < Math.min(LeakageService.TOP, drafts.size()); i++) {
            out.append(i + 1)
                    .append(". ")
                    .append(drafts.get(i).words().apply(names))
                    .append('\n');
        }
        if (drafts.size() > LeakageService.TOP) {
            out.append("And ").append(drafts.size() - LeakageService.TOP).append(" more. ");
        }
        return out.append("Open Business evaluation in the app to see the records behind each.")
                .toString();
    }

    @Configuration(proxyBeanMethods = false)
    static class Jobs {

        static final String NAME = "retail.leakage-weekly";

        @Bean
        RecurringTask<Void> retailLeakageWeekly(TenantJobs tenantJobs, LeakageWeekly weekly) {
            // Sunday 18:00 on the Kampala clock, after most shops close.
            return Tasks.recurring(NAME, Schedules.cron("0 0 18 * * SUN", BusinessClock.DEFAULT_ZONE))
                    .execute((instance, context) ->
                            tenantJobs.forEachActiveTenantWithModule(NAME, "retail", tenantId -> weekly.send()));
        }
    }
}
