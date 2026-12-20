package com.rincoltech.bms.core.notifications;

import java.util.Optional;

/**
 * A message someone sent to our business line, forwarded by its sender to the WhatsApp relay (issue #1331, ADR-205): the
 * owner's reply "excel" or "pdf" to the evening message. The relay knows no business: it hands the message to every bean of
 * this type, and the module that knows the number answers. The notifications module never names that module (chapter 5
 * section 5.4.3). Called with no business bound and no transaction open.
 */
public interface WhatsAppReplies {

    /**
     * The answer to {@code text} from {@code from}, an E.164 Uganda mobile number the relay has already normalised; empty
     * when this module does not know the number, so the relay asks the next one and, when none knows it, answers nothing.
     * Never logs the number or the text.
     */
    Optional<Answer> answer(String from, String text);

    /**
     * Writes the WhatsApp rows of what was asked for and is now ready, so the sender's next poll of the relay picks them up.
     * Called before each poll; a failure is logged and never stops the poll.
     */
    default void deliverReady() {}

    /**
     * @param reply one short plain line the sender sends back at once, or null to send nothing; a file asked for comes later,
     *     as an outbox row
     */
    record Answer(String reply) {}
}
