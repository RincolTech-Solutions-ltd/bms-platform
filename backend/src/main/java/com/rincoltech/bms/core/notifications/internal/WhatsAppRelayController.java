package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.PublicEndpoint;
import io.swagger.v3.oas.annotations.Hidden;
import jakarta.servlet.http.HttpServletResponse;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The WhatsApp relay's routes (issue #1144, ADR-170), for our business line's sender only, under {@code /api/v1/channels/} so
 * no business is resolved from the host. Off (404 for every request) until {@code BMS_WHATSAPP_RELAY_TOKEN} is set; the sender
 * presents it in {@code X-Relay-Token}, compared in constant time, and a wrong one is 404 too. A file link carries its own
 * signature instead, so the sender can hand it to a WhatsApp API that fetches media by URL; it expires after a day and stops
 * working once the row is recorded.
 *
 * <ul>
 *   <li>{@code GET /pending?max=10}: claims up to {@code max} due rows (at most 20) and holds each for 10 minutes.
 *   <li>{@code POST /{id}/result} with {@code {"outcome": "sent"}} or {@code {"outcome": "failed", "error": "short_code"}}.
 *   <li>{@code GET /files/{id}/{n}?expires=&sig=}: the row's picture ({@code n = 1}) or PDF ({@code n = 2}), or the one file of
 *       a reply's row.
 *   <li>{@code POST /replies} with {@code {"from": "2567XXXXXXXX@s.whatsapp.net", "text": "excel"}}: a message someone sent to
 *       our business line (issue #1331, ADR-205). Answers {@code {"reply": "<one short line>"}} for the sender to send back,
 *       or {@code {"reply": null}} to send nothing; a file asked for comes later through {@code /pending}.
 * </ul>
 *
 * Before each {@code /pending} the relay asks for the rows of replies whose files are now ready, so the poll picks them up.
 */
@RestController
@RequestMapping(WhatsAppRelayController.BASE)
@Hidden
class WhatsAppRelayController {

    static final String BASE = "/api/v1/channels/whatsapp";

    private final WhatsAppRelay relay;

    WhatsAppRelayController(WhatsAppRelay relay) {
        this.relay = relay;
    }

    private void require(String token) {
        if (!relay.accepts(token)) {
            throw ApiException.notFound();
        }
    }

    @GetMapping(path = "/pending", produces = MediaType.APPLICATION_JSON_VALUE)
    @PublicEndpoint
    List<WhatsAppRelay.Claimed> pending(
            @RequestHeader(name = "X-Relay-Token", required = false) String token,
            @RequestParam(name = "max", defaultValue = "10") int max,
            HttpServletResponse response) {
        require(token);
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
        relay.deliverReady();
        return relay.claim(max);
    }

    record Incoming(String from, String text) {}

    @PostMapping(path = "/replies", produces = MediaType.APPLICATION_JSON_VALUE)
    @PublicEndpoint
    ResponseEntity<Map<String, String>> replies(
            @RequestHeader(name = "X-Relay-Token", required = false) String token,
            @RequestBody(required = false) Incoming incoming) {
        require(token);
        String reply = incoming == null ? null : relay.reply(incoming.from(), incoming.text());
        Map<String, String> body = new HashMap<>();
        body.put("reply", reply);
        return ResponseEntity.ok().header(HttpHeaders.CACHE_CONTROL, "no-store").body(body);
    }

    record Result(String outcome, String error) {}

    @PostMapping(path = "/{id}/result", produces = MediaType.APPLICATION_JSON_VALUE)
    @PublicEndpoint
    Map<String, String> result(
            @RequestHeader(name = "X-Relay-Token", required = false) String token,
            @PathVariable("id") UUID id,
            @RequestBody Result result) {
        require(token);
        if (result == null || !("sent".equals(result.outcome()) || "failed".equals(result.outcome()))) {
            throw ApiException.rule("relay_outcome", "The outcome is sent or failed.");
        }
        String status = relay.record(id, "sent".equals(result.outcome()), result.error())
                .orElseThrow(ApiException::notFound);
        return Map.of("status", status);
    }

    @GetMapping(path = "/files/{id}/{n}")
    @PublicEndpoint
    ResponseEntity<byte[]> file(
            @PathVariable("id") UUID id,
            @PathVariable("n") int n,
            @RequestParam(name = "expires", defaultValue = "0") long expires,
            @RequestParam(name = "sig", required = false) String sig) {
        if (!relay.signed(id, n, expires, sig)) {
            throw ApiException.notFound();
        }
        EmailAttachments.Attachment file = relay.file(id, n).orElseThrow(ApiException::notFound);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(file.contentType()))
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .header("X-Robots-Tag", "noindex")
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.inline()
                                .filename(file.fileName())
                                .build()
                                .toString())
                .body(file.bytes());
    }
}
