package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import java.math.BigDecimal;
import java.net.URI;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The calls the screen Export tests share (slices 3c and 3d of #1243): ask for an Export as a person with some permissions over
 * some shops, wait for the file, download it as the person and read its sheets back by heading. It extends the lending
 * book so a test of the lending Exports has the golden dataset (slice 3e).
 */
abstract class ScreenExportsItSupport extends LendingBookSupport {

    /** The branches every permission of the next request covers ({@code *} for all) and any permission's own scope. */
    String branches = "*";

    String scopes = null;

    @BeforeEach
    void everyBranch() {
        branches = "*";
        scopes = null;
    }

    @Override
    HttpHeaders headers(TestDatabase.Fixture t, UUID user, String permissions) {
        HttpHeaders h = super.headers(t, user, permissions);
        h.set("X-Dev-Branch-Ids", branches);
        if (scopes != null) {
            h.set("X-Dev-Scopes", scopes);
        }
        return h;
    }

    static String perms(String... p) {
        return String.join(",", p);
    }

    static Map<String, Object> params(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            out.put(String.valueOf(pairs[i]), pairs[i + 1]);
        }
        return out;
    }

    ResponseEntity<JsonNode> ask(
            TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", key);
        body.put("format", "xlsx");
        body.put("params", p);
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(body, headers(t, user, permissions)),
                JsonNode.class);
    }

    JsonNode made(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(t, user, permissions, key, p);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        JsonNode done = call(
                        HttpMethod.GET,
                        "/api/v1/exports/" + posted.getBody().get("id").asString(),
                        t,
                        user,
                        permissions)
                .getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
        return done;
    }

    ResponseEntity<JsonNode> downloadUrl(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        return http.exchange(
                "/api/v1/documents/" + export.get("document_id").asString() + "/download-url",
                HttpMethod.POST,
                new HttpEntity<>(headers(t, user, permissions)),
                JsonNode.class);
    }

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        ResponseEntity<JsonNode> url = downloadUrl(t, user, permissions, export);
        assertThat(url.getStatusCode().value()).as("%s", url.getBody()).isEqualTo(200);
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        ResponseEntity<byte[]> file = http.exchange(
                URI.create(http.getRootUri() + url.getBody().get("url").asString()),
                HttpMethod.GET,
                new HttpEntity<>(h),
                byte[].class);
        assertThat(file.getStatusCode().value()).isEqualTo(200);
        return XlsxReader.read(file.getBody());
    }

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        return workbook(t, user, permissions, made(t, user, permissions, key, p));
    }

    /** Every sheet's name and cells as one text; with {@code parameters} the Parameters sheet, where the notes are. */
    static String text(XlsxReader book, boolean parameters) {
        return book.sheets.stream()
                .filter(s -> parameters || !s.name().equals(XlsxWriter.ABOUT))
                .flatMap(s -> Stream.concat(
                        Stream.of(s.name()),
                        s.rows().stream().flatMap(r -> r.values().stream()).map(c -> String.valueOf(c.value()))))
                .collect(Collectors.joining(" | "));
    }

    String data(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws Exception {
        return text(workbook(t, user, permissions, key, p), false);
    }

    /** The rows of a sheet by column letter. */
    static List<Map<String, String>> rows(XlsxReader.Sheet sheet) {
        List<Map<String, String>> out = new ArrayList<>();
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new HashMap<>();
            row.forEach((ref, c) -> byColumn.put(ScreenExportsSlice2IT.column(ref), c.value()));
            out.add(byColumn);
        }
        return out;
    }

    /** The column letter of a heading. */
    static String columnOf(XlsxReader.Sheet sheet, String heading) {
        return ScreenExportsSlice2IT.headings(sheet, heading).entrySet().stream()
                .filter(e -> heading.equals(e.getValue()))
                .findFirst()
                .orElseThrow()
                .getKey();
    }

    /** The figure under {@code heading} on the first row that holds {@code key} in any cell. */
    static BigDecimal figure(XlsxReader.Sheet sheet, String key, String heading) {
        String col = columnOf(sheet, heading);
        return rows(sheet).stream()
                .filter(r -> r.containsValue(key) && r.get(col) != null)
                .findFirst()
                .map(r -> new BigDecimal(r.get(col)))
                .orElseThrow(() -> new AssertionError("no row " + key + " under " + heading + " in " + sheet.name()));
    }

    /** A file made over every shop is refused at download (hidden, 404) once the person's shops are narrowed. */
    void refusedOnceNarrowed(TestDatabase.Fixture t, String permissions, String key, Map<String, Object> p)
            throws Exception {
        UUID user = UUID.randomUUID();
        JsonNode every = made(t, user, permissions, key, p);
        branches = t.headOffice().toString();
        assertThat(downloadUrl(t, user, permissions, every).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        branches = "*";
    }
}
