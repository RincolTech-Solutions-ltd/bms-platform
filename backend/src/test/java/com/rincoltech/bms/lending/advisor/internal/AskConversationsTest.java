package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.advisor.internal.AskConversations.Conversation;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** How long a conversation lives (issue #1393, FR-AIA-22): 30 minutes, whether or not anybody asks again. */
class AskConversationsTest {

    @Test
    void frAia22_aConversationIsForgottenOnTime() {
        AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-23T08:00:00Z"));
        AskConversations all = new AskConversations(new BusinessClock(new Clock() {
            @Override
            public ZoneOffset getZone() {
                return ZoneOffset.UTC;
            }

            @Override
            public Clock withZone(java.time.ZoneId zone) {
                return this;
            }

            @Override
            public Instant instant() {
                return now.get();
            }
        }));
        try {
            UUID tenant = UUID.randomUUID();
            UUID person = UUID.randomUUID();
            Conversation c = all.take(null, tenant, person);
            now.set(now.get().plus(AskConversations.KEEP));
            all.forget();
            assertThat(all.going()).as("still answering").isEqualTo(1);
            all.give(c);
            now.set(now.get().plus(AskConversations.KEEP).minusSeconds(1));
            all.forget();
            assertThat(all.going()).isEqualTo(1);
            now.set(now.get().plusSeconds(1));
            all.forget();
            assertThat(all.going()).isZero();
        } finally {
            all.destroy();
        }
    }
}
