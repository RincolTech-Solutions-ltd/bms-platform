package com.rincoltech.bms.kernel;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.HexFormat;

/** How a client is counted by its address on a limit (chapter 7 section 7.10, ADR-024, ADR-059). */
public final class ClientAddresses {

    private ClientAddresses() {}

    /**
     * The /64 network of an IPv6 address, which one line or server holds whole, and the address itself for IPv4. A literal is
     * parsed without any name lookup; anything else keys as itself.
     */
    public static String key(String address) {
        if (address == null || address.isBlank()) {
            return "unknown";
        }
        try {
            InetAddress parsed = InetAddress.ofLiteral(address.trim());
            if (parsed instanceof Inet6Address) {
                return "v6:" + HexFormat.of().formatHex(parsed.getAddress(), 0, 8) + "::/64";
            }
            return "v4:" + parsed.getHostAddress();
        } catch (IllegalArgumentException e) {
            return "raw:" + address;
        }
    }
}
