package com.rincoltech.bms.lending.requests.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.lending.loans.LoanFixtures;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/** What the public link of a lender does over hours and days (ADR-256), with a clock the test moves. Fabricated people and numbers only. */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
class LoanRequestDayIT extends LoanFixtures {

    static final Instant NINE = Instant.parse("2026-10-16T06:00:00Z");

    @Autowired
    MovableClock clock;

    @BeforeEach
    void openTheLink() {
        clock.set(NINE);
        assertThat(send(
                                HttpMethod.PUT,
                                LoanRequestIT.STAFF + "/settings",
                                as(officer, adminPerms, "*", null),
                                Map.of("open", true))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    ResponseEntity<JsonNode> ask(String phone, long amount, String from) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        h.add("X-Forwarded-For", from);
        Map<String, Object> form = new HashMap<>(LoanRequestIT.form("Test Borrower 01", phone, amount));
        return send(HttpMethod.POST, LoanRequestIT.PUBLIC, h, form);
    }

    @Test
    void oneAddressSendsABusinessAtMostFortyADayHoweverItSpreadsThem() {
        String from = "198.19.200.1";
        // The same open request again and again: every sending counts, so the count tells nothing of the number.
        assertThat(IntStream.range(0, 30)
                        .parallel()
                        .mapToObj(i -> ask("0700000001", 1_000L + i, from).getStatusCode()))
                .containsOnly(HttpStatus.ACCEPTED);
        clock.set(NINE.plus(Duration.ofHours(1)));
        assertThat(IntStream.range(0, 10)
                        .parallel()
                        .mapToObj(i -> ask("0700000002", 1_000L + i, from).getStatusCode()))
                .containsOnly(HttpStatus.ACCEPTED);
        ResponseEntity<JsonNode> stopped = ask("0700000003", 1_000, from);
        assertThat(stopped.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(stopped.getBody().get("code").asString()).isEqualTo("too_many_today");
        assertThat(ask("0700000003", 1_000, "198.19.200.2").getStatusCode())
                .as("another address goes on")
                .isEqualTo(HttpStatus.ACCEPTED);
        clock.set(NINE.plus(Duration.ofHours(23)));
        assertThat(ask("0700000004", 1_000, from).getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        clock.set(NINE.plus(Duration.ofHours(24)).plusSeconds(1));
        assertThat(ask("0700000004", 1_000, from).getStatusCode()).isEqualTo(HttpStatus.ACCEPTED);
    }

    @Test
    void theFirstVersionAndTheLastFourAreKept() {
        for (int i = 1; i <= 8; i++) {
            clock.set(NINE.plus(Duration.ofHours(i)));
            assertThat(ask("0700000001", i * 1_000L, "198.19.201." + i).getStatusCode())
                    .isEqualTo(HttpStatus.ACCEPTED);
        }
        String id = asOfficer(HttpMethod.GET, LoanRequestIT.STAFF, null, null)
                .getBody()
                .get("items")
                .get(0)
                .get("id")
                .asString();
        JsonNode one = asOfficer(HttpMethod.GET, LoanRequestIT.STAFF + "/" + id, null, null)
                .getBody();
        assertThat(one.get("amount_minor").asLong()).isEqualTo(8_000);
        List<Long> earlier = IntStream.range(0, one.get("earlier").size())
                .mapToObj(i -> one.get("earlier").get(i).get("amount_minor").asLong())
                .toList();
        assertThat(earlier).containsExactly(1_000L, 4_000L, 5_000L, 6_000L, 7_000L);
        assertThat(Instant.parse(one.get("earlier").get(0).get("sent_at").asString()))
                .isEqualTo(NINE.plus(Duration.ofHours(1)));
    }
}
