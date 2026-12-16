package com.rincoltech.bms.shardproof;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Throwaway (issue #1167): one failing IT must turn the Backend check red. Reverted right after. */
class ShardProofIT {
    @Test
    void failsOnPurpose() {
        assertThat(1).as("deliberate failure for the shard proof").isEqualTo(2);
    }
}
