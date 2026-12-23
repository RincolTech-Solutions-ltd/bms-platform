package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.lending.advisor.internal.AskApi.AnswerView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.AskRequest;
import com.rincoltech.bms.lending.advisor.internal.AskApi.ProgressView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.StatusView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.WrongView;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Left;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code /api/v1/lending/advisor/ask} (chapter 7 section 7.11.24, issue #1393, ADR-220). An answer comes as a stream of events on the
 * request itself: {@code progress} while the records are read, then one {@code answer}. It is written on the request's own (virtual)
 * thread, so the business and the person stay bound as for any request; a write that fails means the person has left, and the work
 * stops there.
 */
@RestController
@RequestMapping("/api/v1/lending/advisor/ask")
@Tag(name = "lending-advisor")
class AskBusinessController {

    private final AskBusinessService service;
    private final ObjectMapper mapper;

    AskBusinessController(AskBusinessService service, ObjectMapper mapper) {
        this.service = service;
        this.mapper = mapper;
    }

    @GetMapping(produces = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("lending.advisor.use")
    @Operation(
            summary =
                    "Whether the business may be asked about now, how many questions are left today, and a few to begin with",
            operationId = "getAskBusinessStatus")
    ResponseEntity<StatusView> status(@RequestParam(name = "branch_id", required = false) UUID branchId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.status(branchId));
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @RequiresPermission("lending.advisor.use")
    @Operation(
            summary =
                    "Ask about the lending business in plain words: events named progress (AskBusinessProgress), then one named"
                            + " answer; the model only chooses among sentences our code wrote from the records",
            operationId = "askBusiness")
    @ApiResponse(
            responseCode = "200",
            description = "The events; the data of the last one, answer, is this body",
            content =
                    @Content(
                            mediaType = MediaType.TEXT_EVENT_STREAM_VALUE,
                            schema = @Schema(implementation = AnswerView.class)))
    void ask(@Valid @RequestBody AskRequest request, HttpServletResponse response) {
        try {
            AnswerView answer = service.ask(
                    request, text -> send(response, "progress", new ProgressView(text, AskPrompt.done(text))));
            send(response, "answer", answer);
        } catch (Left e) {
            // Nobody is reading: there is nothing to say and nothing went wrong.
            return;
        }
    }

    private void send(HttpServletResponse response, String name, Object data) {
        if (!response.isCommitted()) {
            // Not before the first event: a request refused earlier is answered as a problem, like any other.
            response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setHeader("Cache-Control", "no-store");
            // Proxies that hold a response back until it is whole are asked not to.
            response.setHeader("X-Accel-Buffering", "no");
        }
        try {
            byte[] event = ("event: " + name + "\ndata: " + mapper.writeValueAsString(data) + "\n\n")
                    .getBytes(StandardCharsets.UTF_8);
            response.getOutputStream().write(event);
            response.flushBuffer();
        } catch (IOException e) {
            throw new Left();
        }
    }

    @PostMapping(path = "/{questionId}/wrong", produces = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("lending.advisor.use")
    @Operation(
            summary =
                    "Say that an answer you got is wrong: kept as a mark with which lookups ran, never the question or the answer",
            operationId = "markAskBusinessWrong")
    WrongView wrong(@PathVariable UUID questionId) {
        return new WrongView(service.wrong(questionId));
    }
}
