package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * Issue #1699: every date reads "5 Sep 2026", in the app, on paper and in a message. Java's British words say "Sept", and a formatter
 * that names no language takes the server's, so a pattern with a short month names {@code Locale.ENGLISH} (or US, which writes the same).
 */
class ShortMonthGuardTest {

    private static final Pattern SHORT_MONTH =
            Pattern.compile("ofPattern\\(([^;]*?(?<!M)MMM(?!M)[^;]*?)\\)\\s*(?:\\.|,|;|\\))", Pattern.DOTALL);

    @Test
    void everyShortMonthIsWrittenInOneLanguage() throws IOException {
        List<String> found = new ArrayList<>();
        try (Stream<Path> files = Files.walk(Path.of("src/main/java"))) {
            for (Path p : files.filter(f -> f.toString().endsWith(".java")).toList()) {
                wrong(Files.readString(p)).forEach(code -> found.add(p.getFileName() + ": " + code));
            }
        }
        assertThat(found).isEmpty();
    }

    @Test
    void seesTheOnesThatWouldSaySept() {
        assertThat(wrong("DateTimeFormatter.ofPattern(\"d MMM yyyy\", Locale.UK);"))
                .hasSize(1);
        assertThat(wrong("DateTimeFormatter.ofPattern(\n        \"d MMM yyyy HH:mm 'UTC'\");"))
                .hasSize(1);
        assertThat(wrong("DateTimeFormatter.ofPattern(\"d MMM\", Locale.ENGLISH).format(day);"))
                .isEmpty();
        assertThat(wrong("DateTimeFormatter.ofPattern(\"d MMMM yyyy\", Locale.UK);"))
                .isEmpty();
    }

    private static List<String> wrong(String code) {
        Matcher m = SHORT_MONTH.matcher(code);
        List<String> found = new ArrayList<>();
        while (m.find()) {
            if (!m.group(1).contains("Locale.ENGLISH") && !m.group(1).contains("Locale.US")) {
                found.add(m.group(1).strip());
            }
        }
        return found;
    }
}
