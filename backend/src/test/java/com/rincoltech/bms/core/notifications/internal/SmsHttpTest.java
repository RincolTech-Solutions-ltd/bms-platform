package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.notifications.internal.SmsProvider.Ambiguous;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Transient;
import java.time.Duration;
import org.junit.jupiter.api.Test;

/**
 * The HTTP call every SMS adapter shares (ADR-207 decision 2): its time cap and the errors that are certainly before the
 * request was written. JUSTIFICATION-A3: both cases moved unchanged from AfricasTalkingSmsProviderTest with the code.
 */
class SmsHttpTest {

    @Test
    void theRealCapIsUnderAQuarterOfTheLeaseSoASlowProviderCannotHandTheRowToAnotherSender() {
        assertThat(SmsHttp.TOTAL_TIMEOUT).isEqualTo(Duration.ofSeconds(15));
        assertThat(SmsHttp.TOTAL_TIMEOUT).isLessThan(OutboxDispatcher.LEASE.dividedBy(4));
        assertThat(SmsHttp.CONNECT_TIMEOUT).isLessThan(SmsHttp.TOTAL_TIMEOUT);
    }

    /** An SSL error while reading the answer may follow a message the provider took; only a failed handshake is clean. */
    @Test
    void onlyAFailedHandshakeIsCleanAmongTheSslErrors() {
        assertThatThrownBy(() -> SmsHttp.classify(new javax.net.ssl.SSLHandshakeException("x")))
                .isInstanceOf(Transient.class);
        assertThatThrownBy(() -> SmsHttp.classify(new javax.net.ssl.SSLException("Connection reset")))
                .isInstanceOf(Ambiguous.class);
        assertThatThrownBy(() -> SmsHttp.classify(new java.net.http.HttpTimeoutException("read")))
                .isInstanceOf(Ambiguous.class);
        assertThatThrownBy(() -> SmsHttp.classify(new java.net.ConnectException("refused")))
                .isInstanceOf(Transient.class);
    }
}
