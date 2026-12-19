package com.rincoltech.bms.retail.catalogue.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.kernel.ApiException;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Other names of an item (ADR-201, issue #1286; FR-RET-134): what is kept, and what the import reads from brackets. */
class OtherNamesTest {

    @Test
    void frRet134KeepsEachOnceInTheItemStyleWithoutTheItemsOwnName() {
        assertThat(CatalogueService.otherNames(
                        List.of("test kifuba", "TEST  KIFUBA", "", "Test Chain Adjuster", "test gögo", "test gogo"),
                        "Test Chain Adjuster"))
                .containsExactly("Test Kifuba", "Test Gögo");
        assertThat(CatalogueService.otherNames(null, "Test Item")).isEmpty();
    }

    @Test
    void frRet134MoreThanFiveIsRefused() {
        assertThatThrownBy(() -> CatalogueService.otherNames(List.of("A1", "B1", "C1", "D1", "E1", "F1"), "Test Item"))
                .isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> CatalogueService.otherNames(List.of("x".repeat(121)), "Test Item"))
                .isInstanceOf(ApiException.class);
    }

    @Test
    void frRet134TheImportReadsSeveralNamesFromOneCell() {
        assertThat(ProductImportService.listOfNames("kifuba / gogo, a; b ,"))
                .containsExactly("kifuba", "gogo", "a", "b");
        assertThat(ProductImportService.listOfNames(null)).isEmpty();
    }
}
