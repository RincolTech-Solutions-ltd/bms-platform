package com.rincoltech.bms.core.feedback.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** FR-TEN-13 (issue #1097, ADR-161): the line a feedback item keeps about the web app it was sent from. */
class FeedbackClientBuildTest {

    @Test
    void frTen13_theVersionTheBuildNumberAndTheShaMakeOneLine() {
        assertThat(FeedbackService.clientBuild("0.1.0", "412", "sha-abc1234"))
                .isEqualTo("Version 0.1.0 (build 412), sha-abc1234");
        assertThat(FeedbackService.clientBuild(" 0.1.0 ", " 7 ", null)).isEqualTo("Version 0.1.0 (build 7)");
    }

    @Test
    void frTen13_noBuildNumberIsADevBuild() {
        assertThat(FeedbackService.clientBuild("0.1.0", null, "")).isEqualTo("Version 0.1.0 (dev build)");
        assertThat(FeedbackService.clientBuild("0.1.0", "0", null)).isEqualTo("Version 0.1.0 (dev build)");
        assertThat(FeedbackService.clientBuild("0.1.0", "12a", null)).isEqualTo("Version 0.1.0 (dev build)");
    }

    @Test
    void frTen13_onlyEachFieldsOwnShapeIsKept() {
        assertThat(FeedbackService.clientBuild(null, "412", "sha-abc1234")).isNull();
        assertThat(FeedbackService.clientBuild("0.1.0-SNAPSHOT", "412", null)).isNull();
        assertThat(FeedbackService.clientBuild("0.1.0", "412", "sha-ABC1234; drop table"))
                .isEqualTo("Version 0.1.0 (build 412)");
    }
}
