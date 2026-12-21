package com.rincoltech.bms.retail.evening.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

/** Issue #1344 (review of #1343): the re-key pass of the evening reply rows stops once a settled pass finds nothing. */
class RekeyPassTest {

    static final Instant START = Instant.parse("2026-12-21T10:00:00Z");

    @Test
    void stopsAfterAFullPassThatFindsNothingOnceTheDeployHasSettled() {
        EveningJobs.RekeyPass pass = new EveningJobs.RekeyPass(START);
        pass.after(new EveningJobs.RekeyResult(3, 0), START.plus(EveningJobs.RekeyPass.SETTLED));
        assertThat(pass.due()).as("rows were re-keyed: run again").isTrue();
        pass.after(new EveningJobs.RekeyResult(0, 1), START.plus(EveningJobs.RekeyPass.SETTLED));
        assertThat(pass.due()).as("a business failed: run again").isTrue();
        pass.after(
                new EveningJobs.RekeyResult(0, 0),
                START.plus(EveningJobs.RekeyPass.SETTLED).minusSeconds(1));
        assertThat(pass.due())
                .as("an instance of the previous build may still write unkeyed rows")
                .isTrue();
        pass.after(new EveningJobs.RekeyResult(0, 0), START.plus(EveningJobs.RekeyPass.SETTLED));
        assertThat(pass.due()).isFalse();
    }
}
