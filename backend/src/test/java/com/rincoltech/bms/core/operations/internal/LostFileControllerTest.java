package com.rincoltech.bms.core.operations.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.RequestContext;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import tools.jackson.databind.json.JsonMapper;

/** Issue #1672: a public address that writes one line of fixed shape to the log. */
@ExtendWith(OutputCaptureExtension.class)
class LostFileControllerTest {

    static final String IPHONE =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    static final String GOOD =
            "{\"file\":\"/assets/home-Ab_1-x9Z.js\",\"status\":0,\"page\":\"0123456789abcdef\",\"server\":\"fedcba9876543210\",\"worker\":true}";

    final LostFileController controller = new LostFileController(
            JsonMapper.builder().build(),
            new BusinessClock(Clock.fixed(Instant.parse("2026-12-29T10:00:10Z"), ZoneOffset.UTC)));

    int send(String body) throws IOException {
        var request = new MockHttpServletRequest("POST", LostFileController.PATH);
        request.addHeader("User-Agent", IPHONE + " Version/26.5 Mobile/15E148 Safari/604.1");
        request.setContent(body.getBytes(StandardCharsets.UTF_8));
        return controller.lost(request).getStatusCode().value();
    }

    @Test
    void aReportIsOneLine(CapturedOutput out) throws IOException {
        assertThat(send(GOOD)).isEqualTo(204);
        assertThat(out.getOut())
                .containsOnlyOnce(
                        "screen file lost: file=/assets/home-Ab_1-x9Z.js status=network page_build=0123456789abcdef"
                                + " server_build=fedcba9876543210 worker=yes browser=iphone-safari-26");
    }

    static final String MORE =
            GOOD.replace("}", ",\"lost\":1,\"of\":82,\"took\":7,\"said\":null,\"around\":\"failed\"}");

    /** Issue #1747. */
    @Test
    void howManyFilesAndTheWayRoundTheWorkerAreInTheLine(CapturedOutput out) throws IOException {
        assertThat(send(MORE)).isEqualTo(204);
        assertThat(out.getOut()).contains("browser=iphone-safari-26 lost=1 of=82 took=7 said=unknown around=failed");
        assertThat(send(GOOD)).isEqualTo(204);
        assertThat(out.getOut()).contains("lost=unknown of=unknown took=unknown said=unknown around=unknown");
    }

    @ParameterizedTest
    @CsvSource({"82,-1", "82,1.5", "7,1000000", "82,'\"made-up\"'", "'\"failed\"','\"made-up\"'"})
    void soIsAWrongOneOfThose(String good, String wrong, CapturedOutput out) throws IOException {
        assertThat(send(MORE.replace(":" + good, ":" + wrong))).isEqualTo(400);
        assertThat(out.getAll()).doesNotContain("made-up").doesNotContain("screen file lost");
    }

    @Test
    void whatTheAppDoesNotKnowIsUnknown(CapturedOutput out) throws IOException {
        assertThat(send("{\"file\":\"\",\"status\":200,\"page\":\"\",\"server\":\"\",\"worker\":false}"))
                .isEqualTo(204);
        assertThat(out.getOut()).contains("file=unknown status=200 page_build=unknown server_build=unknown worker=no");
        assertThat(send("{\"file\":\"\",\"status\":0,\"page\":\"\",\"server\":\"\",\"worker\":false}"))
                .isEqualTo(204);
        assertThat(out.getOut()).contains("file=unknown status=unknown");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                "nonsense-made-up",
                "[]",
                "null",
                "{}",
                "{\"file\":\"/assets/made-up\\n"
                        + "2026 ERROR x.js\",\"status\":0,\"page\":\"\",\"server\":\"\",\"worker\":true}",
                "{\"file\":\"/assets/../made-up.js\",\"status\":0,\"page\":\"\",\"server\":\"\",\"worker\":true}",
                "{\"file\":\"\",\"status\":\"made-up\",\"page\":\"\",\"server\":\"\",\"worker\":true}",
                "{\"file\":\"\",\"status\":600,\"page\":\"\",\"server\":\"\",\"worker\":true}",
                "{\"file\":\"\",\"status\":0,\"page\":\"made-up\",\"server\":\"\",\"worker\":true}",
                "{\"file\":\"\",\"status\":0,\"page\":\"\",\"server\":\"\",\"worker\":\"made-up\"}"
            })
    void anythingElseIsRefusedAndNotLogged(String body, CapturedOutput out) throws IOException {
        assertThat(send(body)).isEqualTo(400);
        assertThat(out.getAll()).doesNotContain("made-up").doesNotContain("screen file lost");
    }

    @Test
    void aFieldNobodyAskedForIsNotLogged(CapturedOutput out) throws IOException {
        assertThat(send(GOOD.replace("{", "{\"note\":\"made-up\","))).isEqualTo(204);
        assertThat(out.getAll()).contains("screen file lost").doesNotContain("made-up");
    }

    @Test
    void aLongBodyIsRefused(CapturedOutput out) throws IOException {
        assertThat(send(GOOD + " ".repeat(LostFileController.MAX_BODY))).isEqualTo(400);
        assertThat(out.getAll()).doesNotContain("screen file lost");
    }

    @Test
    void oneAddressIsHeardAFewTimesAMinute() throws IOException {
        for (int i = 0; i < LostFileController.PER_ADDRESS; i++) {
            assertThat(send(GOOD)).isEqualTo(204);
        }
        assertThat(send(GOOD)).isEqualTo(429);
    }

    /** The same from a client address, as the filter in front of every request notes it. */
    int sendFrom(String address) throws Exception {
        var request = new MockHttpServletRequest();
        request.setRemoteAddr(address);
        var status = new AtomicInteger();
        new RequestContext().doFilter(request, new MockHttpServletResponse(), (req, res) -> status.set(send(GOOD)));
        return status.get();
    }

    @Test
    void anIpv6ClientIsCountedByItsNetwork() throws Exception {
        for (int i = 0; i < LostFileController.PER_ADDRESS; i++) {
            assertThat(sendFrom("2001:db8:1:2::" + (i + 1))).isEqualTo(204);
        }
        assertThat(sendFrom("2001:db8:1:2:ffff:ffff:ffff:ffff")).isEqualTo(429);
        assertThat(sendFrom("2001:db8:1:3::1")).isEqualTo(204);
    }

    @ParameterizedTest
    @CsvSource({
        "' Version/26.5 Mobile/15E148 Safari/604.1', iphone-safari-26",
        "' CriOS/150.0.7204.33 Mobile/15E148 Safari/604.1', iphone-chrome-150",
        "' Mobile/15E148', iphone-other"
    })
    void anIPhonesBrowserIsNamedByFixedWords(String end, String name) {
        assertThat(LostFileController.browser(IPHONE + end)).isEqualTo(name);
    }

    @ParameterizedTest
    @CsvSource({
        "'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile"
                + " Safari/537.36', android-chrome-150",
        "'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0"
                + " Safari/537.36 Edg/150.0.0.0', windows-edge-150",
        "'made-up', other-other",
        ", other-other"
    })
    void soIsAnyOther(String agent, String name) {
        assertThat(LostFileController.browser(agent)).isEqualTo(name);
    }
}
