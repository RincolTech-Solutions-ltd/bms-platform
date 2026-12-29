package com.rincoltech.bms.core.operations.internal;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.ClientAddresses;
import com.rincoltech.bms.kernel.PublicEndpoint;
import com.rincoltech.bms.kernel.RequestContext;
import io.swagger.v3.oas.annotations.Hidden;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code POST /api/v1/app/lost-file} (issue #1672, ADR-088 decision 12, chapter 7 section 7.11.1): an open app says that a file
 * of one of its screens did not arrive, however often it asked. One log line and nothing else: no row, no message, no answer
 * to read. Public by design, since the screen that is missing may be the sign-in page, so everything in it is untrusted:
 *
 * <ul>
 *   <li>At most {@link #PER_ADDRESS} a minute from one address, an IPv6 one by its /64, and {@link #OVERALL} from all,
 *       counted before the body is read (429 past them), so a flood writes a bounded number of lines and holds a bounded
 *       number of addresses.
 *   <li>Never more than {@link #MAX_BODY} bytes are read, and only as {@code application/json}, which a page of another site
 *       cannot send without asking first.
 *   <li>Each field must have the one shape it can have, else 400 and no line. A sender can still choose the name of the
 *       file: up to about 100 letters, digits, dots, dashes and underscores, never a space or a new line, so it cannot look
 *       like another line of the log.
 *   <li>The browser is read from {@code User-Agent} and cut down to two fixed words and a number. The address, the business
 *       and the person are not logged, and the session cookie is not sent.
 * </ul>
 */
@RestController
@Hidden
class LostFileController {

    private static final Logger log = LoggerFactory.getLogger(LostFileController.class);

    static final String PATH = "/api/v1/app/lost-file";
    static final int MAX_BODY = 1024;
    static final int PER_ADDRESS = 6;
    static final int OVERALL = 60;

    private static final Pattern FILE = Pattern.compile("/assets/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\\.(?:js|css)");
    private static final Pattern BUILD = Pattern.compile("[0-9a-f]{16}");

    private static final Pattern AROUND = Pattern.compile("no|helped|failed");
    /** No count of files and no time in milliseconds is longer than this. */
    private static final int MOST = 999_999;

    private static final Map<String, Pattern> BROWSERS = browsers();

    private final ObjectMapper mapper;
    private final BusinessClock clock;
    private final Map<String, Integer> perAddress = new HashMap<>();
    private int overall;
    private long minute = Long.MIN_VALUE;

    LostFileController(ObjectMapper mapper, BusinessClock clock) {
        this.mapper = mapper;
        this.clock = clock;
    }

    @PostMapping(path = PATH, consumes = MediaType.APPLICATION_JSON_VALUE)
    @PublicEndpoint
    ResponseEntity<Void> lost(HttpServletRequest request) throws IOException {
        if (!mayReport(RequestContext.clientIp())) {
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).build();
        }
        byte[] body;
        try (InputStream in = request.getInputStream()) {
            body = in.readNBytes(MAX_BODY + 1);
        }
        String line = body.length > MAX_BODY ? null : line(body, request.getHeader(HttpHeaders.USER_AGENT));
        if (line == null) {
            return ResponseEntity.badRequest().build();
        }
        log.warn("screen file lost: {}", line);
        return ResponseEntity.noContent().build();
    }

    /** What the log says, or null for a body that is not a report. */
    private String line(byte[] body, String userAgent) {
        JsonNode report;
        try {
            report = mapper.readTree(body);
        } catch (JacksonException e) {
            return null;
        }
        String file = text(report, "file", FILE);
        String page = text(report, "page", BUILD);
        String server = text(report, "server", BUILD);
        JsonNode status = report.path("status");
        JsonNode worker = report.path("worker");
        if (file == null || page == null || server == null || !status.isInt() || !worker.isBoolean()) {
            return null;
        }
        int code = status.asInt();
        if (code != 0 && (code < 100 || code > 599)) {
            return null;
        }
        String answer = code != 0 ? String.valueOf(code) : "unknown".equals(file) ? "unknown" : "network";
        // The rest came with issue #1747: an app from before it sends none of them.
        StringBuilder more = new StringBuilder();
        for (String field : List.of("lost", "of", "took", "said")) {
            JsonNode count = report.path(field);
            boolean known = !count.isMissingNode() && !count.isNull();
            if (known && (!count.isInt() || count.asInt() < 0 || count.asInt() > MOST)) {
                return null;
            }
            more.append(' ').append(field).append('=').append(known ? count.asString() : "unknown");
        }
        String around = report.has("around") ? text(report, "around", AROUND) : "unknown";
        if (around == null) {
            return null;
        }
        return "file=" + file + " status=" + answer + " page_build=" + page + " server_build=" + server + " worker="
                + (worker.asBoolean() ? "yes" : "no") + " browser=" + browser(userAgent) + more
                + " around=" + around;
    }

    /** The field when it has its shape, {@code unknown} when the app says that it does not know, else null. */
    private static String text(JsonNode report, String field, Pattern shape) {
        JsonNode value = report.path(field);
        if (!value.isString()) {
            return null;
        }
        String text = value.asString();
        return text.isEmpty() ? "unknown" : shape.matcher(text).matches() ? text : null;
    }

    /** The device and the browser as fixed words, with the browser's main version: {@code iphone-safari-26}. */
    static String browser(String userAgent) {
        String agent = userAgent == null ? "" : userAgent;
        String device = Stream.of("iPhone", "iPad", "Android", "Windows", "Macintosh")
                .filter(agent::contains)
                .findFirst()
                .map(name -> name.toLowerCase(Locale.ROOT))
                .orElse("other");
        for (Map.Entry<String, Pattern> browser : BROWSERS.entrySet()) {
            Matcher version = browser.getValue().matcher(agent);
            if (version.find()) {
                return device + "-" + browser.getKey() + "-" + version.group(1);
            }
        }
        return device + "-other";
    }

    /** In this order: most browsers also carry the names of the ones they descend from. */
    private static Map<String, Pattern> browsers() {
        Map<String, Pattern> browsers = new LinkedHashMap<>();
        browsers.put("edge", Pattern.compile("Edg(?:e|A|iOS)?/(\\d{1,3})"));
        browsers.put("opera", Pattern.compile("(?:OPR|OPiOS|OPT)/(\\d{1,3})"));
        browsers.put("samsung", Pattern.compile("SamsungBrowser/(\\d{1,3})"));
        browsers.put("firefox", Pattern.compile("(?:FxiOS|Firefox)/(\\d{1,3})"));
        browsers.put("chrome", Pattern.compile("(?:CriOS|Chrome)/(\\d{1,3})"));
        browsers.put("safari", Pattern.compile("Version/(\\d{1,3})[.\\d]{0,12} (?:Mobile/\\w{1,12} )?Safari/"));
        return browsers;
    }

    private synchronized boolean mayReport(String address) {
        long now = clock.now().getEpochSecond() / 60;
        if (now != minute) {
            minute = now;
            overall = 0;
            perAddress.clear();
        }
        String key = ClientAddresses.key(address);
        int already = perAddress.getOrDefault(key, 0);
        if (overall >= OVERALL || already >= PER_ADDRESS) {
            return false;
        }
        overall++;
        perAddress.put(key, already + 1);
        return true;
    }
}
