package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.internal.RunService.Requested;
import com.rincoltech.bms.core.reporting.internal.RunStore.Run;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * A screen's Export (issue #1243, ADR-196): one endpoint family over the report-run engine. A request is checked as a report
 * run is ({@link RunService#checked}: permission, format, parameters, then the export's own prepare, which freezes what the
 * caller may see), queued as a run of the caller, and the runner is woken as soon as the request commits, so a small export is
 * ready while the screen waits rather than at the runner's next 15 second tick. The reports switch is not asked: the caller can
 * already read these figures on the screen. Only the requester may read an export, and only an Export run is one.
 */
@Service
class ExportService {

    private final RunService runs;
    private final RunStore store;
    private final ReportRegistry registry;
    private final ReportRunner runner;
    private final ReportsProperties limits;
    private final Idempotency idempotency;
    private final CurrentTenant tenant;
    private final boolean wake;

    ExportService(
            RunService runs,
            RunStore store,
            ReportRegistry registry,
            ReportRunner runner,
            ReportsProperties limits,
            Idempotency idempotency,
            CurrentTenant tenant,
            @Value("${bms.reports.runner-enabled:true}") boolean runnerEnabled) {
        this.runs = runs;
        this.store = store;
        this.registry = registry;
        this.runner = runner;
        this.limits = limits;
        this.idempotency = idempotency;
        this.tenant = tenant;
        // The integration tests switch the runner's job off and drive its tick themselves; they are not woken either.
        this.wake = runnerEnabled;
    }

    @Transactional
    ExportsApi.ExportView request(String idempotencyKey, ExportsApi.ExportRequest request) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            return queue(request);
        }
        Idempotency.Outcome<ExportsApi.ExportView> outcome = idempotency.once(
                idempotencyKey, "POST", "/api/v1/exports", request, ExportsApi.ExportView.class, () -> queue(request));
        return outcome.body();
    }

    /** Queues the caller's export, or returns an identical one of theirs still queued or running. */
    private ExportsApi.ExportView queue(ExportsApi.ExportRequest request) {
        Principal principal = CurrentPrincipal.require();
        ScreenExport def = export(request.exportKey());
        Prepared prepared = runs.checked(principal, def, request.format(), request.params());
        Requested made = runs.insert(def, request.format(), prepared, principal.userId(), true);
        return view(store.find(made.run().id()).orElseThrow(), def);
    }

    @Transactional(readOnly = true)
    ExportsApi.ExportView get(UUID id) {
        Principal principal = CurrentPrincipal.require();
        Run run = store.find(id)
                .filter(r -> r.requestedBy().equals(principal.userId()))
                .orElseThrow(ApiException::notFound);
        ScreenExport def = registry.find(run.reportKey())
                .filter(ScreenExport.class::isInstance)
                .map(ScreenExport.class::cast)
                .orElseThrow(ApiException::notFound);
        return view(run, def);
    }

    private ScreenExport export(String key) {
        return registry.findInTenant(key == null ? "" : key)
                .filter(ScreenExport.class::isInstance)
                .map(ScreenExport.class::cast)
                .orElseThrow(() -> new ApiException(
                        HttpStatus.NOT_FOUND,
                        "export_not_found",
                        "Export not found",
                        "This screen has no export in this business."));
    }

    private ExportsApi.ExportView view(Run run, ScreenExport def) {
        ReportsApi.RunView v = runs.view(run);
        return new ExportsApi.ExportView(
                v.id(),
                v.reportKey(),
                v.format(),
                v.status(),
                v.params(),
                v.rowCount(),
                v.files().isEmpty() ? null : v.files().getFirst().documentId(),
                ExportsApi.fileName(tenant.profile().name(), def, run),
                limits.notifies(run.createdAt(), run.finishedAt(), v.rowCount()),
                v.expiresAt(),
                v.expired(),
                v.error());
    }

    /**
     * Wakes the runner for a queued export, only once the run is committed: the controller calls it after {@link #request}
     * has returned, and no filter wraps a request in a transaction, so it wakes the runner at once; should a caller still hold
     * a transaction, the wake waits for its commit (review of #1280), so the runner's tick never misses the new run.
     */
    void wake(ExportsApi.ExportView view) {
        wake(view.status());
    }

    /** As {@link #wake(ExportsApi.ExportView)}, for a run a job queued (issue #1331, ADR-205), by its status. */
    void wake(String status) {
        if (wake && "queued".equals(status)) {
            afterCommit(runner::wake);
        }
    }

    /** Runs {@code action} now when no transaction is open on this thread, else after that transaction commits. */
    static void afterCommit(Runnable action) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            action.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                action.run();
            }
        });
    }
}
