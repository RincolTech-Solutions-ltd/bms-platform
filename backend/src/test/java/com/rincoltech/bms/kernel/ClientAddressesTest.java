package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class ClientAddressesTest {

    @Test
    void addressKeysGroupAnIpv6NetworkAndKeepIpv4Addresses() {
        assertThat(ClientAddresses.key("2001:db8:1:2::1"))
                .isEqualTo(ClientAddresses.key("2001:db8:1:2:ffff:ffff:ffff:ffff"))
                .isNotEqualTo(ClientAddresses.key("2001:db8:1:3::1"));
        assertThat(ClientAddresses.key("198.51.100.1")).isNotEqualTo(ClientAddresses.key("198.51.100.2"));
        assertThat(ClientAddresses.key(null)).isEqualTo("unknown");
        assertThat(ClientAddresses.key("not-an-address.example")).startsWith("raw:");
    }
}
