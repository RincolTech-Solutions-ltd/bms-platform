package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.jobs.TenantJobs;
import java.time.Duration;
import java.util.UUID;
import org.springframework.context.ApplicationContext;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Runs the correction of stored nights for one business, as its job would (no job ticks in a test). */
public final class StoredNights {

    private StoredNights() {}

    /** @return the batches worked through */
    public static int work(ApplicationContext context, UUID tenant) {
        return context.getBean(TenantJobs.class)
                .callAs(tenant, () -> context.getBean(SnapshotRewriter.class).work(Duration.ofMinutes(5)));
    }

    public static void markWholeBook(ApplicationContext context, UUID tenant) {
        context.getBean(TenantJobs.class)
                .callAs(
                        tenant,
                        () -> new TransactionTemplate(context.getBean(PlatformTransactionManager.class)).execute(s -> {
                            context.getBean(SnapshotRewriter.class).markWholeBook();
                            return null;
                        }));
    }
}
