package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExportJobs;
import com.rincoltech.bms.core.reporting.internal.RunStore.Run;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A screen's Export queued by a job (issue #1331, ADR-205), through the same checks and insert as a request: the report is a
 * screen's Export offered in the business, the format one it offers, an identical open run of the requester's is reused, and
 * the run is audited for the requester by the system ({@link RunService#insert} without a request). The caller's own rate
 * limit applies, not the request's. The file is read back only from a ready run that has not expired.
 */
@Service
class ScreenExportJobsService implements ScreenExportJobs {

    static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private final RunService runs;
    private final RunStore store;
    private final ReportRegistry registry;
    private final ExportService requests;
    private final Documents documents;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final TransactionTemplate reading;

    ScreenExportJobsService(
            RunService runs,
            RunStore store,
            ReportRegistry registry,
            ExportService requests,
            Documents documents,
            CurrentTenant tenant,
            BusinessClock clock,
            PlatformTransactionManager transactions) {
        this.runs = runs;
        this.store = store;
        this.registry = registry;
        this.requests = requests;
        this.documents = documents;
        this.tenant = tenant;
        this.clock = clock;
        this.reading = new TransactionTemplate(transactions);
        this.reading.setReadOnly(true);
    }

    @Override
    public UUID queue(String exportKey, String format, Prepared prepared, UUID requester) {
        ScreenExport def = export(exportKey)
                .orElseThrow(() -> new IllegalArgumentException("not a screen's Export offered here: " + exportKey));
        if (!def.formats().contains(format)) {
            throw new IllegalArgumentException("format not offered: " + format);
        }
        RunService.Requested made = runs.insert(def, format, prepared, requester, false);
        // Woken once the job's transaction commits, as a person's request is (ExportService).
        requests.wake(made.run().status());
        return made.run().id();
    }

    private Optional<ScreenExport> export(String key) {
        return registry.findInTenant(key == null ? "" : key)
                .filter(ScreenExport.class::isInstance)
                .map(ScreenExport.class::cast);
    }

    @Override
    public Optional<String> state(UUID runId) {
        return reading.execute(s -> store.find(runId))
                .map(r -> "ready".equals(r.status()) && !live(r) ? "expired" : r.status());
    }

    private boolean live(Run r) {
        return r.filesDeletedAt() == null
                && r.documentId() != null
                && r.expiresAt() != null
                && clock.now().isBefore(r.expiresAt());
    }

    @Override
    public boolean fits(UUID runId, long maxBytes) {
        return reading.execute(s -> store.find(runId))
                .filter(r -> "ready".equals(r.status()) && live(r))
                .map(r -> r.sizeBytes() != null && r.sizeBytes() <= maxBytes)
                .orElse(false);
    }

    @Override
    public Optional<File> file(UUID runId, long maxBytes) {
        Optional<Run> found =
                reading.execute(s -> store.find(runId)).filter(r -> "ready".equals(r.status()) && live(r));
        Optional<ScreenExport> def = found.flatMap(r -> export(r.reportKey()));
        if (def.isEmpty()) {
            return Optional.empty();
        }
        Run run = found.get();
        String name = ExportsApi.fileName(tenant.profile().name(), def.get(), run);
        String type = "pdf".equals(run.format()) ? "application/pdf" : XLSX;
        try {
            return documents.readReportObject(run.documentId(), maxBytes).map(bytes -> new File(name, type, bytes));
        } catch (IllegalArgumentException e) {
            // Larger than the limit: empty. The caller checks fits first and sends its line instead of an empty row.
            return Optional.empty();
        }
    }
}
