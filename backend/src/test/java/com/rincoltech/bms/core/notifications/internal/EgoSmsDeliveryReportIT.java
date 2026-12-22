package com.rincoltech.bms.core.notifications.internal;

import static com.rincoltech.bms.core.notifications.internal.SmsDeliveryReportIT.hits;
import static com.rincoltech.bms.core.notifications.internal.SmsDeliveryReportIT.state;
import static com.rincoltech.bms.core.notifications.internal.SmsDeliveryReportIT.status;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;

/**
 * EgoSMS delivery reports over HTTP (issue #1357, ADR-207), in an application whose own provider is not EgoSMS, as after a
 * switch: the path says whose adapter reads the report, the row is matched by provider and id together (migration V189
 * lets the log hold the provider), an unknown word is acknowledged and counted, and the number is never logged. Every id
 * and number is fabricated.
 */
@ExtendWith(OutputCaptureExtension.class)
class EgoSmsDeliveryReportIT extends IntegrationTest {

    static final String PATH = "/api/v1/channels/sms/egosms/delivery-reports/";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture tenant;

    @BeforeEach
    void tenant() {
        tenant = TestDatabase.tenant("egodr", true);
    }

    static String newCode() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    static UUID row(TestDatabase.Fixture t, String provider, String messageId) {
        UUID id = SmsDeliveryReportIT.sentRow(t, messageId);
        TestDatabase.owner()
                .sql("UPDATE sms_deliveries SET provider = ?, provider_segments = NULL, cost_raw = 'UGX 35',"
                        + " cost_minor = 35 WHERE id = ?")
                .params(provider, id)
                .update();
        return id;
    }

    int post(String token, String body) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        return http.postForEntity(PATH + token, new HttpEntity<>(body, headers), String.class)
                .getStatusCode()
                .value();
    }

    int report(String code, String status) {
        return post(SmsDeliveryReportIT.TOKEN, EgoSmsProviderTest.reported(code, status));
    }

    @Test
    void aSuccessReportMovesTheRowOnceAndAReplayChangesNothing() {
        String code = newCode();
        UUID row = row(tenant, "egosms", code);
        long moved = hits("moved");
        long repeated = hits("repeated");

        assertThat(report(code, "Success")).isEqualTo(200);
        var delivered = state(row);
        assertThat(delivered.get("status")).isEqualTo("delivered");
        assertThat(delivered.get("failure_reason")).isNull();
        assertThat(report(code, "Success")).isEqualTo(200);
        assertThat(state(row)).isEqualTo(delivered);
        assertThat(hits("moved") - moved).isEqualTo(1);
        assertThat(hits("repeated") - repeated).isEqualTo(1);
    }

    /** The same id at both providers: each address moves only its own provider's row. */
    @Test
    void aReportMovesOnlyARowOfTheProviderItCameFrom() {
        String code = newCode();
        UUID ego = row(tenant, "egosms", code);
        UUID at = row(tenant, "africastalking", code);

        assertThat(report(code, "Success")).isEqualTo(200);
        assertThat(status(ego)).isEqualTo("delivered");
        assertThat(status(at)).isEqualTo("sent");

        HttpHeaders form = new HttpHeaders();
        form.setContentType(MediaType.APPLICATION_FORM_URLENCODED);
        assertThat(http.postForEntity(
                                SmsDeliveryReportIT.PATH + SmsDeliveryReportIT.TOKEN,
                                new HttpEntity<>("id=" + code + "&status=Failed", form),
                                String.class)
                        .getStatusCode()
                        .value())
                .isEqualTo(200);
        assertThat(status(at)).isEqualTo("undelivered");
        assertThat(status(ego)).isEqualTo("delivered");
    }

    @Test
    void anUnknownWordIsAcknowledgedAndCountedAndABadBodyOrTokenIsRefused() {
        String code = newCode();
        UUID row = row(tenant, "egosms", code);
        long unknown = hits("unknown_status_egosms");
        long otherProvider = hits("unknown_status");
        long malformed = hits("malformed");
        long bad = hits("bad_token");

        assertThat(report(code, "Failed")).isEqualTo(200);
        assertThat(post(SmsDeliveryReportIT.TOKEN, "not json")).isEqualTo(400);
        assertThat(post("test-only-a-wrong-token-of-the-right-length-000000", "{}"))
                .isEqualTo(404);

        assertThat(status(row)).isEqualTo("sent");
        assertThat(hits("unknown_status_egosms") - unknown).isEqualTo(1);
        assertThat(hits("unknown_status")).isEqualTo(otherProvider);
        assertThat(hits("malformed") - malformed).isEqualTo(1);
        assertThat(hits("bad_token") - bad).isEqualTo(1);
    }

    @Test
    void theRecipientsNumberIsNeverLogged(CapturedOutput output) {
        String code = newCode();
        row(tenant, "egosms", code);
        report(code, "Success");
        report(newCode(), "Success");
        report(code, "Oddword");
        assertThat(output.getAll()).doesNotContain("256700000101").doesNotContain("Oddword");
    }
}
