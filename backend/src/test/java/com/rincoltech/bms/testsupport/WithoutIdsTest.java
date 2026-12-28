package com.rincoltech.bms.testsupport;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Issue #1644: an id or a time that holds the number looked for never fails a test, and the number itself still does. */
class WithoutIdsTest {

    @Test
    void anIdOrATimeThatHoldsTheNumberIsTakenOut() {
        for (String generated : new String[] {
            "a1234500-0000-4000-8000-000000000000",
            "00000000-0000-4000-8000-0000012345ab",
            "0a12345b00000000000000000000000c",
            "0A12345B00000000000000000000000C",
            "2026-10-15T20:59:59.123451Z",
            "2026-10-15 20:59:59.123451+00",
        }) {
            assertThat(WithoutIds.in("{\"batch\": \"" + generated + "\"}"))
                    .as(generated)
                    .isEqualTo("{\"batch\": \"<generated>\"}");
        }
    }

    @Test
    void whatAPersonTypedStays() {
        for (String typed : new String[] {
            "{\"value\": \"12345\"}", "+256700012345", "UGX 12,345", "Sold for 12345 on 2026-10-15", "INV-12345"
        }) {
            assertThat(WithoutIds.in(typed)).isEqualTo(typed);
        }
    }
}
