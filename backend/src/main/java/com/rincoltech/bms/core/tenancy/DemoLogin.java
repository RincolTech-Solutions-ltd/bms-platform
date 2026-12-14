package com.rincoltech.bms.core.tenancy;

import java.util.Optional;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The one shared sign-in of the demo business (issue #1106, ADR-163 decision 2): its email, fixed and fabricated, and its
 * password, read from the host environment ({@code BMS_DEMO_LOGIN_PASSWORD}) and never from the repository. The demo
 * business's sign-in page shows both, so a visitor signs in at once; the seed sets the password from the same value.
 */
@Component
public class DemoLogin {

    /** The demo login's email: fabricated, on a domain reserved for examples (RFC 2606). */
    public static final String DEFAULT_EMAIL = "demo@example.com";

    /** The shortest password the seed accepts: longer than the staff minimum of 10, since anyone may read this one. */
    public static final int MIN_PASSWORD = 12;

    private final String email;
    private final String password;

    public DemoLogin(
            @Value("${bms.demo.login-email:" + DEFAULT_EMAIL + "}") String email,
            @Value("${bms.demo.login-password:}") String password) {
        this.email = email == null || email.isBlank() ? DEFAULT_EMAIL : email.strip();
        this.password = password == null ? "" : password;
    }

    public String email() {
        return email;
    }

    /** The password, or empty when the host has not set one (then the hint is not shown and the seed refuses). */
    public Optional<String> password() {
        return password.length() >= MIN_PASSWORD ? Optional.of(password) : Optional.empty();
    }

    @Override
    public String toString() {
        return "DemoLogin[email=" + email + ", passwordSet=" + password().isPresent() + "]";
    }
}
