package com.rincoltech.bms.core.notifications.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Session;
import com.rincoltech.bms.testsupport.HeldLocks;
import java.sql.Connection;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * A lost phone (issue #1792, ADR-050 decision 12c): one tap on Sign out everywhere, and nothing more reaches it. The server
 * remembers where notifications ended, so neither the app opening there nor a new sign-in turns them on, only a person's tap on that
 * device. Real sign-ins and a real PostgreSQL, a fake push service. {@code opens} is what the app sends as it opens, also the app of
 * the release before, which sends the same for a tap. Fabricated people and devices.
 */
@Import(PushIT.Fake.class)
@TestPropertySource(properties = {"bms.push.ephemeral-keys=true", "db-scheduler.enabled=false"})
class PushLostPhoneIT extends IntegrationTest {

    static final String DEVICES = PushIT.BASE + "/subscriptions";

    @Autowired
    TestRestTemplate http;

    @Autowired
    PushIT.FakePushSender fake;

    @Autowired
    OutboxDispatcher dispatcher;

    @Autowired
    Outbox outbox;

    @Autowired
    PlatformTransactionManager transactionManager;

    TestDatabase.Fixture t;
    Api api;
    UUID seller;
    String email;
    /** The seller, signed in on two devices that both get notifications. */
    Session onPhone;

    Session onLaptop;
    final String phone = PushIT.endpoint();
    final String laptop = PushIT.endpoint();

    @BeforeEach
    void twoDevices() {
        t = TestDatabase.tenant("pushlost", false);
        api = Api.tenant(http, t.slug());
        email = Api.email("push-seller");
        seller = Api.staff(t, email, new Api.Role("cashier", t.headOffice()));
        onPhone = signIn();
        onLaptop = signIn();
        assertThat(opens(onPhone, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(opens(onLaptop, laptop).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    Session signIn() {
        return api.signIn(seller, email, Api.PASSWORD, null);
    }

    Session person(String name, String role) {
        String login = Api.email(name);
        UUID id = Api.staff(t, login, new Api.Role(role, role.equals("tenant_admin") ? null : t.headOffice()));
        return api.signIn(id, login, Api.PASSWORD, null);
    }

    ResponseEntity<JsonNode> opens(Session by, String endpoint) {
        return api.post(DEVICES, PushIT.subscription(endpoint), by.accessToken());
    }

    ResponseEntity<JsonNode> taps(Session by, String endpoint) {
        return api.post(DEVICES + "?tapped=true", PushIT.subscription(endpoint), by.accessToken());
    }

    JsonNode devices(Session by) {
        return api.get(DEVICES, by.accessToken()).getBody().get("items");
    }

    /** Signs out on this device alone, as the app does: the device first, then the session. */
    void signsOut(Session by, String endpoint) {
        assertThat(api.post(DEVICES + "/unsubscribe", Map.of("endpoint", endpoint), by.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(api.post("/api/v1/auth/logout", null, by.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
    }

    void signsOutEverywhere(Session by) {
        assertThat(api.post("/api/v1/auth/logout-everywhere", null, by.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
    }

    /** Something happens that the person is told of, and the sender runs. */
    void tell(UUID person) {
        TenantContext.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(transactionManager)
                        .execute(status -> outbox.enqueue(new Outbox.Message(
                                Outbox.PUSH,
                                "user:" + person,
                                "core.approval_waiting",
                                Map.of("action_label", "Test action", "path", "/staff/approvals"),
                                "test.push:" + UUID.randomUUID(),
                                null,
                                Instant.now().plus(Duration.ofHours(1))))));
        dispatcher.dispatchOnly(Outbox.PUSH, 100, Duration.ofSeconds(20));
    }

    void staysOff(ResponseEntity<JsonNode> answer) {
        assertThat(answer.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(answer.getBody().get("code").asString()).isEqualTo("push_device_off");
    }

    String stoppedDevices(UUID person) {
        return TestDatabase.owner()
                .sql("SELECT string_agg(data -> 'after' ->> 'devices', ',') FROM audit_log WHERE tenant_id = ?"
                        + " AND action = 'core.push.unsubscribed' AND entity_id = ?")
                .params(t.tenantId(), person)
                .query(String.class)
                .single();
    }

    @Test
    void afterSignOutEverywhereNothingReachesThePhoneAndSigningInAgainDoesNotTurnItOn() {
        signsOutEverywhere(onLaptop);
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        assertThat(fake.to(laptop)).isEmpty();
        assertThat(stoppedDevices(seller)).isEqualTo("2");

        Session again = signIn();
        staysOff(opens(again, phone));
        staysOff(opens(again, phone));
        assertThat(devices(again)).isEmpty();
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();

        // A person turns them on there: on from then on, also as the app opens.
        assertThat(taps(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(opens(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(devices(again)).hasSize(1);
        tell(seller);
        assertThat(fake.to(phone)).hasSize(1);
        assertThat(fake.to(laptop)).isEmpty();
    }

    @Test
    void aDeviceRemovedFromAnotherOneStaysOffWhileStillSignedIn() {
        String id = null;
        for (JsonNode device : devices(onLaptop)) {
            id = device.get("id").asString();
        }
        // The list is newest first, so the last is the phone.
        assertThat(api.call(HttpMethod.DELETE, DEVICES + "/" + id, null, onLaptop.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        staysOff(opens(onPhone, phone));
        // Nor does a sign-out and a sign-in there, and the laptop goes on.
        signsOut(onPhone, phone);
        staysOff(opens(signIn(), phone));
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        assertThat(fake.to(laptop)).hasSize(1);
        assertThat(taps(onLaptop, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void anOrdinarySignOutStillTurnsOnAtTheNextSignInButNotAfterSignOutEverywhere() {
        signsOut(onPhone, phone);
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        Session again = signIn();
        assertThat(opens(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // The app tells the server of the device in hand just before it asks for Sign out everywhere.
        assertThat(api.post(DEVICES + "/unsubscribe", Map.of("endpoint", phone), again.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        signsOutEverywhere(again);
        staysOff(opens(signIn(), phone));
    }

    @Test
    void anAdministratorWhoSignsThemOutResetsTheirSignInOrSwitchesThemOffStopsTheirDevices() {
        Session admin = person("push-admin", "tenant_admin");
        String users = "/api/v1/users/" + seller;
        assertThat(api.post(users + "/sign-out", null, admin.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        Session again = signIn();
        staysOff(opens(again, phone));

        assertThat(taps(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.post(users + "/mfa/reset", null, admin.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        again = signIn();
        staysOff(opens(again, phone));

        assertThat(taps(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> reset =
                api.post(users + "/reset-sign-in", Map.of("password", Api.PASSWORD), admin.accessToken());
        assertThat(reset.getStatusCode()).as("%s", reset.getBody()).isEqualTo(HttpStatus.OK);
        String link = reset.getBody().get("url").asString();
        String chosen = "Fabricated-Other-2026";
        assertThat(api.post(
                                "/api/v1/auth/staff/password/reset",
                                Map.of("token", link.substring(link.indexOf("#token=") + 7), "password", chosen),
                                null)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        again = api.signIn(seller, email, chosen, null);
        staysOff(opens(again, phone));

        assertThat(taps(again, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.post(users + "/deactivate", null, admin.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        assertThat(fake.to(laptop)).isEmpty();
        // The next person on that phone turns them on with a tap, not by signing in.
        Session next = person("push-next", "cashier");
        staysOff(opens(next, phone));
        assertThat(taps(next, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void aMessageOnItsWayStopsAtTheDevicesThatWereSignedOutMeanwhile() {
        Runnable signOut = () -> {
            fake.meanwhile.clear();
            signsOutEverywhere(onLaptop);
        };
        fake.meanwhile.put(phone, signOut);
        fake.meanwhile.put(laptop, signOut);
        tell(seller);
        // The first device had it already; the other was asked about again and is off.
        assertThat(fake.to(phone).size() + fake.to(laptop).size()).isEqualTo(1);
    }

    /** The phone's request came in just before Sign out everywhere and is done after it: it leaves no device behind. */
    @Test
    void aRequestThatWasOnItsWayWhenTheSessionsEndedTurnsNothingOn() throws Exception {
        String late = PushIT.endpoint();
        try (Connection c = TestDatabase.ownerDataSource().getConnection()) {
            c.setAutoCommit(false);
            HeldLocks.run(c, "SELECT 1 FROM users WHERE id = ? FOR UPDATE", seller);
            CompletableFuture<ResponseEntity<JsonNode>> sent =
                    HeldLocks.sentAndWaitingFor(c, () -> taps(onPhone, late));
            HeldLocks.run(
                    c,
                    "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'sign_out' WHERE user_id = ?"
                            + " AND revoked_at IS NULL",
                    seller);
            c.commit();
            assertThat(sent.get(20, TimeUnit.SECONDS).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        }
        tell(seller);
        assertThat(fake.to(late)).isEmpty();
    }

    /** The release before, still running beside this one, adds a row for any device that asks. */
    @Test
    void aRowOfTheReleaseBeforeForADeviceThatStaysOffIsNeitherSentToNorListed() {
        signsOutEverywhere(onLaptop);
        Map<?, ?> keys = (Map<?, ?>) PushIT.subscription(phone).get("keys");
        TestDatabase.owner()
                .sql("INSERT INTO push_subscriptions (id, tenant_id, user_id, endpoint, endpoint_hash, p256dh, auth)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?)")
                .params(
                        UUID.randomUUID(),
                        t.tenantId(),
                        seller,
                        phone,
                        PushDevices.hash(phone),
                        keys.get("p256dh"),
                        keys.get("auth"))
                .update();
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        assertThat(devices(signIn())).isEmpty();
    }

    @Test
    void oneBusinessNeverStopsAnothersDevice() {
        TestDatabase.Fixture other = TestDatabase.tenant("pushlostb", false);
        Api theirs = Api.tenant(http, other.slug());
        String login = Api.email("push-elsewhere");
        UUID id = Api.staff(other, login, new Api.Role("cashier", other.headOffice()));
        Session there = theirs.signIn(id, login, Api.PASSWORD, null);
        // The same address in both, which a browser never gives, so only the row policy keeps them apart.
        assertThat(theirs.post(DEVICES, PushIT.subscription(phone), there.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        signsOutEverywhere(onLaptop);
        assertThat(theirs.get(DEVICES, there.accessToken()).getBody().get("items"))
                .hasSize(1);
        assertThat(theirs.post(DEVICES, PushIT.subscription(phone), there.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        staysOff(opens(signIn(), phone));
    }

    @Test
    void theNextPersonOnADeviceEndsTheRowLeftWithThePersonBefore() {
        Session next = person("push-next", "cashier");
        assertThat(api.post(DEVICES + "/unsubscribe", Map.of("endpoint", phone), next.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
        assertThat(fake.to(laptop)).hasSize(1);
        // Someone who uses the device now is not signed out by the person before.
        assertThat(opens(next, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        signsOutEverywhere(onLaptop);
        assertThat(devices(next)).hasSize(1);
        assertThat(opens(next, phone).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    /**
     * The next person turns off a device that is still the seller's, while the seller is being signed out everywhere: the one waits for
     * the other. Taking the device before the seller's row, they waited for each other and PostgreSQL ended one of them.
     */
    @Test
    void turningOffADeviceStillAnotherPersonsWaitsForTheirSignOutEverywhere() throws Exception {
        Session next = person("push-next", "cashier");
        try (Connection c = TestDatabase.ownerDataSource().getConnection()) {
            c.setAutoCommit(false);
            // What Sign out everywhere takes, in its order: the person, then their devices.
            HeldLocks.run(c, "SELECT 1 FROM users WHERE id = ? FOR UPDATE", seller);
            CompletableFuture<ResponseEntity<JsonNode>> off = HeldLocks.sentAndWaitingFor(
                    c, () -> api.post(DEVICES + "/unsubscribe", Map.of("endpoint", phone), next.accessToken()));
            HeldLocks.run(c, "DELETE FROM push_subscriptions WHERE user_id = ?", seller);
            c.commit();
            assertThat(off.get(20, TimeUnit.SECONDS).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
        }
        tell(seller);
        assertThat(fake.to(phone)).isEmpty();
    }
}
