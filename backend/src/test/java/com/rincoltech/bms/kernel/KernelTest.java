package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class KernelTest {

    @AfterEach
    void clear() {
        TenantContext.clear();
    }

    /** FR-MEM-02: common local forms normalise to E.164 (fabricated numbers). */
    @ParameterizedTest
    @CsvSource({
        "0700000001, +256700000001",
        "700000002, +256700000002",
        "256700000003, +256700000003",
        "+256 700 000 004, +256700000004",
        "0700-000-005, +256700000005"
    })
    void phoneNumbersNormaliseToE164(String raw, String expected) {
        assertThat(PhoneNumbers.normaliseUganda(raw)).contains(expected);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "12345", "0800000001", "+254700000001", "07000000011", "abc"})
    void invalidPhoneNumbersAreRejected(String raw) {
        assertThat(PhoneNumbers.normaliseUganda(raw)).isEmpty();
    }

    /** ADR-036: the forms a message may go to, all read as a Uganda mobile number (fabricated numbers). */
    @ParameterizedTest
    @CsvSource({
        "+256700000001, +256700000001",
        "+256 700 000 002, +256700000002",
        "256700000003, +256700000003",
        "0700000004, +256700000004",
        "0700-000-005, +256700000005",
        "(+256) 700.000.006, +256700000006"
    })
    void smsNumbersNormaliseOnlyFromTheFormsWeCanReadWithoutGuessing(String raw, String expected) {
        assertThat(PhoneNumbers.forSms(raw)).contains(expected);
    }

    /**
     * A bare 10 digit foreign number must never be sent: without its country code it would be read as
     * a stranger's number in another country, so it is refused rather than guessed.
     */
    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                "   ",
                "700000007",
                "2125550123",
                "4155550123",
                "6505550123",
                "0612345678",
                "0800000008",
                "07000000091",
                "070000009",
                "25670000000",
                "2567000000011",
                "+14155550123",
                "+254700000010",
                "+2547000000",
                "00256700000011",
                "+25670000001x",
                "abc",
                "+256 7000 00012 3"
            })
    void ambiguousOrForeignNumbersAreRefusedForSms(String raw) {
        assertThat(PhoneNumbers.forSms(raw)).as("%s", raw).isEmpty();
        assertThat(PhoneNumbers.forSms(null)).isEmpty();
    }

    /** FR-MEM-03: upper case, no spaces, C[MF] plus 12. */
    @Test
    void ninIsNormalisedAndValidated() {
        assertThat(NationalIds.normaliseNin(" cmtest0000001a ")).contains("CMTEST0000001A");
        assertThat(NationalIds.normaliseNin("CFTEST 0000002B")).contains("CFTEST0000002B");
        assertThat(NationalIds.normaliseNin("CXTEST0000001A")).isEmpty();
        assertThat(NationalIds.normaliseNin("CMTEST01")).isEmpty();
    }

    @Test
    void maskingKeepsTheLastFour() {
        assertThat(Masking.lastFour("+256700000042")).isEqualTo("*********0042");
        assertThat(Masking.lastFour("abc")).isEqualTo("***");
        assertThat(Masking.lastFour(null)).isNull();
    }

    @Test
    void aSearchKeepsNamesAndMasksWhatCouldBeAPhoneOrAnId() {
        assertThat(Masking.search("Test Borrower")).isEqualTo("Test Borrower");
        assertThat(Masking.search(" Test  +256700000042 ")).isEqualTo("Test *********0042");
        assertThat(Masking.search("CMTEST00000012")).isEqualTo("**********0012");
        assertThat(Masking.search("0772 123456")).isEqualTo("**** **3456");
        // A short reference is starred whole, a longer one keeps only its last four (review of #1323).
        assertThat(Masking.search("LN12")).isEqualTo("****");
        assertThat(Masking.search("Test PO7")).isEqualTo("Test ***");
        assertThat(Masking.search("GR-123")).isEqualTo("**-123");
        assertThat(Masking.search("DN20261008")).isEqualTo("******1008");
        // A phone typed in groups leaves no group whole but the last four.
        assertThat(Masking.search("0772 123 456")).isEqualTo("**** *** ***");
        assertThat(Masking.search("Test 0772 1234567")).isEqualTo("Test **** ***4567");
        assertThat(Masking.search(null)).isNull();
    }

    @Test
    void moneyIsExactAndRefusesMixedCurrencies() {
        assertThat(Money.of(150_000, "UGX").plus(Money.of(50_000, "UGX"))).isEqualTo(Money.of(200_000, "UGX"));
        assertThatThrownBy(() -> Money.of(1, "UGX").plus(Money.of(1, "KES")))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> Money.of(Long.MAX_VALUE, "UGX").plus(Money.of(1, "UGX")))
                .isInstanceOf(ArithmeticException.class);
    }

    @Test
    void aBoundTenantCannotBeSwitchedWithinARequest() {
        UUID a = UUID.randomUUID();
        TenantContext.bind(a);
        TenantContext.bind(a);
        assertThatThrownBy(() -> TenantContext.bind(UUID.randomUUID())).isInstanceOf(IllegalStateException.class);
        assertThat(TenantContext.require()).isEqualTo(a);
    }

    @Test
    void requireFailsClosedWithNoTenant() {
        assertThatThrownBy(TenantContext::require).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void cursorsRoundTrip() {
        assertThat(Cursor.decode(Cursor.encode("M000042"))).contains("M000042");
        assertThat(Cursor.decode(null)).isEmpty();
    }

    /** Review F8: the shared cursor parser refuses anything but a sort key, a bar and a UUID. */
    @ParameterizedTest
    @ValueSource(strings = {"foo", "foo|bar", "|", "2026-01-01T00:00:00Z|not-a-uuid"})
    void aMalformedCursorIsRefusedWith400(String raw) {
        assertThatThrownBy(() -> Cursor.decodeKey(Cursor.encode(raw)))
                .isInstanceOf(ApiException.class)
                .hasFieldOrPropertyWithValue("code", "malformed_request");
    }

    @Test
    void aCursorKeyRoundTripsAndChecksItsTimestamp() {
        UUID id = UUID.randomUUID();
        Cursor.Key key =
                Cursor.decodeKey(Cursor.encode("2026-01-01T00:00:00Z|" + id)).orElseThrow();
        assertThat(key.id()).isEqualTo(id);
        assertThat(key.at()).isEqualTo(java.time.Instant.parse("2026-01-01T00:00:00Z"));
        assertThatThrownBy(() -> Cursor.decodeKey(Cursor.encode("NB-1|" + id))
                        .orElseThrow()
                        .at())
                .isInstanceOf(ApiException.class);
        assertThat(Cursor.decodeKey(null)).isEmpty();
    }
}
