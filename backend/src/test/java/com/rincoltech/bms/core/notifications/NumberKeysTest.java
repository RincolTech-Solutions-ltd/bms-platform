package com.rincoltech.bms.core.notifications;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** The keyed number hash (issue #1333, ADR-205): fails closed without a secret on a server; fabricated numbers only. */
class NumberKeysTest {

    static final String SECRET = "test-number-key-secret-0123456789abcdef";
    static final String NUMBER = "+256700000081";

    @Test
    void aServerWithoutTheSecretOrWithAShortOneDoesNotStart() {
        assertThatThrownBy(() -> new NumberKeys("", false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("BMS_NUMBER_KEY_SECRET must be set outside the dev and test profiles");
        assertThatThrownBy(() -> new NumberKeys(null, false)).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new NumberKeys("short-secret", false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("at least 32 characters");
        assertThatThrownBy(() -> new NumberKeys("short-secret", true)).isInstanceOf(IllegalStateException.class);
        // Issue #1344: 32 characters at least; the runbook's openssl rand -hex 32 gives 64.
        assertThatThrownBy(() -> new NumberKeys("a".repeat(31), false)).isInstanceOf(IllegalStateException.class);
        assertThat(new NumberKeys("a".repeat(32), false).of(NUMBER)).matches("[0-9a-f]{16}");
    }

    @Test
    void theKeyIsKeyedStableAndNotTheUnkeyedHash() {
        NumberKeys keys = new NumberKeys(SECRET, false);
        assertThat(keys.of(NUMBER)).matches("[0-9a-f]{16}").isEqualTo(new NumberKeys(SECRET, false).of(NUMBER));
        assertThat(keys.full(NUMBER)).matches("[0-9a-f]{64}").startsWith(keys.of(NUMBER));
        assertThat(keys.of(NUMBER)).isNotEqualTo(NumberKeys.legacy(NUMBER));
        assertThat(new NumberKeys(SECRET + "x", false).of(NUMBER)).isNotEqualTo(keys.of(NUMBER));
        assertThat(keys.of("+256700000082")).isNotEqualTo(keys.of(NUMBER));
        // The unkeyed hash of before, kept only to find old rows: the first 16 hex digits of the SHA-256.
        assertThat(NumberKeys.legacy(NUMBER)).matches("[0-9a-f]{16}");
    }

    @Test
    void devAndTestWithoutASecretGetARandomKeyPerRun() {
        assertThat(new NumberKeys("", true).of(NUMBER)).isNotEqualTo(new NumberKeys("", true).of(NUMBER));
    }
}
