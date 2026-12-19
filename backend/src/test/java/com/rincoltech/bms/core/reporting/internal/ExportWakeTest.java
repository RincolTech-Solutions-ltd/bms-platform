package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * An export's wake-up never runs before its run is committed (issue #1243, ADR-196; review of #1280): with no transaction on
 * the thread it runs at once, and inside one it waits for the commit and is dropped on a rollback.
 */
class ExportWakeTest {

    @AfterEach
    void clear() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void withNoTransactionTheRunnerIsWokenAtOnce() {
        AtomicInteger woken = new AtomicInteger();
        ExportService.afterCommit(woken::incrementAndGet);
        assertThat(woken).hasValue(1);
    }

    @Test
    void insideATransactionTheRunnerIsWokenOnlyAfterTheCommit() {
        AtomicInteger woken = new AtomicInteger();
        TransactionSynchronizationManager.initSynchronization();
        ExportService.afterCommit(woken::incrementAndGet);
        assertThat(woken).as("not before the commit").hasValue(0);
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        assertThat(woken).hasValue(1);
    }

    @Test
    void aRolledBackRequestWakesNobody() {
        AtomicInteger woken = new AtomicInteger();
        TransactionSynchronizationManager.initSynchronization();
        ExportService.afterCommit(woken::incrementAndGet);
        TransactionSynchronizationManager.getSynchronizations()
                .forEach(s -> s.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK));
        assertThat(woken).hasValue(0);
    }
}
