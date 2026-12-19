package com.rincoltech.bms.core.documents.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * A module's download name is made quote-safe by the documents module itself (issue #1243, ADR-196; review of #1280), not
 * left to the module: quotes, slashes and control characters never reach the Content-Disposition. Names are fabricated.
 */
class DownloadNameTest {

    @Test
    void quotesSlashesAndControlCharactersAreDropped() {
        assertThat(DocumentService.quoteSafe("Mango \"Tree\" Shop/Sales\\2026\r\n.xlsx"))
                .isEqualTo("Mango Tree ShopSales2026.xlsx");
    }

    @Test
    void anOrdinaryNameIsKeptAsItIs() {
        String name = "Mango Tree Shop Sales Shop A 2026 (exported 18 Dec 2026).xlsx";
        assertThat(DocumentService.quoteSafe(name)).isEqualTo(name);
    }

    @Test
    void aNameIsSqueezedAndCut() {
        assertThat(DocumentService.quoteSafe("  Mango   Tree  ")).isEqualTo("Mango Tree");
        assertThat(DocumentService.quoteSafe("x".repeat(300))).hasSize(200);
        assertThat(DocumentService.quoteSafe("\"\"")).isEmpty();
    }
}
