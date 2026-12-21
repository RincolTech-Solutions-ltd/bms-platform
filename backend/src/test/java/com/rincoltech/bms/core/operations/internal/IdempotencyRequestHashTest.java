package com.rincoltech.bms.core.operations.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.identity.DataKeys;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;

/**
 * The request hash of the Idempotency-Key protocol is keyed (issue #1310): a stored hash of a request holding a phone
 * number is not the plain SHA-256 anyone could recompute by trying every number. The number is fabricated.
 */
class IdempotencyRequestHashTest {

    private static final String REQUEST = "POST /api/v1/exports\n{\"screen\":\"sales\",\"q\":\"+256700000909\"}";

    /** A data key that is a plain HMAC per purpose, with retired keys; only blindIndex and blindIndexes are used. */
    record Keys(byte[] current, List<byte[]> retired) implements DataKeys {
        static Keys of(String current, String... retired) {
            List<byte[]> old = new ArrayList<>();
            for (String r : retired) {
                old.add(r.getBytes(StandardCharsets.UTF_8));
            }
            return new Keys(current.getBytes(StandardCharsets.UTF_8), old);
        }

        static String digest(byte[] key, String purpose, String value) {
            try {
                Mac mac = Mac.getInstance("HmacSHA256");
                mac.init(new SecretKeySpec(key, "HmacSHA256"));
                mac.update(purpose.getBytes(StandardCharsets.UTF_8));
                mac.update((byte) 0);
                return HexFormat.of().formatHex(mac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        @Override
        public String blindIndex(String purpose, String value) {
            return digest(current, purpose, value);
        }

        @Override
        public List<String> blindIndexes(String purpose, String value) {
            List<String> all = new ArrayList<>();
            all.add(blindIndex(purpose, value));
            retired.forEach(k -> all.add(digest(k, purpose, value)));
            return all;
        }

        @Override
        public byte[] seal(byte[] plaintext) {
            throw new UnsupportedOperationException();
        }

        @Override
        public byte[] open(byte[] box) {
            throw new UnsupportedOperationException();
        }

        @Override
        public String currentKeyId() {
            return "test";
        }

        @Override
        public String keyIdOf(byte[] box) {
            return "test";
        }
    }

    @Test
    void theStoredHashIsNotThePlainSha256OfTheRequest() {
        String stored = JdbcIdempotency.requestHash(Keys.of("test-key-a"), REQUEST);
        assertThat(stored).hasSize(64).matches("[0-9a-f]{64}");
        assertThat(stored).isNotEqualTo(JdbcIdempotency.sha256(REQUEST));
        // A different data key gives a different hash: without the key the hash names nothing.
        assertThat(stored).isNotEqualTo(JdbcIdempotency.requestHash(Keys.of("test-key-b"), REQUEST));
    }

    @Test
    void theSameRequestMatchesAndAnotherDoesNot() {
        Keys keys = Keys.of("test-key-a");
        String stored = JdbcIdempotency.requestHash(keys, REQUEST);
        assertThat(JdbcIdempotency.sameRequest(keys, stored, REQUEST)).isTrue();
        assertThat(JdbcIdempotency.sameRequest(keys, stored, REQUEST.replace("909", "910")))
                .isFalse();
    }

    @Test
    void aRowFromBeforeTheChangeOrUnderARetiredKeyStillMatchesItsRetry() {
        // Stored before issue #1310: the plain SHA-256, kept until the row expires.
        assertThat(JdbcIdempotency.sameRequest(Keys.of("test-key-a"), JdbcIdempotency.sha256(REQUEST), REQUEST))
                .isTrue();
        // Stored under a data key since retired.
        String old = JdbcIdempotency.requestHash(Keys.of("test-key-old"), REQUEST);
        assertThat(JdbcIdempotency.sameRequest(Keys.of("test-key-a", "test-key-old"), old, REQUEST))
                .isTrue();
        assertThat(JdbcIdempotency.sameRequest(Keys.of("test-key-a"), old, REQUEST))
                .isFalse();
    }
}
