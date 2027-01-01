package com.rincoltech.bms.testsupport;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** A test that holds a database lock in a connection of its own while a request waits for it (issues #1637, #1698, #1704). */
public final class HeldLocks {

    private HeldLocks() {}

    public static void run(Connection c, String sql, Object... params) throws SQLException {
        try (PreparedStatement s = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) {
                s.setObject(i + 1, params[i]);
            }
            s.execute();
        }
    }

    /** The request, sent and waiting for a lock that {@code holder} has. */
    public static <T> CompletableFuture<T> sentAndWaitingFor(Connection holder, Supplier<T> request)
            throws SQLException, InterruptedException {
        return sentAndWaiting(
                holder, request, "SELECT count(*) FROM pg_stat_activity WHERE ? = ANY (pg_blocking_pids(pid))");
    }

    /** The request, sent and waiting for a lock of another request that itself waits for {@code holder}. */
    public static <T> CompletableFuture<T> sentAndWaitingBehind(Connection holder, Supplier<T> request)
            throws SQLException, InterruptedException {
        return sentAndWaiting(
                holder,
                request,
                "SELECT count(*) FROM pg_stat_activity a, unnest(pg_blocking_pids(a.pid)) AS ahead(pid)"
                        + " WHERE ? = ANY (pg_blocking_pids(ahead.pid))");
    }

    /**
     * The answer to a request that arrives while another transaction has made {@code change} and not saved it yet. The change is
     * saved once the request waits for it, so what the request read before is what the change replaced (issue #1835).
     */
    public static <T> T answeredAfter(String change, UUID id, Supplier<T> request) throws Exception {
        try (Connection other = TestDatabase.ownerDataSource().getConnection()) {
            other.setAutoCommit(false);
            run(other, change, id);
            CompletableFuture<T> waiting = sentAndWaitingFor(other, request);
            other.commit();
            return waiting.get(20, TimeUnit.SECONDS);
        }
    }

    private static <T> CompletableFuture<T> sentAndWaiting(Connection holder, Supplier<T> request, String waiting)
            throws SQLException, InterruptedException {
        int pid = pid(holder);
        CompletableFuture<T> sent = CompletableFuture.supplyAsync(request);
        Instant giveUp = Instant.now().plus(Duration.ofSeconds(20));
        while (TestDatabase.owner().sql(waiting).param(pid).query(Long.class).single() == 0) {
            assertThat(sent)
                    .as("the request ended without waiting for the lock")
                    .isNotDone();
            assertThat(Instant.now()).as("the request waits for the lock").isBefore(giveUp);
            Thread.sleep(20);
        }
        return sent;
    }

    private static int pid(Connection c) throws SQLException {
        try (PreparedStatement s = c.prepareStatement("SELECT pg_backend_pid()");
                ResultSet rs = s.executeQuery()) {
            rs.next();
            return rs.getInt(1);
        }
    }
}
