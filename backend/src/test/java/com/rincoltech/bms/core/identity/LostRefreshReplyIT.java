package com.rincoltech.bms.core.identity;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import com.rincoltech.bms.testsupport.Api.Session;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * A refresh whose reply never reached the browser (issue #1489, ADR-014): the page was reloaded or the signal dropped after
 * the server rotated, so the browser sends the cookie it still holds. A lost reply is played here by not using the answer.
 * All users fabricated.
 */
class LostRefreshReplyIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    Api api;
    String email;
    UUID seller;
    Session first;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("lost", true);
        api = Api.tenant(http, t.slug());
        email = Api.email("seller");
        seller = Api.staff(t, email, new Role("cashier", t.headOffice()));
        first = api.signIn(seller, email, Api.PASSWORD, null);
    }

    static String access(ResponseEntity<JsonNode> refreshed) {
        assertThat(refreshed.getStatusCode()).as("%s", refreshed.getBody()).isEqualTo(HttpStatus.OK);
        return refreshed.getBody().get("access_token").asString();
    }

    /** The page is reloaded while its refresh is under way: the next load sends the same cookie and stays signed in. */
    @Test
    void aRefreshSentAgainAfterItsReplyWasLostKeepsThePersonSignedIn() {
        assertThat(api.refresh(first.refreshToken()).getStatusCode()).isEqualTo(HttpStatus.OK);

        ResponseEntity<JsonNode> again = api.refresh(first.refreshToken());

        assertThat(api.get("/api/v1/me", access(again)).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(api.refresh(api.refreshCookie(again)).getStatusCode()).isEqualTo(HttpStatus.OK);
    }
}
