# ADR-186: Consistent names: free checks first, the cheapest AI only where they cannot decide, and Tidy my names

## Status

Accepted (2026-12-17, issue #1207, slice 1). Builds on ADR-037 (the AI assistant's gate, caps and call log), ADR-109 (the one
display style of names and one list of unit words) and ADR-093 (the rule based Did you mean while an item is named); it
supersedes none of them. The migration is `V174`. The requirements are FR-RET-130 (the suggestions and Tidy my names) and
FR-AIA-12 (the AI half). Slices 2 to 4 of #1207 (sizes, colours and units; suppliers, customers and expenses; names cleaned
on import) are later issues.

## Context

A real electronics shop on staging (its name is not written here) shows what happens when names are typed freely on a phone:
duplicate categories (Hotplate and Hotplates, POWER BANK and POWER BANKS, PACOLTORS and Paccolator Kettle), misspellings
(JUICE BENDER'S for blender, Hair Drier, Intel 2160 for an Itel phone), shouting capitals (FLATIRONS), products used as
categories (Panda Blender, Hifi Blue Bulb) and mixed units (5 Wts beside W). Reports split one group into two, search misses
items, and the owner cannot find what was sold.

The owner asked (17 Dec 2026) for suggestions while categories and items are named, a way to tidy the names a shop already
has, and only "cheap and quick" models. The house rules apply: a suggestion is never an automatic change (the owner taps),
nothing is ever deleted, every change is audited, and a model gets as little of the business as it needs.

Two cheap model paths exist. The AI assistant's own provider (`BMS_AI_*`, ADR-037; Claude Haiku on staging) goes through the
gate every caller uses: the business's switch and the operator's list, an input screen, the daily token and cost caps of the
business and of the platform, the circuit breaker and the `ai_calls` log. The help chain's Gemini Flash-Lite (ADR-096) is
cheaper per token but has its own spend log and keys, and a second chain for one feature would need a second set of caps.

## Decision

1. **Free checks first, on the phone and on the server alike.** `NamingRules` (server) and `naming-rules.ts` (the PWA) hold
   the same rules, tested against one fixture, `fixtures/retail/naming-1207.json`:
   - **One thing twice**: the names compared without case, accents, punctuation or plural endings (Hotplates is Hotplate,
     BENDER'S is bender), then a few letters apart by the existing rule of #352 (none under 5 letters, then 1, 2, 3). Two
     names whose numbers differ are never the same (Itel 2160 and Itel 2161 are two phones).
   - **A kind of an existing name**: every word of the shorter name is in the longer one, a few letters apart at most, and
     the longer one ends in one of them (Panda Blender is a blender; Phone Covers is not a phone).
   - **Shouting capitals**: a word of four letters or more all in capitals takes one capital; a short code (DDS), a code with
     a digit or a sign (T102, S&L) and a list of common codes (HDMI, LED, USB, TV and so on) stay.
   - **Units after a number** in their short form: watts and Wts are W, litres L, metres m, kgs kg, grams g, volts V.
   The tidy name is then put in the one display style of ADR-109 (Title Case, D86 = A), so what is offered is what is stored.
2. **Suggestions while a name is typed, under the field, one tap each.** A quiet line, never an alert: "Hotplate already
   exists. Use it", "Use 'Power Bank'". In the category picker's add sheet and on the Categories page for a new category; on
   Quick add and Add an item for a new item (Add an item shows them only once its Did you mean has nothing to say). Use it
   chooses the existing category (switching it back on when it was off), or opens the existing item. Nothing ever blocks Add.
3. **The model only when the free checks found nothing, and only after the typing stops.** The PWA waits 800 ms after the
   last key, runs its own checks on what it has, and asks `POST /retail/naming/suggestions` only when they found nothing;
   the server runs the checks again over everything the business has (every item, for an item) and asks the model only if
   they still find nothing.
4. **The AI assistant's own provider, through the ADR-037 gate.** Every call is `AiGateway.complete` with purpose `naming`,
   so it needs the assistant on and acknowledged, counts in `ai_calls` and on the business's and the platform's daily caps,
   and is refused before any network call over a cap. The help chain's Gemini is not used: one feature, one set of caps.
5. **Prompt caching.** The fixed instructions go first, as the system message, one text per kind (a new category, a new item,
   a batch of categories, a batch of items), never changed per call; only the names follow, last (D111 of the owner's
   standing rules). A provider that caches prefixes serves the instructions from its cache. The OpenAI-compatible adapter
   sends no `cache_control` field: a provider that needs one (Anthropic's own Messages API) is a later change to the adapter,
   not to this feature.
6. **Only names, codes and the kind of business are sent.** The kind (the retail profile, such as shops), the business's
   category names, unit names, up to 30 item names for a category (to infer the trade), and the typed name. Never a price, a
   quantity, a person, a supplier or a customer. The gateway's input screen still refuses a run of six digits.
7. **Structured JSON, checked by our code; anything else is dropped silently.** The model answers one JSON object of a fixed
   shape. Our code keeps only: names of safe characters, at most 60, that keep exactly the numbers of the typed name (a model
   cannot add or change a size or a model number) and hold no number at all for a group; a unit that is one of the
   business's units; a category that is one of the business's categories; a merge into a category the business has. An
   answer of another shape, a failure, the assistant off or a cap used: the screen keeps the free checks and says nothing.
8. **The same question is never paid for twice.** A checked answer is kept per business by the SHA-256 of the instruction
   version, the kind, the instructions and the names (`retail_naming_answers`, `V174`, row-level security, 30 days) and is
   checked again against the business as it is now when it is read. The PWA also keeps an answer for the same name in its
   query cache for the session.
9. **Tidy my names, the owner's.** `GET /retail/naming/tidy` (the owner: `core.settings.manage` with
   `retail.catalogue.manage`, else 403 `tidy_names_owner_only`) lists, from the free checks: each group of the same category
   merged into the one most items use (then the one whose name needs no tidying, then by name), and every category and item
   name to tidy. `POST /retail/naming/tidy/batches` sends the names the free checks left to the model, 25 at a time, one call
   a batch, only when the owner taps Check with the AI assistant; a batch already answered is read from the store, so the
   check can be stopped and carried on at no cost. Nothing is ticked at first. `POST /retail/naming/tidy/apply` applies the
   ticked rows, each in its own transaction under the version it was listed at, so one that changed meanwhile says why and
   the others are done.
10. **A merge keeps everything.** The items of the merged category, sizes and colours included, move to the other one (each
    item's move audited as `retail.product.updated` with `reason` `category_merged`); the merged category is switched off,
    never deleted, with `merged_into_id` naming where its items went (audited as `retail.category.merged` with the count).
    Item codes do not change. Renames go through the existing category and item updates, with their duplicate checks and
    their audit. An item with sizes is not renamed here (its own page renames it).

## Consequences

**Better:**

- The common mess (duplicates, capitals, units) is caught free, offline, on every keystroke, and the same rules hold on the
  phone and the server.
- A model is asked rarely: only for names the rules cannot judge, only after the typing stops, once per name per business,
  within the caps the owner set for the assistant, and with nothing of the business but names.
- Tidy my names fixes an existing shop in a few taps without losing history, codes or the audit trail.

**Worse:**

- One more table and one more column; the store holds names the business already has, for 30 days.
- The rules are heuristics: a model number written in words, or two different things a few letters apart (Tv and Tea are
  safe; longer ones may not be), can be offered wrongly. It is only ever offered.
- Without the assistant (off, not acknowledged, over a cap) a business gets the free checks only.

**Watch for:**

- The cost per suggestion in `ai_calls` (purpose `naming`); the instructions are about 400 tokens, a category question about
  as many again, so a suggestion is about 800 to 1,000 input tokens and at most 300 output.
- A wrong merge suggestion from the model: it is only ever a ticked row, and a merge can be undone by moving the items back
  and switching the category on, both audited.
- When `BMS_AI_BASE_URL` points at Anthropic's own Messages API instead of an OpenAI-compatible endpoint, add explicit cache
  breakpoints to the adapter (decision 5).
