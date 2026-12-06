# ADR-141: One money input that groups as typed

## Status

Accepted (issue #1021, owner request of 5 Dec 2026). Extends the kit's `MoneyInput` (issue #520) and docs/ui-rules.md rule 8.
No migration, no endpoint, no permission.

## Context

The Sell screen's selling price showed a bare run of digits (30000) while the line total under it read UGX 30,000 through the
one money formatter. The owner never wants money typed or shown as a bare number. `MoneyInput` (#520) already grouped a
labelled field of its own, but most amount boxes in the app were a screen's own plain `<input>` bound to a string, since
`MoneyInput` always drew its own label and UGX badge and could not drop into a screen's existing markup.

## Decision

1. **`MoneyAmountInput` is the bare grouped amount input**, `app/ui/MoneyInput.tsx`: it groups the digits live (3 -> 30 -> 300
   -> 3,000), keeps the cursor after the same digit once the separators move, accepts a paste of `30000`, `30,000` or
   `UGX 30,000` alike, and hands back the same plain digit string a screen already stored. A typed `.` does nothing, the
   same as a typed letter, and every digit typed after it is swallowed too, cents dropped rather than silently run into the
   whole number (review round 2, finding 1: the first cut rejected only the `.` itself, so the digits typed right after it
   still ran on as more whole shillings one keystroke later). The filter runs on the input's own native `beforeinput`,
   added by hand with `addEventListener` rather than through React's `onBeforeInput` (which some browsers still reach by
   replaying `keypress`, `textInput` and `compositionend`, never the real event itself), not `keydown` (review round 2,
   finding 2): an Android soft keyboard (Gboard and others) reports every keydown as `key: "Unidentified"`, so a
   keydown-based filter never sees what was typed, while the native `beforeinput` still carries the real character, on a
   physical keyboard or a phone's alike; a paste, a drop or any other insert of more than one character (a clipboard chip,
   autofill, voice input: none of these is a single keystroke, and some commit as a plain `insertText` rather than
   `insertFromPaste`, review round 5, finding 1) is let through untouched here, for `moneyDigits` to normalise, dot and
   all; every `beforeinput` sets the paste/bulk marker fresh, true or false, for its own edit, rather than leaving a
   stale value for a later edit whose own change handler might never fire (review round 5, finding 2). A composing
   keyboard can still send a `beforeinput` that is not cancelable, so a `.` can land despite the
   listener; the same block re-arms once that is seen committed, rather than clearing (review round 3, finding 2), but
   not for a paste normalised the same way, which must never arm it (review round 4, finding M1: a paste's own point is
   kept rather than typed, so `pasteRef`, set by the same native listener, tells the two apart before `change` decides).
   The block clears on blur, so stepping away mid-attempt and back never leaves a later keystroke swallowed with nothing
   on screen to explain why (review round 3, finding 3), and on a tap or an arrow key that moves the caret by hand too
   (review round 4, finding M2), since the digits either side of a moved caret are no longer the ones a point was just
   attempted between; select-all (Ctrl or Cmd+A) is the same move at both ends of the field at once, and clears it the
   same way. `MoneyInput` is unchanged for a field with its own label; it is now built on `MoneyAmountInput` with the
   `Field` wrapper and the UGX badge around it.
2. **Every UGX amount box in retail uses it.** The Sell screen's line price, Edit this sale, the Sell form's cash
   received, and the rest named under "What changed" in the pull request; not gated by whether a field already wore a
   numeric or decimal keypad, since the audit went field by field, not by that attribute. The platform's add-on and
   plan prices are not UGX-only (a price can be entered in a tenant's own currency) and were wrongly converted in an
   earlier round of this pull request; reverted (review round 6, finding 1) and moved to #1029 below, alongside the
   other currency-variable amounts.
   The Sell form's cash received (`sale-change.tsx`) is a special case: it reuses `MoneyAmountInput`'s own `grouped()` and
   `nextCaret()` directly, in the field's own render, rather than the `MoneyAmountInput` component itself, because
   `readReceived` (`sale-change-state.ts`) must still see a typed `-`, `.` or letter whole, to give its own plain-words
   error for each ("cannot be negative", "whole shillings only", "numbers only"); the component's own keystroke rejection
   would make that text unreachable. The field groups live exactly like every other amount box whenever what is typed
   reads as a plain whole number; an entry that reads as invalid (a negative, a decimal or a non-numeric one) groups its
   own digit runs too, through `groupDigitRuns()`/`nextCaretKept()`, its sign, its point and any letter kept exactly
   where they were ("-5,000", "20,000.50"), so money is never shown as a bare run of digits either way, and
   readReceived's own validation still reads the untouched raw text (review verdict on head 793a6e2, must-fix 1: the
   earlier cut left an invalid entry bare, which the pinned tests then caught in place rather than proving).
3. **A currency-variable amount is tracked in #1029, not converted here.** Retail is UGX only (`RETAIL_CURRENCY`), but a
   lending, onboarding or billing amount is in the tenant's or the business's own currency (`loan.currency`,
   `account.currency`, `business.currency`), and an add-on or a plan's monthly price is in a tenant's own currency too,
   which may take cents (KES, TZS, USD, `frontend/src/components/money.ts`'s `EXPONENTS`); `MoneyAmountInput` groups UGX
   whole shillings only. Those fields keep their own raw `<input>`, named with
   why in `MONEY_INPUT_ALLOWLIST`, until #1029 (split from this issue by the owner's own scope decision, 5 Dec 2026) adds
   a `currency` prop on `MoneyAmountInput`, built on `EXPONENTS`, and converts every one of them, emptying the allowlist of
   them (review round 2, finding 5's ask, now its own tracked issue rather than an open-ended "later"). A decimal
   currency changes what a keystroke means (a `.` is no longer always rejected, cents are a real part of the value, not
   dropped), which reaches the caret math (`nextCaret`), the paste normaliser (`moneyDigits`) and every one of their
   tests, not only the fields that would newly convert; doing that safely, for currencies this app has never shown cents
   on before, is its own change, reviewed on its own, which #1029 now is.
4. **The guard fails a new offender.** Rule 33 of `frontend/src/app/ui/design-guard.test.ts` fails CI on a raw `<input>`, a
   `Field` drawn without a `control` (so it falls back to Field's own plain input), or a `Field` whose `control` still draws
   a raw `<input>` of its own (review round 3, finding 7: a `control` used to exempt a `Field` outright, so one that merely
   wrapped a raw input in its own render prop passed unseen; its body is now read, brace depth kept past its own `{...p}`),
   over a word that reads as money (price, amount, cost, total, limit, balance, principal, fee, deposit, collected),
   whatever its keypad or type, found either in the tag's own attributes or in a `<label htmlFor>` naming the same id
   (review round 2, finding 3: a numeric or decimal keypad was first required to match, so a raw text box or a
   `type="number"` box, never wearing one, passed unseen; a type a money box never is, a date, a checkbox, a radio and the
   like, is excluded instead, so a date field whose id merely kept a money word from an old refactor is not mistaken for
   one), bar a `maxLength` well past `MoneyAmountInput`'s own digit cap, which is free text (a reason, a note), not an
   amount, whatever word its own label or id uses together with that length (review round 3, finding 6: the
   keypad-dropped match caught three such reason fields; review round 5, finding 5: the length alone was itself a
   loophole, since a money box given a long `maxLength` by accident, with no reason or note word anywhere, would have
   passed unseen, so the two are required together now). The offenders on 5 Dec 2026 are an allowlist,
   `MONEY_INPUT_ALLOWLIST`, 24 entries in three groups, each naming why: 21 a currency-variable amount, tracked in #1029
   (point 3); 2 a field whose id merely contains a money word though it holds a quantity (a month count, a quantity
   break); 1 the Sell form's cash received, converted (point 2),
   still a raw `<input>` so still found, since it reuses the shared grouping and caret logic directly rather than the
   full component. An integer count of 1,000 or more (`ui.tsx`'s pack, carton and loose-pieces boxes, the stock count
   box in scan and the stock-take) groups the same as an amount while it reads as a whole number, through the shared
   `CountInput` (`groupedCount()`/`countChangeHandler()`, issue point 2); these were never a reason this guard would
   catch them for, since a quantity carries no money word, and `CountInput` is never a raw `<input>` either way, so
   none of them is named in the allowlist (a stock count's own running total, found through its own
   `aria-describedby`, left it the moment `CountInput` replaced the raw `<input>` it used to be, review verdict on
   head defec3d, must-fix 1). The allowlist may only shrink: a converted field leaves it, pinned at exactly 24 by the
   literal count in one test (`expect(...).toBe(24)`), not a named, exported constant a pull request could edit in the same
   diff as adding a line (the owner's scope decision on #1021, 5 Dec 2026, review round 5, finding 5's other half: a
   constant invites being treated as a budget to spend; a bare literal in the one test that checks it does not, and a
   line added without lowering that literal fails outright, no reviewer needed to notice a second number move).
5. **Not changed.** A quantity (a count, a term, a day) stays a plain number or the kit's `Stepper`; a quantity that may
   carry its own decimal point (a part pack, a sale line's own quantity) is shown exactly as typed from the moment a
   point appears, never grouped, since grouping a fraction has no meaning the way grouping a whole number does.
6. **The display guard (issue point 3) is a text heuristic, not a parser, and says so rather than over-reaching.**
   `design-guard.test.ts`'s standing check flags a bare `_minor`-named value as a JSX text child, `.toLocaleString()`
   called on one, and a bare `String(...)` around one (review verdict on head 793a6e2, should-fix 4: the first cut
   caught only the plain identifier, so either of the other two slipped through with no currency handling at all).
   It does not flag a chain that ends in any other call (`{n.someOtherCall()}`): telling a real formatter from a
   non-money transform needs either a maintained list of formatter names, which this guard's design deliberately
   avoids (the same reason rule 33's own money-word match is a word list, not a function registry), or a real parser,
   neither of which is a sound blind addition. It also does not flag a bare display under a non-`_minor` name
   (`{total}`): a plain identifier carries no signal that it is money rather than an ordinary count, so flagging
   every short JSX identifier would be mostly false alarms, not a working guard. Both gaps are accepted, not hidden.
7. **`CountInput` translates a single typed "," into "." at the keystroke itself, not by reading the stored text
   back afterward.** A count or quantity field (issue point 2) never needs the person to type a thousands
   separator, so a single "," keystroke can only ever be a locale's own decimal key (some do send one); an
   after-the-fact check of the committed text (`looksGrouped`, then `hasForeignComma` once that alone proved not
   enough) kept finding a new shape it could not tell apart from one of our own, each closed by looking harder at
   the string rather than at the keystroke, until a typed decimal comma whose own fraction happened to land on
   exactly 3 digits proved indistinguishable from a real thousands separator by shape alone (review verdict on head
   defec3d, must-fix 1). `CountInput`'s own native `beforeinput`, the same architecture `MoneyAmountInput` already
   uses to filter a typed ".", removes the ambiguity instead of reacting to it: a paste or any other
   multi-character insert is left for `countChangeHandler`'s own comma-stripping, unaffected.

## Consequences

**Better:** one behaviour for every UGX amount box; a builder who adds a raw amount input is told at once, with the rule and
the component to use; a pasted or typed amount with stray commas, a currency prefix or a decimal point never reaches the
stored value malformed.

**Worse:** a currency-variable screen (lending, the setup helper, platform billing) still shows a bare number until #1029
lands; the guard's money-word match is a text heuristic, not a type check, so a field renamed away from every money word
and relabelled without one could still miss it, same as rule 27's list-name heuristic; the free-text exclusion is a
`maxLength`-plus-reason-word heuristic too, so a genuine amount box someone gives both a needlessly long `maxLength` and
a stray "reason"/"why"/"note" nearby would wrongly pass unseen, though needing both together is a narrower risk than
either heuristic alone.

**Watch for:** the guard keys a line by the file, the tag kind (`input` or `Field`) and its position among matching tags in
that file, so a reformat that changes how many money-worded tags precede it makes a listed line stale and the real one
"new": fix it by renaming the line's number, never by adding one; a second offender of one kind in a file is `#2`, by
position; the count is exact and pinned as a literal, not a named constant, so lowering it is the only way a conversion's
diff passes and raising it without one fails outright. Rule 33 reads a `<label htmlFor>` only when its
target (the literal string or the exact expression text) matches a tag's own `id` attribute exactly: a label and its field
written with the same expression (`` `paid-${order.id}` `` on both) are linked, a mismatched one is not, which review catches.
