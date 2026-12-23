package com.rincoltech.bms.lending.advisor.internal;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The codes of one conversation (ADR-220): M1 a member, O1 a loan officer, B1 a branch, L1 a loan, P1 a loan product, E1 a kind of
 * expense the business typed. The same person keeps the same code for as long as the conversation lives, so "and what about him?"
 * works, and a code means nothing outside it. A conversation answers one question at a time; the methods are
 * synchronized for the copy that is taken when a person stops one question and asks the next.
 */
final class AskCodes {

    private static final Pattern CODE = Pattern.compile("([MOBLPE])([1-9][0-9]{0,4})");

    private final Map<String, String> codes = new LinkedHashMap<>();
    private final Map<String, UUID> ids = new HashMap<>();
    /** Words the business typed that have no id of their own: the kinds of expense. */
    private final Map<UUID, String> typed = new HashMap<>();

    private final Map<Character, Integer> last = new HashMap<>();

    AskCodes() {}

    /** The same codes to go on with, while the question that uses {@code other} may still be ending. */
    AskCodes(AskCodes other) {
        synchronized (other) {
            codes.putAll(other.codes);
            ids.putAll(other.ids);
            typed.putAll(other.typed);
            last.putAll(other.last);
        }
    }

    /** The code of a token {@code M:<uuid>}, made on first use. */
    synchronized String of(String token) {
        return codes.computeIfAbsent(token, t -> {
            char kind = t.charAt(0);
            String code = kind + String.valueOf(last.merge(kind, 1, Integer::sum));
            ids.put(code, UUID.fromString(t.substring(2)));
            return code;
        });
    }

    String of(char kind, UUID id) {
        return of(kind + ":" + id);
    }

    /** A token for a word the business typed: the model sees its code only. */
    synchronized String type(String words) {
        UUID id = UUID.nameUUIDFromBytes(words.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        typed.put(id, words);
        return AskFound.token('E', id);
    }

    Map<UUID, String> typed() {
        return typed;
    }

    /** Whom or what a code of this kind stands for, or null when this conversation never gave it. */
    UUID id(char kind, String code) {
        if (code == null) {
            return null;
        }
        Matcher m = CODE.matcher(code.strip().toUpperCase(java.util.Locale.ROOT));
        return m.matches() && m.group(1).charAt(0) == kind ? ids.get(m.group()) : null;
    }
}
