package com.rincoltech.bms.retail.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** The arguments of {@code reset-demo} (issue #1106). */
class DemoResetCommandTest {

    @Test
    void theTenantIsRequired() {
        assertThat(DemoResetCommand.parse(new String[] {"reset-demo", "--tenant", "demo"}))
                .isEqualTo("demo");
        assertThatThrownBy(() -> DemoResetCommand.parse(new String[] {"reset-demo"}))
                .hasMessageContaining("--tenant is required");
        assertThatThrownBy(() -> DemoResetCommand.parse(new String[] {"reset-demo", "--tenant", "demo", "--all"}))
                .hasMessageContaining("unknown argument --all");
    }
}
