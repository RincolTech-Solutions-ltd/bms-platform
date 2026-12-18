package com.rincoltech.bms.retail.leakage.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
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
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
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
 * notice's event reference and the message's idempotency key, so a rerun of the same week sends nothing twice.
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
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    LeakageWeekly(
            LeakageService service,
            LeakageRepository repo,
            ApplicationEventPublisher events,
            Outbox outbox,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.service = service;
        this.repo = repo;
        this.events = events;
        this.outbox = outbox;
        this.tenant = tenant;
        this.clock = clock;
    }

    /** The note of the bound business, in the caller's transaction; returns the number of findings. */
    int send() {
        LeakageService.Computed computed = service.forBusiness();
        List<Draft> drafts = computed.drafts();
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
        List<String> phones = repo.eveningPhones();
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
                return "one seller";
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
        return out.append("Open Business evaluation in the app to see who and the records behind each.")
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
