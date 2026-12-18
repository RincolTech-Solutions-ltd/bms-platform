package com.rincoltech.bms.retail.reports.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * The "Recorded by" and "Sold by" of an imported row come from {@code retail_import_refs} by its {@code target_type}
 * (issue #1246, ADR-191). The integration tests insert those rows by hand, so they would pass even if the importer wrote
 * other names; this test reads both sources and fails when the data export reads a type the importer never writes (review
 * of #1250).
 */
class RetailDataExportImportTypesTest {

    private static final Path EXPORT = source("com/rincoltech/bms/retail/reports/internal/RetailDataExport.java");
    private static final Path IMPORTER = source("com/rincoltech/bms/retail/imports/internal/RetailImporter.java");

    /** The source file from the backend module or the repository root, whichever the test runs in. */
    static Path source(String file) {
        for (String root : new String[] {"src/main/java", "backend/src/main/java"}) {
            Path p = Path.of(root, file);
            if (Files.isRegularFile(p)) {
                return p;
            }
        }
        throw new IllegalStateException("source not found from " + Path.of("").toAbsolutePath() + ": " + file);
    }

    private static final Pattern TYPE = Pattern.compile("\"(retail\\.[a-z_]+)\"");
    private static final Pattern IMPORTED_BY = Pattern.compile("importedBy\\(([^)]*)\\)", Pattern.DOTALL);
    private static final Pattern SQL_TYPE = Pattern.compile("target_type\\s*=\\s*'(retail\\.[a-z_]+)'");
    private static final Pattern WRITE =
            Pattern.compile("\\b(?:remember|created|matched)\\(([^;]*?)\\);", Pattern.DOTALL);
    private static final Pattern ASSIGNED = Pattern.compile("targetType\\s*=\\s*\"(retail\\.[a-z_]+)\"");

    static Set<String> types(Pattern outer, String text) {
        Set<String> found = new TreeSet<>();
        Matcher m = outer.matcher(text);
        while (m.find()) {
            Matcher t = TYPE.matcher(m.group(1));
            while (t.find()) {
                found.add(t.group(1));
            }
        }
        return found;
    }

    @Test
    void everyImportTypeTheExportReadsIsOneTheImporterWrites() throws IOException {
        String export = Files.readString(EXPORT);
        Set<String> read = types(IMPORTED_BY, export);
        Matcher sql = SQL_TYPE.matcher(export);
        while (sql.find()) {
            read.add(sql.group(1));
        }

        String importer = Files.readString(IMPORTER);
        Set<String> written = types(WRITE, importer);
        Matcher assigned = ASSIGNED.matcher(importer);
        while (assigned.find()) {
            written.add(assigned.group(1));
        }

        assertThat(read)
                .as("the export's import types, found in its source")
                .contains(
                        "retail.sale",
                        "retail.savings",
                        "retail.banking",
                        "retail.withdrawal",
                        "retail.expense",
                        "retail.advance",
                        "retail.advance_repayment",
                        "retail.stock_movement",
                        "retail.purchase",
                        "retail.usage");
        assertThat(written).as("the import types the importer writes").containsAll(read);
    }
}
