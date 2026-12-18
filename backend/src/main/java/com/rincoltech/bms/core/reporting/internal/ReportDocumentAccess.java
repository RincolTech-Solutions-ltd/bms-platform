package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.documents.DocumentAccess;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportPack;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.internal.RunStore.Run;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.TenantSettings;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.Principal;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Who may fetch a report file (FR-DOC-03), judged when the file is asked for and not when the run was queued: the
 * requester alone, while reports are still switched on for the tenant (the business data export of ADR-074 needs no switch), while they still hold the report's permission,
 * and while their branches and officers still cover the scope the file was made under (a user moved from all branches
 * to one cannot keep downloading the tenant-wide file for its 30 days). Anyone else, and every one of these refusals,
 * gets 404: the run is not theirs to know about. A holder of {@code core.audit.read} may read a run's status but not its
 * file. After all of that, an expired file answers 410 {@code report_expired}, so a stranger learns nothing from the
 * status code.
 */
@Component
class ReportDocumentAccess implements DocumentAccess {

    private final RunStore store;
    private final ObjectProvider<ReportRegistry> registry;
    private final BusinessClock clock;
    private final TenantSettings settings;
    private final ObjectProvider<Packs> packs;
    private final CurrentTenant tenant;

    ReportDocumentAccess(
            RunStore store,
            ObjectProvider<ReportRegistry> registry,
            BusinessClock clock,
            @org.springframework.context.annotation.Lazy TenantSettings settings,
            ObjectProvider<Packs> packs,
            @org.springframework.context.annotation.Lazy CurrentTenant tenant) {
        // Lazy: the settings service uses the documents module, which collects every DocumentAccess, this one included.
        // The registry and packs too: a screen's Export (ADR-196) reaches the settings service through its module's
        // services, so taking the registry here at start would close that loop.
        this.packs = packs;
        this.tenant = tenant;
        this.store = store;
        this.registry = registry;
        this.clock = clock;
        this.settings = settings;
    }

    @Override
    public String subjectType() {
        return RunExecutor.SUBJECT;
    }

    @Override
    public boolean hideDenial() {
        return true;
    }

    /** Only the files of the business's data export (ADR-074 decision 7), never another report's. */
    @Override
    public boolean downloadableWhenEnded(UUID subjectId, UUID documentId) {
        return store.find(subjectId)
                .filter(run -> DataExportReport.KEY.equals(run.reportKey()))
                .isPresent();
    }

    @Override
    public boolean canRead(Principal principal, UUID subjectId) {
        Run run = store.find(subjectId).orElse(null);
        if (run == null || !run.requestedBy().equals(principal.userId())) {
            return false;
        }
        ReportRegistry reports = registry.getObject();
        Optional<ReportDefinition> def = reports.find(run.reportKey());
        // A pack's files need every part's permission still held (ADR-038 decision 4).
        if (def.isEmpty() || !reports.permitted(principal, def.get())) {
            return false;
        }
        // The business's own copy of its data is fetched whatever the reports switch says (ADR-074), and so is a
        // screen's
        // Export (ADR-196): whoever may still open the screen may still take its file.
        if (!ReportRegistry.switchFree(def.get()) && !settings.reportsEnabled()) {
            return false;
        }
        ReportDefinition.Prepared prepared = new ReportDefinition.Prepared(run.params(), run.scope(), run.asOf());
        boolean allowed = def.get() instanceof ReportPack pack
                ? packs.getObject().stillAllowed(pack, prepared)
                : def.get().stillAllowed(prepared);
        if (!allowed) {
            return false;
        }
        if (run.filesDeletedAt() != null
                || (run.expiresAt() != null && !clock.now().isBefore(run.expiresAt()))) {
            throw new ApiException(
                    HttpStatus.GONE,
                    "report_expired",
                    "The report has expired",
                    "Report files are kept for 30 days. Run the report again.");
        }
        return true;
    }

    /** A screen's Export is saved under its people's name (ADR-196 decision 3); every other report keeps the server's. */
    @Override
    public Optional<String> downloadName(UUID subjectId, UUID documentId) {
        return store.find(subjectId)
                .flatMap(run -> registry.getObject()
                        .find(run.reportKey())
                        .filter(ScreenExport.class::isInstance)
                        .map(def -> ExportsApi.fileName(tenant.profile().name(), (ScreenExport) def, run)));
    }
}
