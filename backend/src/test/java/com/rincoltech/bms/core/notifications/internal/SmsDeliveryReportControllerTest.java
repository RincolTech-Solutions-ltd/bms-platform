package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.ObjectMapper;

/**
 * The follow-ups of issue #808 on the delivery report path, without a database: past the rate limit only the first few
 * throttled requests of a window are counted, so a flood costs no database writes; and a body of unknown length (chunked)
 * is refused before it is read. The token and the message id are fabricated.
 */
class SmsDeliveryReportControllerTest {

    static final String TOKEN = "test-only-fabricated-sms-callback-token-0123456789";

    final SmsDeliveryReports reports = mock(SmsDeliveryReports.class);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-11-05T10:00:10Z"), ZoneOffset.UTC));

    /** Ten reports a minute per address: the counted throttles are a tenth of that, one. */
    final SmsDeliveryReportController controller =
            new SmsDeliveryReportController(reports, new ObjectMapper(), clock, TOKEN, 10, 1000);

    static MockHttpServletRequest report() {
        MockHttpServletRequest r =
                new MockHttpServletRequest("POST", "/api/v1/channels/sms/africastalking/delivery-reports/x");
        String body = "id=ATXid_test0001&status=Success";
        r.setContentType("application/x-www-form-urlencoded");
        r.setContent(body.getBytes(StandardCharsets.UTF_8));
        r.addParameter("id", "ATXid_test0001");
        r.addParameter("status", "Success");
        return r;
    }

    static int status(org.springframework.http.ResponseEntity<Void> answer) {
        return answer.getStatusCode().value();
    }

    @Test
    void pastTheLimitOnlyTheFirstThrottlesOfTheWindowAreCounted() {
        when(reports.apply(anyString(), any())).thenReturn("moved");
        for (int i = 0; i < 10; i++) {
            assertThat(status(controller.africasTalking(TOKEN, report()))).isEqualTo(200);
        }
        for (int i = 0; i < 25; i++) {
            assertThat(status(controller.africasTalking(TOKEN, report()))).isEqualTo(429);
        }
        verify(reports, times(10)).apply(anyString(), any());
        verify(reports, times(1)).count("throttled");
    }

    @Test
    void aBodyOfUnknownLengthIsRefusedBeforeItIsRead() {
        MockHttpServletRequest chunked = report();
        chunked.setContent(null);
        assertThat(chunked.getContentLengthLong()).isEqualTo(-1);

        assertThatThrownBy(() -> controller.africasTalking(TOKEN, chunked))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.LENGTH_REQUIRED));
        verify(reports).count("no_length");
        verify(reports, never()).apply(anyString(), any());
    }

    // ---- EgoSMS: the same path rules, a JSON body (issue #1357) -------------------------------------

    static MockHttpServletRequest egoSms(String body) {
        MockHttpServletRequest r = new MockHttpServletRequest("POST", "/api/v1/channels/sms/egosms/delivery-reports/x");
        r.setContentType("application/json");
        r.setContent(body.getBytes(StandardCharsets.UTF_8));
        return r;
    }

    static final String EGOSMS_REPORT = """
        {"MsgFollowUpUniqueCode":"0800fab000000000000000000000000001","number":"256700000101",
         "Status":"Success","deliveryDate":"2026-11-05T08:58:23.679Z"}
        """;

    @Test
    void anEgoSmsReportIsAppliedToThatProvidersRowsWithoutTheNumber() {
        when(reports.apply(anyString(), any())).thenReturn("moved");
        assertThat(status(controller.egoSms(TOKEN, egoSms(EGOSMS_REPORT)))).isEqualTo(200);
        verify(reports)
                .apply(
                        "egosms",
                        new SmsProvider.DeliveryReport("0800fab000000000000000000000000001", "delivered", null));
        verify(reports).count("moved");
    }

    @Test
    void anEgoSmsReportNeedsTheTokenAndStaysOffWithoutOne() {
        assertThatThrownBy(() -> controller.egoSms("wrong", egoSms(EGOSMS_REPORT)))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND));
        verify(reports).count("bad_token");
        SmsDeliveryReportController off =
                new SmsDeliveryReportController(reports, new ObjectMapper(), clock, "", 10, 1000);
        assertThatThrownBy(() -> off.egoSms("", egoSms(EGOSMS_REPORT)))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND));
        verify(reports, never()).apply(anyString(), any());
    }

    /** The JSON body is read here and never past the cap, so an unknown length is read, and a long body refused, safely. */
    @Test
    void anEgoSmsBodyIsCappedWhetherOrNotItSaysItsLength() {
        assertThatThrownBy(() -> controller.egoSms(TOKEN, egoSms("x".repeat(20_000))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.CONTENT_TOO_LARGE));
        MockHttpServletRequest longChunked = new Chunked("x".repeat(20_000));
        assertThatThrownBy(() -> controller.egoSms(TOKEN, longChunked))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.CONTENT_TOO_LARGE));
        verify(reports, times(2)).count("oversized");
        verify(reports, never()).apply(anyString(), any());

        when(reports.apply(anyString(), any())).thenReturn("moved");
        assertThat(status(controller.egoSms(TOKEN, new Chunked(EGOSMS_REPORT)))).isEqualTo(200);
    }

    /** A request with a body and no Content-Length. */
    static final class Chunked extends MockHttpServletRequest {

        Chunked(String body) {
            super("POST", "/api/v1/channels/sms/egosms/delivery-reports/x");
            setContent(body.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public long getContentLengthLong() {
            return -1;
        }
    }
}
