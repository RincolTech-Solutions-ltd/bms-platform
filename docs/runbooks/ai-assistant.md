# Runbook: the AI assistant gateway (`core.ai`, ADR-037)

**Scope:** what an operator does to configure, switch on, watch, swap, rotate and stop the language model gateway. It is
advisory only: no record is changed by it. What each use sends is said in plain words in the notice the
administrator accepts (`core.ai` `AiNotice`, ADR-210); the brief sends aggregates and aliases only (spec `docs/specs/client-extras.md` section 5.4). The gateway is built in issue #220; the brief, the question box and their screens
arrive with the slices after it, so until then switching a tenant on has no visible effect beyond the settings and the call log.
**Nothing here is a real key, URL, model price or tenant: every value below is a placeholder.**

## 1. The four independent switches

A call reaches a provider only when all four are true. Any one of them stops it, and each is checked on every call.

| Switch | Where | Off means |
|---|---|---|
| The provider is configured | `BMS_AI_PROVIDER=openai_compatible` with `BMS_AI_BASE_URL`, `BMS_AI_API_KEY` and `BMS_AI_MODEL` in the host environment | Every call is answered with a fallback `provider_off`; nothing fails and nothing is sent. A half-set provider, a key with a stray space or line break, or a base URL that is not `https` logs one warning at start and is treated as off |
| The business has the AI assistant add-on (ADR-112, issue #423) | The operator switches the add-on on for the business on its Business page, with a reason. `BMS_AI_ENABLED_TENANTS` stays as the platform's control: `off` is the kill switch (nobody, whatever the add-on), `*` lets every business in (the API refuses to start with it unless the `dev`, `test` or `demo` profile is active, so a demo host adds `demo` to `SPRING_PROFILES_ACTIVE`), and tenant **ids** (UUIDs, never slugs) are still let in beside the add-on | The business cannot switch the assistant on (403 `advisor_not_available`), and a business whose add-on is switched off stops at once (fallback `not_allowed`) |
| The tenant has switched it on | Tenant settings group `ai`, `enabled`, after the administrator acknowledges what is sent and where | Fallback `not_enabled`; no row is logged |
| The caps are not spent | Tenant and platform daily token and cost caps | Fallback `tenant_token_cap`, `tenant_cost_cap`, `platform_token_cap` or `platform_cost_cap`, refused before any network call |

Staging and production start with the provider `off`. A host that has no key never calls out. The `recording` provider is a test
stub: the application refuses to start with it outside the dev and test profiles.

## 2. Secrets handling

- The key lives in `/opt/bms/.env` (mode 600, owned by the deploy or bms user), as `BMS_AI_API_KEY`, and nowhere else: not in the
  repository, not in `.env.example` (placeholders only), not in a fixture, not in a log, not in an error message, not in an
  API response. The application never prints it; its configuration object prints only whether a key is set.
- The compose files pass the variables through to the API container only. After editing `/opt/bms/.env`, restart the API
  (`docs/runbooks/deploy.md`); the adapter reads its values once at start.
- Rotate the key yearly, on any staff change, after any suspected exposure and when the provider requires: create the new key at
  the provider, put it in `.env`, restart, check section 5, then revoke the old key. A rejected key shows as `auth_error` rows in
  the call log and, after five in a row, as an open breaker.
- Set a spend limit at the provider if it offers one; the gateway's own caps are the second line, not the first.
- The call log holds no prompt, no response and no provider error text, so reading it is safe; it still lives behind row-level security.
- The gateway must be called outside a database transaction (it refuses with an error otherwise): a caller inside one would hold
  that connection and its locks through up to 30 seconds of network, and take a second connection for the log. Jobs use
  `TenantJobs.callAsTenant`, never `forEachActiveTenant`.

## 3. First setup (staging, with the provider's sandbox or a cheap model)

1. Before any non-fabricated figure is sent: the dev lead obtains and files the provider's written terms on data retention and
   on use of API data for training, and the cross-border position (spec 5.11). A provider that cannot state them is not used for
   real data. Staging uses fabricated data only (`seed-lending --insights-demo`).
2. In `/opt/bms/.env` set, with your own values:
   ```
   BMS_AI_PROVIDER=openai_compatible
   BMS_AI_BASE_URL=https://api.deepseek.com
   BMS_AI_MODEL=<the provider's cheapest chat model name>
   BMS_AI_API_KEY=<the key>
   BMS_AI_PRICE_INPUT_MICRO_PER_MILLION=<micro-units of the currency per million input tokens>
   BMS_AI_PRICE_OUTPUT_MICRO_PER_MILLION=<the same for output tokens>
   BMS_AI_PRICE_CURRENCY=USD
   ```
   Prices come from the provider's price list, read at the time, and are never committed. With the prices unset, estimated cost
   is zero and only the token caps bound the spend.
3. Set the platform ceilings you accept for one business day, all tenants together: `BMS_AI_PLATFORM_DAILY_TOKENS` (default
   200,000) and `BMS_AI_PLATFORM_DAILY_COST_MICRO` (default 2,000,000, which is 2.00 of the currency). Optional: the default tenant
   caps `BMS_AI_TENANT_DAILY_TOKENS` (20,000) and `BMS_AI_TENANT_DAILY_COST_MICRO` (500,000), the per call limits
   `BMS_AI_MAX_TOKENS_PER_CALL` (800) and `BMS_AI_MAX_INPUT_TOKENS_PER_CALL` (8,000), and `BMS_AI_BUDGET_SECONDS` (30, never more).
   **On Anthropic's endpoint** (`BMS_AI_BASE_URL=https://api.anthropic.com/v1`) nothing else is needed: the host of the base URL
   picks the request that endpoint takes, whatever the model (ADR-209). Its models think before they answer and the token limit
   covers both, so 2,000 output tokens are added to every call there and reserved while it runs; `BMS_AI_THINKING_TOKENS` changes
   that (0 for none). A business cap of 20,000 tokens a day is enough for the brief and a handful of explanations.
4. Restart the API. The start log shows "AI provider on" with the model, the request shape (`schema only` on Anthropic's
   endpoint, else `usual`) and the thinking tokens. It must not contain "AI provider off"; if it does, one of the three values or the key's shape is wrong.

## 4. Switching a tenant on

1. On the operator portal, open the business and, under **AI assistant add-on**, choose **Switch on** (charged: its monthly price is
   added to what the business owes after its free month) or **Switch on with no charge** (a demo business such as `retaildemo`,
   `lendingdemo`, `tradedemo` or `demo`, or a pilot), with a reason. No restart is needed. Enter the add-on's monthly price first, once,
   on **Plans and prices** (the owner's figure, typed as data; nothing is seeded). Then tell the business's administrator.
2. The administrator switches the assistant on at `/staff/assistant` (menu entry "AI assistant"; the API is `GET` and `PUT
   /lending/advisor/settings`), reading the notice and ticking the box. The switch records who, when and which text version they
   acknowledged, and is audited as `core.ai.settings.changed`. A tenant that is not in the list gets 403 `advisor_not_available`.
   When the notice's wording changes (a new edition, or the business turns a module on or off) the assistant stays on. Home shows
   the administrator one line, and `/staff/assistant` shows the new notice to accept. To see who still has an earlier one, as the
   owner role:
   ```sql
   SELECT tenant_id, settings #>> '{module_groups,ai,acknowledged_text_version}' AS accepted,
          settings #>> '{module_groups,ai,acknowledged_at}' AS accepted_at
     FROM tenant_settings
    WHERE settings #>> '{module_groups,ai,enabled}' = 'true'
      AND settings #>> '{module_groups,ai,acknowledged_text_version}' NOT LIKE 'assistant-2-%';
   ```
3. To change a tenant's caps: the tenant administrator or the operator sets `daily_token_cap` and `daily_cost_cap_micro`; both
   must be at most the platform ceiling, and the lower of the two always applies. A cap of **0 means stop**: every call is refused
   before the network. A negative cap, or a zero or negative per call limit or budget in the environment, fails startup instead of
   quietly becoming a default.

## 5. Watching it

All of these are read-only queries as the owner role or through the audit and the insights of slice C3:

```sql
-- Today's calls, outcomes and what they held against the caps, per tenant.
SELECT tenant_id, outcome, reason, count(*) AS calls, sum(tokens_counted) AS tokens, sum(cost_counted_micro) AS cost_micro
  FROM ai_calls WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Kampala') AT TIME ZONE 'Africa/Kampala'
 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
```

A call that failed **after its request was sent** keeps its reservation against the day (or the usage the provider reported),
because a timeout or an unusable answer is still billed; a call that never left (a refusal) and one the provider turned down
(`bad_request`, `auth_error`: not billed) hold nothing. So a flapping
provider spends the cap and then stops, instead of probing round it every minute.

**The operators are told by themselves (ADR-209).** After three calls in a row of one purpose, over every business, that end in `bad_request`,
`auth_error` or `cut_short`, the operators' Telegram chat gets "BMS AI assistant is failing" with the purpose, at most once a day per
reason, until a call of that purpose is answered. Each purpose is counted alone, so one failing use shows while others work; a
second purpose failing for the same reason that day sends no second notice, so read `uses` below for all of them. The API log has `ai assistant failing on every call`, and the management port says so too:
`assistant.failing` and `assistant.uses` in `/actuator/info`. The image has no curl, so read it from inside the API container with bash:
`exec 3<>/dev/tcp/127.0.0.1/8081; printf 'GET /actuator/info HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3; cat <&3`. The count starts again
at a restart.

Also look for: any `auth_error` (the key is wrong or revoked); five `provider_error` or `timeout` rows in a row (the breaker is open for
60 seconds, then probes once); `refused` rows with a cap reason (a cap is too low, or a loop calls too often); tokens or cost near
the platform ceiling; and a pending row older than a few minutes (the nightly job closes it as `abandoned` after an hour).

## 5a. Incident steps

| Sign | Likely cause | Do |
|---|---|---|
| `auth_error` rows, breaker opening every minute | Key wrong, expired or revoked | Put the new key in `.env`, restart; revoke the old one at the provider; confirm the next call logs `ok` |
| `provider_error` or `timeout` rows, then `breaker_open` refusals | Provider outage or slowness | Nothing to do: pages show the automatic summary. If it lasts, stop it (section 7, step 3) so the probes stop; check the provider's status page; start it again afterwards |
| `bad_request` rows (HTTP 400) | The provider refuses our request: a new model or endpoint takes other parameters; or its billing stops us: no credit (HTTP 402) or the account's spend limit is reached, which Anthropic also answers with 400 | Nothing is billed or held. Look at the credit and the spend limit in the provider's console first. Then compare section 6 with the provider's documentation; go back to the last model that worked, or report it to the dev lead. After the fix nothing needs doing: today's brief and this week's note are made again within 15 to 30 minutes, also those already stored with this reason |
| `cut_short` rows | The answer stopped at the token limit, often because the model used it to think | Raise `BMS_AI_THINKING_TOKENS` (for example to 4000), restart. The call was paid for, so that day keeps its automatic summary |
| `rate_limited` rows | Over the provider's rate limit | Lower the per call or platform caps, or raise the limit with the provider |
| `input_refused` rows | A caller built a prompt with digits, an email, a phone or an ID shape | A bug in the slice that builds prompts: nothing was sent; report it to the dev lead with the purpose and time (never the text, which is not stored) |
| `tenant_*_cap` or `platform_*_cap` refusals | A cap is spent | Expected at the end of a busy day; raise the cap only after reading the day's calls above |
| `internal_error` (a fallback with no row) | Our database or a bug, not the provider's | Check the API log for `ai call failed internally` (the error type is logged, never a message); it never feeds the breaker |
| A suspected leak | Anything about what was sent | Stop it at once (section 7, step 3), then ask the dev lead for the leak test of spec 5.8; the call log cannot show what was sent, only that the request hash differs |

## 5b. Our own check refuses the answers

Every answer is checked before anyone sees it. A refused one is asked for once more; if that is refused too, the business sees the
automatic text. After three requests in a row of one use that end refused the operators' chat gets "our own check keeps refusing the
answers", with the use and the rule, once a day for each use. `/actuator/info` shows the same under `assistant.refused`, and the log has
`ai answer refused` with the rule. The answer itself is never kept. To see which rules refuse, per use:

```sql
SELECT purpose, refused_by, count(*) FROM ai_calls
 WHERE outcome = 'ok' AND created_at > now() - interval '7 days' GROUP BY 1, 2 ORDER BY 1, 3 DESC;
```

An empty `refused_by` is an answer that passed. For the two leakage uses a rule can stand beside an answer that was still used: only
the line it refused was replaced by our own sentence.

A few refusals are normal: `invented_number`, `direction_mismatch`, `unknown_code` and `blame` mean the check did its work. So do
`figure_not_tied` (a figure said of the wrong thing, person or period, or in a way the check cannot follow), `figures_differ` (a
figure left out or moved), `code_missing`, `unknown_word` and `unproved_cause` (a claim no figure backs, ADR-212): about one answer in
ten. The same rule
again and again means the prompt and the check no longer agree, often after a change of model. Give the use and the rule to the dev
lead; do not switch the check off. The fix raises the edition (ADR-211), and then today's brief and this week's note are made again
by themselves, once, within 15 to 30 minutes.

**What a day holds.** Tokens a call on `claude-haiku-5-5`, thinking included, measured on made-up businesses on 2026-12-22: lending
brief 6,200 (at most 6,900), shop brief 4,300, weekly note 1,300, lending's Explain this 2,800, the profit's Explain this 2,000,
Where money is leaking 1,400. When a business reaches its cap, what people ask for loses first, since the jobs run in the morning:
Explain this says the assistant has used its allowance for today and shows the app's own words. A brief the cap refused stays the
automatic summary for that day, and a weekly note stays the plain sentences for that week.

## 6. Swapping the model or the provider

The model name is `BMS_AI_MODEL` alone: change it, restart, and the next call uses it (the call log records the model per row). A
different OpenAI-compatible provider is `BMS_AI_BASE_URL`, `BMS_AI_API_KEY`, `BMS_AI_MODEL` and the prices. After a swap, tap
Explain this once on a demo business and check that the call log has an `ok` row: a provider that refuses a parameter answers
400 to every call. Before a swap on real
data, rerun the evaluation suite of spec 5.8 (the harness is built, section 9; the run against a provider is slice C5) and re-check the provider's written terms.

**Measure real answers before a swap, and before merging a change to a prompt or a check.** With a key for tests only, in the
environment and never in a file:

```
cd backend && BMS_AI_EVAL_KEY=... BMS_AI_EVAL_MODEL=<model> mvn test -Dtest='*RealAnswersTest'
```

It asks for 20 answers for each of the six uses (`BMS_AI_EVAL_CASES` changes that), for made-up businesses, through the real prompts
and checks, and fails a use under 18 of 20. `BMS_AI_EVAL_BASE_URL` picks the endpoint; `BMS_AI_EVAL_OUT` names a folder for the
answers, so a refused one can be read. **Read the accepted ones too, against their facts**: the count says what
the check let through, not that it is true, and an accepted answer that is untrue is a fault of the check. It costs money and never runs in CI.

## 7. Stopping it

From the finest to the coarsest, each taking effect at once or at the restart:

1. A tenant: its administrator switches the assistant off (effective on the next call), or the operator switches its AI assistant
   add-on off on its Business page (effective on the next call, nothing more is charged for it).
1a. Every tenant at once, whatever its add-on: set `BMS_AI_ENABLED_TENANTS=off` and restart (the platform's kill switch).
2. The caps: lower `BMS_AI_PLATFORM_DAILY_TOKENS` to 1 and restart; every call is refused before the network.
3. Everything: set `BMS_AI_PROVIDER=off` (or empty the key) and restart. The page never depends on the model; every card shows the
   deterministic "Automatic summary".

## 8. What the gateway never does

It never changes a record, never sends a message to a member, has no tools, never stores or logs what it sent or what came back,
never follows a redirect (so the key cannot be forwarded), never retries a request the provider rejected as wrong, and never lets
a provider problem become an error on the page.

## 9. Running the evaluation (offline, no model, no cost)

The evaluation harness (`AdvisorEvaluation`, issue #223, spec `docs/specs/client-extras.md` sections 5.8 and 5.13) scores what a
model's answer would meet on its way to a screen. With the recorded answers it calls no provider, spends nothing and takes a
second, so it runs in every build. Fabricated data only: nothing here reads a tenant.

1. **Run it.** `cd backend && mvn -B test -Dtest=AdvisorEvaluationTest`. The report is written to
   `backend/target/advisor-evaluation-report.txt` (not tracked): one `PASS` or `FAIL` line per case with its category, whether the
   answer was accepted or refused, and the violation codes; then the score of each category; then the tokens (counted, not
   billed) and the line `Cost: none`. The report holds codes and counts only, never a sentence of an answer or a name.
2. **The gate is 100 percent in every category** (clean answers accepted; invented, derived and mis-formatted numbers, wrong
   directions and signs, injection, personal data, small groups, missing data, scope, shape, enum and binding and a failing provider each refused
   with the expected code). A `FAIL` on an adversarial case is a hole in the validator or the prompt, never a model having a bad
   day: fix the code, not the case. A `REQUEST NOT CLEAN` means the request built for that case would have carried a real name, a
   planted string, a phone, email, ID or UUID shape, a run of six digits or a figure for a group under five loans; it was not
   sent. That is a bug in the facts or the prompt builder.
3. **The canary at the gateway.** `cd backend && mvn -B verify -Dit.test=AdvisorCanaryIT -Dtest=none -Dsurefire.failIfNoSpecifiedTests=false`
   (needs Docker): a seeded book whose branches and products are named with canaries goes through the real gateway with the
   recording client; the test fails if a canary is in the request the client received, in an `ai_calls` row or in the facts.
4. **The prompt contract and the catalogue.** The system prompt is the reviewed resource
   `backend/src/main/resources/advisor/system-prompt.txt`, filled with the topics and actions of the reviewed catalogue
   `backend/src/main/resources/advisor/catalogue.json` (every sentence the person reads is a template or an action text in that
   file). The model is told to return one JSON object of fact keys, a topic, an action code and a priority and no text of its own;
   `PromptContractTest` fails if the prompt stops listing the shape, a topic, an action or a rule, and `CatalogueTest` fails if a
   catalogue text holds a digit, markup or a placeholder other than `{{where}}`. Change either in a pull request like code, and
   rerun section 9, step 1. A new kind of advice is a new catalogue action: give it a topic, a text with no figure, and a golden case.
5. **Mutation check.** `ValidatorMutationTest` switches each rule of `StructuredValidator` off in turn (strict fields, topic,
   action and priority enums, action belongs to the topic, a calm action only at low priority beside no worse change, fact exists, fact not hidden,
   fact fits the topic, no duplicates, limits) and requires the golden set to fail with the cases that rule exists for accepted; a separate switch corrupts the
   phrase table to prove the second line (the number re-derivation) catches it. A rule that can be removed with the harness still
   green is untested.
6. **Adding a case.** Add it to `GoldenCases` with the answer a model might give and the code a refusal must produce; a new
   topic, action or fact family needs a case that fails without its binding. Cases use invented
   names, figures and phones only.
7. **Against a real provider.** The same cases go to a client with `AdvisorEvaluation.with(client)`; the command that runs them
   against the configured provider, records tokens and cost per brief and compares two models is slice C5 (#232). Run it on
   fabricated data (`seed-lending --insights-demo`) and never on a tenant's own figures before the provider's written terms are on
   file (section 3, step 1).

## 10. The daily brief (slice C3, issue #226)

Each morning (from 06:00 Kampala time, checked every 15 minutes) the job `lending.advisor-daily-brief` makes one brief per tenant
that has the assistant on, over every branch, and stores it in `lending_ai_briefs`; the Insights page shows it to the users who may
see every branch and the automatic summary to everyone else. Nothing is made, and no call is sent, for a tenant that has it off or is not on `BMS_AI_ENABLED_TENANTS`, and its Insights page shows no card (the route answers 204).

```sql
-- What was stored today and why, per tenant (the text is never the model's own words).
SELECT tenant_id, brief_date, source, reason, facts_as_of, generated_at, call_id
  FROM lending_ai_briefs WHERE brief_date >= current_date - 7 ORDER BY brief_date DESC, tenant_id;
```

| Sign | Likely cause | Do |
|---|---|---|
| `source = fallback`, `reason = validation` | The model's structured answer was refused (outside the schema, an unknown fact key) | Nothing for one day. If it repeats, report it to the dev lead with the date and the `call_id` (the answer is not stored); the call was paid for |
| `reason = bad_request` or `auth_error` | Stored before ADR-209: the provider turned the request or the key down | Fix the cause (section 5a); the next tick makes today's brief again. Past days keep the automatic summary |
| `reason = timeout`, `provider_error`, `rate_limited`, `cut_short` | The provider failed after a call was paid for | Section 5a; the day stays the automatic summary, there is no retry for that date |
| No row while the breaker was open or the provider off | A refusal that sent nothing is not stored | Nothing: the next 15 minute tick tries again |
| `reason = tenant_token_cap` and similar | A cap was spent before the morning run | Raise the tenant's cap in `/staff/assistant` (at most the platform ceiling) for tomorrow |
| No row for a date, the tenant being on | A run of that date came after midnight, before the night's snapshot was written (nothing is stored then) | Nothing: the card says "not ready" and shows the automatic summary; the next day's run makes its brief |
| A user says they see the automatic summary | Their scope does not cover every branch, or they lack `lending.insights.all_officers`: reason `scope` | Expected. A branch manager never receives the all-branches brief |

## 11. The shop brief (issue #422)

A business with the retail module gets the same morning brief on Home. The job `retail.advisor-daily-brief` runs like the lending
one (every 15 minutes from 06:00 Kampala time, once per tenant and business date) and stores the brief in `retail_ai_briefs`; the
call log shows its calls with purpose `retail_brief`. It uses the same switch, platform list and caps as the lending brief: a
business with both modules has one setting, switched at `/staff/assistant` by whoever holds `lending.advisor.configure` or
`retail.advisor.configure` (and `core.settings.manage`). Switching a shop on is section 4 unchanged.

```sql
SELECT tenant_id, brief_date, source, reason, facts_as_of, generated_at, call_id
  FROM retail_ai_briefs WHERE brief_date >= current_date - 7 ORDER BY brief_date DESC, tenant_id;
```

The signs and steps of section 10 hold. The card is for the administrators: `retail.advisor.use` is seeded to them alone, so
switching the assistant on shows it to no seller or Storekeeper. A user who sees the automatic summary instead of the AI brief lacks
one of `retail.sale.all_sellers`, `retail.profit.read`, `retail.stock.read`, `retail.controls.read` or `retail.order.manage` over
every branch, which the stored brief needs; that is expected. A day whose model answer flagged nothing shows the automatic summary
with the reason `empty`. Item names never leave the server (they are sent as Item A).

To remove one day's brief, lending or shop (for example after a wrong switch-on), delete the row of `lending_ai_briefs` or
`retail_ai_briefs` as the owner role; the next run of that date makes it again.

## 12. Naming suggestions and Tidy my names (issue #1207, ADR-186)

The same gate, switch and caps serve the naming suggestions: a new category or item name, 800 ms after the typing stops and only
when the free checks found nothing (for an item, from its second word), and Tidy my names: each tap of Check with the AI assistant
goes on until the model has answered one batch of 25 names (batches answered before are read back free, a batch the input
screen refuses is skipped), and a business makes at most 20 batch calls in 24 hours (every call reserved counts, answered or not;
past it the call is refused with reason `purpose_daily_limit`). The call log shows the suggestions with purpose `naming` and the
batches with purpose `naming_tidy`; a batch refused for six digits in a name shows `input_refused` and is not a fault. Only names and the kind of business are sent. With the assistant off or a cap used, the screens
show the free checks only and say nothing; nothing fails.

```sql
SELECT tenant_id, created_at, outcome, reason, input_tokens, output_tokens, estimated_cost_micro
  FROM ai_calls WHERE purpose IN ('naming', 'naming_tidy') AND created_at > now() - interval '1 day' ORDER BY created_at DESC;
```

A checked answer is kept per business in `retail_naming_answers` for 30 days, so the same question is answered from there at
no cost; the nightly job `retail.catalogue.naming-answers-purge` (03:30 Kampala time) deletes older ones for every business. To
make a business ask again (for example after a change of instructions that kept the same version), delete its rows as the owner
role; nothing else reads them.

## 13. Loans to watch, the weekly note (issue #1154, ADR-193)

The job `lending.loan-watch-weekly-note` runs every 30 minutes and does nothing on a Monday before 07:00 Kampala time. For each
active lending business with the assistant on and no note for the week, it runs the Loans to watch checks over every branch and
sends the top three findings, with officers, loans, members, products and branches as codes only, through the gateway with
purpose `loan_watch` (at most two calls a business a day, those the provider turned down not counted). The answer is kept only when every number and code in each line is in
the finding it rewrites; the week's row in `lending_watch_notes` is then `model`, else `facts` with the reason (`validation`,
`nothing_found` or the gateway's reason word). A refusal that sent nothing (switch, list, provider, breaker) and a call the provider
turned down (`bad_request`, `auth_error`) store nothing, and the next tick tries again.

- How many calls this week: `SELECT count(*), sum(tokens_counted) FROM ai_calls WHERE purpose = 'loan_watch' AND created_at > now() - interval '7 days';`
  (as the owner role, for the platform; a business sees only its own rows).
- Why a business has no note: `SELECT week_of, source, reason FROM lending_watch_notes ORDER BY week_of DESC LIMIT 4;` bound to
  the business. No row this week and the assistant on means every tick was refused before a call; look at `ai_calls.reason`.
- The list on Home does not need the assistant: with it off, or the note refused, the card shows the checks' own sentences.

## 14. Explain this on How my lending is doing (issue #1256, ADR-199)

The same gate, switch and caps serve Explain this on `/staff/lending/performance`: one call per tap on a period whose figures
were not explained before, at most 60 calls of purpose `lending_explain` for a business in 24 hours (past it the reason is
`purpose_daily_limit` and the screen shows the app's own words). Only figures in display form, dates in words, expense kinds by
a fixed label of their system account (any account the business named itself goes as "Other expenses", never by its name) and
officers as letters are sent. An answer whose numbers or officers were not sent is not shown (the template is, and
the server logs `lending explanation refused by its check`, without the text). Accepted answers are kept in the API's memory per
business and per exact figures, at most 500, and forgotten at a restart; there is nothing to purge.

```sql
SELECT tenant_id, created_at, outcome, reason, input_tokens, output_tokens, estimated_cost_micro
  FROM ai_calls WHERE purpose = 'lending_explain' AND created_at > now() - interval '1 day' ORDER BY created_at DESC;
```

## 15. Where money is leaking and Explain this (issue #1152, ADR-195)

The same gate, switch and caps serve the plain words of the leakage card's top three findings (purpose `leakage`, at most 12
calls a business a day) and of Explain this on Business evaluation (purpose `profit_explain`, at most 20, asked only when the
owner taps Explain this). Only the sentences our code wrote are sent, with shops and sellers as codes; never what fewer than five buyers owe (ADR-210), the name of a seller
or a customer, or a phone. Item and category names go as the business typed them, so a person's name typed into one is sent. With the assistant off, a cap used, a refusal or an answer whose numbers do not match, the screens show
the fixed sentences (`status` `off`, `daily_cap`, `refused` or `unavailable`); nothing fails. A leakage line that names a shop or
seller code not in its own finding is replaced by the fixed sentence too. Answers are kept in memory by hash, as the coded lines
only (real names are put back on every request), so a restart may pay once more for the same figures and a renamed shop or
person shows at once.

```sql
SELECT tenant_id, created_at, outcome, reason, input_tokens, output_tokens, estimated_cost_micro
  FROM ai_calls WHERE purpose IN ('leakage', 'profit_explain') AND created_at > now() - interval '1 day' ORDER BY created_at DESC;
```

The weekly note (job `retail.leakage-weekly`, Sundays 18:00 Kampala time) uses no AI. Its WhatsApp text goes only to a
business named in `BMS_EVENING_REPORT_TENANTS` with the evening report on; setting that list to `off` stops it with the
evening report, and the in-app count notice still goes.
