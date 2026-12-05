# ADR-139: One money input that groups as typed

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
   `UGX 30,000` alike, rejects a typed `.` outright (a keystroke is only ever a digit, so cents are never silently run into
   the whole number the way a stripped-after-the-fact point would), and hands back the same plain digit string a screen
   already stored. `MoneyInput` is unchanged for a field with its own label; it is now built on `MoneyAmountInput` with the
   `Field` wrapper and the UGX badge around it.
2. **Every amount with a numeric or decimal keypad in UGX uses it.** The Sell screen's line price, Edit this sale, and every
   other UGX amount box in retail and the platform's own add-on and plan prices.
3. **A currency-variable amount is deferred.** Retail is UGX only (`RETAIL_CURRENCY`), but a lending, onboarding or billing
   amount is in the tenant's or the business's own currency (`loan.currency`, `account.currency`, `business.currency`), which
   may take cents (KES, TZS, USD, `frontend/src/components/money.ts`'s `EXPONENTS`); `MoneyAmountInput` groups UGX whole
   shillings only. Those fields keep their own raw `<input>` until a currency-aware version exists, named with why in
   `MONEY_INPUT_ALLOWLIST`.
4. **The guard fails a new offender.** Rule 28 of `frontend/src/app/ui/design-guard.test.ts` fails CI on a raw `<input>` or a
   `Field` drawn without a `control` (so it falls back to Field's own plain input) that carries a numeric or decimal keypad
   over a word that reads as money (price, amount, cost, total, limit, balance, principal, fee, deposit, collected), found
   either in the tag's own attributes or in a `<label htmlFor>` naming the same id. The offenders on 5 Dec 2026 are an
   allowlist, `MONEY_INPUT_ALLOWLIST`, each entry naming why: most a currency-variable amount (point 3), two a field whose id
   merely contains a money word though it holds a quantity, one the Sell form's cash received (its own validation reads the
   raw typed text to tell a negative, a decimal and a non-numeric entry apart, which the shared input would strip before the
   field ever saw it). The allowlist may only shrink: a converted field leaves it, and `MONEY_INPUT_ALLOWLIST_CEILING` pins
   its size exactly, as `PICKER_ALLOWLIST_CEILING` already holds rule 27 to, so a line cannot be added without a reviewer
   seeing the constant move.
5. **Not changed.** A quantity (a count, a term, a day) stays a plain number or the kit's `Stepper`; an integer count of
   1,000 or more grouping too (the stock count's pack boxes, `ui.tsx`) is deferred to its own pull request, since the
   ladder-counted rows need a small per-row grouping component of their own, not a hurried fit into this one.

## Consequences

**Better:** one behaviour for every UGX amount box; a builder who adds a raw amount input is told at once, with the rule and
the component to use; a pasted or typed amount with stray commas, a currency prefix or a decimal point never reaches the
stored value malformed.

**Worse:** a currency-variable screen (lending, the setup helper, platform billing) still shows a bare number until its own
follow-up lands; the guard's money-word match is a text heuristic, not a type check, so a field renamed away from every money
word and relabelled without one could still miss it, same as rule 27's list-name heuristic.

**Watch for:** the guard keys a line by the file, the tag kind (`input` or `Field`) and its position among matching tags in
that file, so a reformat that changes how many money-worded tags precede it makes a listed line stale and the real one
"new": fix it by renaming the line's number, never by adding one; a second offender of one kind in a file is `#2`, by
position; the ceiling is exact, as rule 27's is, and a reviewer sees it move. Rule 28 reads a `<label htmlFor>` only when its
target (the literal string or the exact expression text) matches a tag's own `id` attribute exactly: a label and its field
written with the same expression (`` `paid-${order.id}` `` on both) are linked, a mismatched one is not, which review catches.
