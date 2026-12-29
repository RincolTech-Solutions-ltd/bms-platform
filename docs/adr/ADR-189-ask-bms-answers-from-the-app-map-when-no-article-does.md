# ADR-189: Ask BMS answers from the app map when no article does, keeps the gaps, and every screen has a ?

## Status

Accepted (18 Dec 2026; issue #1242, slice B of #1240, extends #1205). Amends ADR-096 (Ask BMS: what happens when no article
answers) and FR-HLP-12 (Ask us only when nothing matches); uses ADR-176 (Ask BMS's chain held to the AI assistant's caps through
the neutral port `LlmClient.Caps`) and ADR-186 decision 5 (prompt caching on the OpenAI-compatible path). Migration `V177` and
this number were kept on the review of #1251; another branch that took the same numbers takes the next free ones (#1241,
slice A, takes no migration).

Amended by issue #1384: a screen that any one of several permissions opens names them in `needs_any`, and the server asks for one of
them, so the map is no longer stricter than the app for such a screen.

Amended by issue #1666: an entry of `needs_any` may be two permissions written `a + b`, when only both together open the screen. Stock
value opens with the profit, or with buying prices on top of a permission that shows selling prices (ADR-247), so a person with buying
prices and no profit is now pointed to it. The map holds names and words of screens, never a figure.

## Context

On a live business (18 Dec 2026) Ask BMS was asked "How do I download my app data to excel". The articles matched on "app" and
"download" (the install article), the model rightly found no answer in them, and the box said "I could not find this in the help
yet. Tap Ask us". Yet Find a screen knew the screen. The owner: "the app could answer that question how come? Isn't that where AI
would come in?" The help only knows what its articles say; the app's own map of screens (feature search's names, hints and search
words, and the help tips) was not used, and nothing told the team which articles were missing.

## Decision

1. **The app map.** `frontend/src/words/app-map.json` lists every staff screen feature search can open (its address with any
   search or section, name, hint and search words) and every help tip with the screen it sits on. It is made from the PWA's own
   feature search by `app-map.test.ts` (`npm run help:app-map`), which fails while the committed file differs, and the server
   reads it from the classpath (`words`, like the unit words of ADR-109; the image's `words` build context). Each screen carries
   what opens it: every permission, module and capability of a smallest session that still lists it, found by taking away one at
   a time from a session that holds everything. That rule may be stricter than the app's (a screen opened by any one of several
   permissions keeps one), never looser, and the test proves it never allows a screen feature search would not list.
2. **The order of answers.** An article first, as before. When no article matches, when the model found no answer in the
   articles, or when no model could be asked and the best article is a weak match, the app map is searched among the screens
   the asker may open (their permissions, the business's modules and capabilities): a question word that starts a word of a
   screen's name counts 3, of its search words 2, of its hint or a tip on it 1, and one less (at least 1) when only a word
   of the screen starts the question's word instead, so "invite a cashier" finds Invite someone before Cash summary; at most
   three screens. Only when none fits is
   the answer `no_match`, with Ask us. A strong article whose model call failed or was capped still shows its articles.
3. **One line through Ask BMS's chain, held to the assistant's caps.** The screens are phrased in one plain sentence with the
   screen to open by Ask BMS's own providers (ADR-096: Gemini, Groq, DeepSeek, never Claude), as the figure questions of ADR-176
   are: `core.help` reaches `core.ai` only through its neutral port, and each call is first held with `LlmClient.Caps`, purpose
   `help_fallback`, so the business's assistant switch and acknowledgement and the tenant and platform daily caps apply and every
   call is a row of `ai_calls`. The question also takes the business's daily Ask BMS ticket (ADR-096), unless it already took
   one on its way to the articles. Only the app's own words of the question are sent (the gap's words of decision 5, every other
   word `_`), so a name, a product or a place typed in lower case stays in the app. Our code keeps the line only when it is at
   most 240 characters with no link, address or long number, its screen is one of those offered, the line names that screen,
   and it names no other screen of the map (a name of two words or more in any case, a one-word name as the map writes it); so a
   screen the person may not open is never suggested, in the line either. Otherwise, and with the assistant off or capped, the
   screens are listed as links with no line.
4. **Prompt caching.** The system message is the fixed instructions and the whole app map (every screen's address, name and hint,
   not what opens it), identical for every question of every business; the question and this person's screens come last. The
   OpenAI-compatible providers cache a repeated prefix by themselves; the adapter sends no `cache_control` (ADR-186 decision 5),
   so a provider that needs one is a later change to the adapter, not to this feature.
5. **Help gaps.** Each question no article answered is a row of `help_gaps` (V177): the UTC day it was asked (never the
   moment), the locale, whether the app map answered, and `words`: the scrubbed question (ADR-096 decision 3) with only the words
   the app itself uses (the articles' titles and search words, never their text, the app map, a short list of question words)
   and the scrub's placeholders; every other word is `_`, so a name typed in lower case, a product or a place is never kept. No
   user id, no branch and no question hash, so a gap cannot be joined back to its row of `help_ask_questions` and its person.
   The removal of a closed business deletes its gaps (`help_erase_personal_data`, ADR-090). `help_ask_questions.outcome` gains
   `app_map`; V177 drops exactly the two V108 checks it widens, and fails if it would drop any other or if the provider
   allow-list is gone.
6. **The team's weekly list.** The operator portal's **Questions with no answer** (`/platform/help-gaps`, `GET
   /api/v1/platform/help-gaps?days=7`, `platform.tenants.read`) shows the most asked gaps of the week (or 30 days), every
   business together, with how often, in how many businesses and how often a screen was suggested, through the definer function
   `help_gaps_top`, which returns no tenant and refuses to run while a business is bound (as V105's
   `platform_mark_subscription_overdue`). `core.platform` reads it through the public port `core.help.HelpGaps`.
7. **A ? on every screen.** While Ask BMS is on, each staff screen that feature search names has a small `?` after its How do I?
   link (48px, the link colour, no glow), named "Ask about <screen>". It opens `/staff/help?about=<screen>&screen=<address>#ask`
   with "How do I use <screen>?" in the box; the address is sent with the question (`AskRequest.screen`), so when no article
   answers, that screen comes first if the person may open it. It asks nothing until the person taps Ask.

## Consequences

**Better:** a question about a screen the app has gets the screen, not "Ask us"; the team sees which articles to write; the
answer never points at a screen the person cannot open; the cost is one capped, cacheable call per question that no article
answered.

**Worse:** the map is stricter than the app for a screen opened by any one of several permissions, so such a screen may not be
offered to someone who could open it. A new screen reaches Ask only when `npm run help:app-map` is run (the test fails until it
is). The gap's words list keeps the articles' titles and search words, so a name that is also one of those words would be kept
as a word. A line that names an offered screen with a lower-case one-word name of another screen ("stock") is kept, since that
is an ordinary word.

**Watch for:** two branches that each change feature search both regenerate the map; the second to merge reruns
`npm run help:app-map`. If the assistant's daily caps or the Ask BMS ticket stop the line often, raise them with a decision, not
silently. A help gap that
shows `_` often for the same question means a word worth adding to an article.
