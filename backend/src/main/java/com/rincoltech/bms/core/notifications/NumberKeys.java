package com.rincoltech.bms.core.notifications;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Component;

/**
 * The key of a phone number wherever the platform keeps one in place of the number (issue #1333, ADR-205): HMAC-SHA-256
 * under a key derived from {@code BMS_NUMBER_KEY_SECRET} with a fixed purpose label, so a row, a backup or an export that
 * holds the key cannot be turned back into the number by trying every number (a Uganda mobile number has about 10^8
 * candidates; the unkeyed SHA-256 used before fell in minutes). The same number gives the same key on every instance.
 *
 * <p>Fails closed: outside the dev and test profiles a missing secret, or one shorter than {@link #MIN_SECRET} characters,
 * stops the start. In dev and test a blank secret gives a random key per run.
 *
 * <p>The SMS recipient hash (ADR-036) was already keyed, from the data key, and stays as it is.
 */
@Component
public final class NumberKeys {

    /**
     * The shortest secret accepted, 32 characters (issue #1344, review of #1343); generate one with {@code openssl rand -hex
     * 32}, which gives 64.
     */
    public static final int MIN_SECRET = 32;

    private static final Logger log = LoggerFactory.getLogger(NumberKeys.class);
    private static final String PURPOSE = "bms.number-key.v1";

    private final byte[] key;

    @Autowired
    NumberKeys(@Value("${bms.auth.number-key-secret:}") String secret, Environment environment) {
        this(secret, environment.acceptsProfiles(Profiles.of("dev", "test")));
    }

    /** {@code devOrTest}: whether a blank secret may fall back to a random key for this run. */
    public NumberKeys(String secret, boolean devOrTest) {
        if (secret == null || secret.isBlank()) {
            if (!devOrTest) {
                throw new IllegalStateException("BMS_NUMBER_KEY_SECRET must be set outside the dev and test profiles");
            }
            log.warn("no number key secret configured; using an ephemeral key (dev and test only)");
            byte[] random = new byte[32];
            new SecureRandom().nextBytes(random);
            this.key = random;
            return;
        }
        if (secret.strip().length() < MIN_SECRET) {
            throw new IllegalStateException("BMS_NUMBER_KEY_SECRET must be at least " + MIN_SECRET + " characters");
        }
        this.key = hmac(secret.strip().getBytes(StandardCharsets.UTF_8), PURPOSE.getBytes(StandardCharsets.UTF_8));
    }

    /** The key of an E.164 number: 16 lower case hex digits (64 bits), the width the stored keys have. */
    public String of(String e164) {
        return HexFormat.of().formatHex(hmac(key, e164.getBytes(StandardCharsets.UTF_8)), 0, 8);
    }

    /** The full 64 hex digit key of an E.164 number, for a key that is only held in memory (the relay's count). */
    public String full(String e164) {
        return HexFormat.of().formatHex(hmac(key, e164.getBytes(StandardCharsets.UTF_8)));
    }

    /**
     * The unkeyed key used before issue #1333, the first 16 hex digits of the number's SHA-256: only to find the rows
     * written before the change and re-key them; never written.
     */
    public static String legacy(String e164) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(e164.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash, 0, 8);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] hmac(byte[] key, byte[] data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data);
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException(e);
        }
    }
}
