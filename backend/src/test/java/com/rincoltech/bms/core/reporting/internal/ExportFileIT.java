package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The file of an export served by the app itself (issue #1881, FR-RPT-25): {@code GET /api/v1/exports/{run_id}/file} answers
 * the file as an attachment under its own name, with the checks and the audit entry of the run's signed address. Another
 * person's run and another business's get the 404 of a run that does not exist, a run not made yet is 409, an expired one
 * 410, and the person who lost the export's permission is refused as the signed address refuses them. Uses the synthetic
 * export of {@link ExportsIT}; every name and figure is fabricated.
 */
@Import({TestReports.class, ExportsIT.TestExports.class})
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.data-export.weekly-enabled=false"
        })
class ExportFileIT extends ReportsItSupport {

    private ResponseEntity<JsonNode> export(TestDatabase.Fixture t, UUID user, String format) {
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(
                        Map.of("export_key", ExportsIT.KEY, "format", format, "params", Map.of()),
                        headers(t, user, PORTFOLIO)),
                JsonNode.class);
    }

    private ResponseEntity<byte[]> file(TestDatabase.Fixture t, UUID user, String permissions, String runId) {
        return http.exchange(
                "/api/v1/exports/" + runId + "/file",
                HttpMethod.GET,
                new HttpEntity<>(headers(t, user, permissions)),
                byte[].class);
    }

    private JsonNode ready(TestDatabase.Fixture t, UUID user, String format) throws InterruptedException {
        String id = export(t, user, format).getBody().get("id").asString();
        drain();
        JsonNode done = call(HttpMethod.GET, "/api/v1/exports/" + id, t, user, PORTFOLIO)
                .getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
        return done;
    }

    private static List<String> audits(String action, String documentId) {
        return TestDatabase.owner()
                .sql(
                        "SELECT actor_user_id::text FROM audit_log WHERE action = ? AND entity_id = ?::uuid ORDER BY created_at")
                .params(action, documentId)
                .query(String.class)
                .list();
    }

    @Test
    void theOwnFileIsServedUnderItsNameWithTheSignedAddresssAuditEntry() throws Exception {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        JsonNode pdf = ready(t, user, "pdf");
        String documentId = pdf.get("document_id").asString();

        ResponseEntity<byte[]> answer = file(t, user, PORTFOLIO, pdf.get("id").asString());
        assertThat(answer.getStatusCode().value()).isEqualTo(200);
        assertThat(answer.getHeaders().getContentType()).hasToString("application/pdf");
        assertThat(answer.getHeaders().getFirst("Content-Disposition"))
                .startsWith("attachment")
                .contains(pdf.get("file_name").asString());
        assertThat(answer.getHeaders().getCacheControl()).contains("no-store");
        assertThat(answer.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(new String(answer.getBody(), 0, 5, java.nio.charset.StandardCharsets.US_ASCII))
                .isEqualTo("%PDF-");
        // The same entry a signed address of the run writes, by the same person.
        assertThat(audits("core.document.download_url_issued", documentId)).containsExactly(user.toString());

        JsonNode xlsx = ready(t, user, "xlsx");
        ResponseEntity<byte[]> book = file(t, user, PORTFOLIO, xlsx.get("id").asString());
        assertThat(book.getStatusCode().value()).isEqualTo(200);
        assertThat(book.getHeaders().getContentType())
                .hasToString("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        assertThat(XlsxReader.read(book.getBody()).sheets).isNotEmpty();
    }

    @Test
    void anotherPersonAnotherBusinessAndALostPermissionGetTheAnswerOfARunThatDoesNotExist() throws Exception {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        JsonNode done = ready(t, user, "pdf");
        String id = done.get("id").asString();
        String documentId = done.get("document_id").asString();

        assertThat(file(t, UUID.randomUUID(), PORTFOLIO, id).getStatusCode().value())
                .as("another person")
                .isEqualTo(404);
        TestDatabase.Fixture other = tenant(false);
        assertThat(file(other, user, PORTFOLIO, id).getStatusCode().value())
                .as("another business, even with the same user id")
                .isEqualTo(404);
        assertThat(file(t, user, PORTFOLIO, UUID.randomUUID().toString())
                        .getStatusCode()
                        .value())
                .as("a run that does not exist")
                .isEqualTo(404);
        // The maker's rights are read again, as for the signed address: the refusal is hidden and audited.
        assertThat(file(t, user, "retail.sale.read", id).getStatusCode().value())
                .as("the maker without the export's permission now")
                .isEqualTo(404);
        assertThat(audits("core.document.access_denied", documentId)).hasSize(1);
        assertThat(audits("core.document.download_url_issued", documentId)).isEmpty();
    }

    @Test
    void aRunNotMadeYetIsRefusedAndAnExpiredOneIsGone() throws Exception {
        TestDatabase.Fixture t = tenant(false);
        UUID user = UUID.randomUUID();
        String queued = export(t, user, "pdf").getBody().get("id").asString();
        ResponseEntity<byte[]> early = file(t, user, PORTFOLIO, queued);
        assertThat(early.getStatusCode().value()).isEqualTo(409);
        assertThat(new String(early.getBody(), java.nio.charset.StandardCharsets.UTF_8))
                .contains("export_not_ready");

        drain();
        // A fixed past moment: the test clock is not the database's.
        TestDatabase.owner()
                .sql("UPDATE report_runs SET expires_at = '2000-01-01T00:00:00Z' WHERE id = ?::uuid")
                .param(queued)
                .update();
        ResponseEntity<byte[]> late = file(t, user, PORTFOLIO, queued);
        assertThat(late.getStatusCode().value()).isEqualTo(410);
        assertThat(new String(late.getBody(), java.nio.charset.StandardCharsets.UTF_8))
                .contains("report_expired");
    }
}
