package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.EmailAttachments;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * The files of an evening report's WhatsApp row (issue #1144, ADR-170): the picture ({@code retail_evening_png:<date>}) and its
 * PDF ({@code retail_evening_pdf:<date>}), drawn once when the day was stored and read back from it for the row's own
 * business, only the one asked for, so the relay's downloads cost no drawing and always match what was queued. A file the
 * owner asked for by replying (issue #1331, ADR-205) is read from its Export's run, through {@link EveningReplies#file}.
 */
final class EveningFiles {

    private EveningFiles() {}

    private static Optional<byte[]> stored(
            TenantJobs tenantJobs, EveningReportService reports, UUID tenantId, String id, boolean pdf) {
        LocalDate date;
        try {
            date = LocalDate.parse(id);
        } catch (DateTimeParseException e) {
            return Optional.empty();
        }
        return tenantJobs.callAs(tenantId, () -> reports.storedFile(date, pdf));
    }

    @Component
    static class Png implements EmailAttachments {

        private final TenantJobs tenantJobs;
        private final EveningReportService reports;

        Png(TenantJobs tenantJobs, EveningReportService reports) {
            this.tenantJobs = tenantJobs;
            this.reports = reports;
        }

        @Override
        public String kind() {
            return EveningReportService.PNG_KIND;
        }

        @Override
        public Optional<Attachment> read(UUID tenantId, String id) {
            return stored(tenantJobs, reports, tenantId, id, false)
                    .map(b -> new Attachment("evening-report-" + id + ".png", "image/png", b));
        }
    }

    @Component
    static class Pdf implements EmailAttachments {

        private final TenantJobs tenantJobs;
        private final EveningReportService reports;

        Pdf(TenantJobs tenantJobs, EveningReportService reports) {
            this.tenantJobs = tenantJobs;
            this.reports = reports;
        }

        @Override
        public String kind() {
            return EveningReportService.PDF_KIND;
        }

        @Override
        public Optional<Attachment> read(UUID tenantId, String id) {
            return stored(tenantJobs, reports, tenantId, id, true)
                    .map(b -> new Attachment("evening-report-" + id + ".pdf", "application/pdf", b));
        }
    }

    /** The workbook of a reply's row (issue #1331, ADR-205): {@code retail_evening_reply_xlsx:<reply id>}. */
    @Component
    static class ReplyXlsx implements EmailAttachments {

        private final EveningReplies replies;

        ReplyXlsx(EveningReplies replies) {
            this.replies = replies;
        }

        @Override
        public String kind() {
            return EveningReplies.XLSX_KIND;
        }

        @Override
        public Optional<Attachment> read(UUID tenantId, String id) {
            return replies.file(tenantId, id, "xlsx").map(f -> new Attachment(f.name(), f.contentType(), f.bytes()));
        }
    }

    /** The PDF of a reply's row (issue #1331, ADR-205): {@code retail_evening_reply_pdf:<reply id>}. */
    @Component
    static class ReplyPdf implements EmailAttachments {

        private final EveningReplies replies;

        ReplyPdf(EveningReplies replies) {
            this.replies = replies;
        }

        @Override
        public String kind() {
            return EveningReplies.PDF_KIND;
        }

        @Override
        public Optional<Attachment> read(UUID tenantId, String id) {
            return replies.file(tenantId, id, "pdf").map(f -> new Attachment(f.name(), f.contentType(), f.bytes()));
        }
    }
}
