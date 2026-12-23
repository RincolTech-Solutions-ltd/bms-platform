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

    /** A round in which another business failed while the marked ones were being looked for; that failure comes out at its end. */
    public static void roundWithAFailingBusiness(ApplicationContext context, UUID tenant) {
        TenantJobs real = context.getBean(TenantJobs.class);
        TenantJobs failing = (TenantJobs) java.lang.reflect.Proxy.newProxyInstance(
                TenantJobs.class.getClassLoader(), new Class<?>[] {TenantJobs.class}, (proxy, method, args) -> {
                    if (method.getName().equals("callAs")) {
                        return real.callAs((UUID) args[0], (java.util.function.Supplier<?>) args[1]);
                    }
                    @SuppressWarnings("unchecked")
                    java.util.function.Consumer<UUID> work = (java.util.function.Consumer<UUID>) args[2];
                    real.callForTenant(tenant, () -> {
                        work.accept(tenant);
                        return null;
                    });
                    throw new IllegalStateException("another business failed");
                });
        new SnapshotRewriter(
                        context.getBean(org.springframework.jdbc.core.simple.JdbcClient.class),
                        context.getBean(Positions.class),
                        failing,
                        context.getBean(PlatformTransactionManager.class),
                        false)
                .run("test");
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
