package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.notifications.internal.SmsProvider.Ambiguous;
import com.rincoltech.bms.core.notifications.internal.SmsProvider.Transient;
import java.io.IOException;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.channels.UnresolvedAddressException;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import javax.net.ssl.SSLHandshakeException;

/**
 * One HTTP call of an SMS adapter, and the line between "certainly not sent" and "maybe sent" that every provider
 * without an idempotency key needs (ADR-036 decision 6, ADR-207 decision 2):
 *
 * <ul>
 *   <li>a connection that could not be made or a failed TLS handshake is {@link Transient}: a retry is safe;
 *   <li>a request written and then no usable answer (the total time ran out, the connection broke) is
 *       {@link Ambiguous}: the row is recorded unknown and never retried by the machine.
 * </ul>
 *
 * The total time per message, connection and answer together, is {@link #TOTAL_TIMEOUT}; a test keeps it under a quarter
 * of the outbox lease so a slow provider cannot hand a second sender the same row. Exceptions carry a short code of ours
 * and no cause, so nothing of the request or the answer can reach a log line. Redirects are not followed.
 */
final class SmsHttp {

    static final Duration TOTAL_TIMEOUT = Duration.ofSeconds(15);
    static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);

    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build();
    private final Duration total;

    /** @param total {@link #TOTAL_TIMEOUT}, or less in a test that cuts a slow server off in a fraction of a second */
    SmsHttp(Duration total) {
        this.total = total;
    }

    HttpResponse<String> send(HttpRequest.Builder request) throws Transient, Ambiguous {
        CompletableFuture<HttpResponse<String>> call =
                http.sendAsync(request.timeout(total).build(), HttpResponse.BodyHandlers.ofString());
        try {
            // The request timeout covers the answer's headers; this bounds connection, answer and body together.
            return call.get(total.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            call.cancel(true);
            throw new Ambiguous("provider_timeout");
        } catch (InterruptedException e) {
            call.cancel(true);
            Thread.currentThread().interrupt();
            throw new Ambiguous("provider_interrupted");
        } catch (ExecutionException e) {
            return classify(e.getCause());
        }
    }

    /** Always throws. A failure before the request could have been written is clean; any other may have reached the provider. */
    static HttpResponse<String> classify(Throwable cause) throws Transient, Ambiguous {
        if (cause instanceof ConnectException
                || cause instanceof HttpConnectTimeoutException
                || cause instanceof UnknownHostException
                || cause instanceof UnresolvedAddressException
                // Only a failed handshake is certainly before the request was written; an SSL error while
                // reading the answer may follow a message the provider already took.
                || cause instanceof SSLHandshakeException) {
            throw new Transient("provider_unreachable");
        }
        throw new Ambiguous(cause instanceof IOException ? "provider_io_error" : "provider_error");
    }

    /** Throws for the HTTP statuses that mean the same with every provider; the adapter reads any other itself. */
    static void refuseFailure(int http) throws Transient, Ambiguous {
        if (http == 401 || http == 403) {
            throw new Transient("provider_auth_failed");
        }
        if (http == 429 || http == 503) {
            throw new Transient("provider_http_" + http);
        }
        // 500 comes after the request was written: the provider may have queued the message first.
        if (http == 500 || http == 502 || http == 504) {
            throw new Ambiguous("provider_http_" + http);
        }
    }
}
