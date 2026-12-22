# ADR-209: The AI request follows the endpoint, failures are announced, and a rejected summary is made again

## Status

Accepted (2026-12-22, issue #1363). Amends ADR-037 (the adapter's request, the call log's reservation of a rejected call, the
daily brief stored once) and ADR-193 decision 4 (the weekly note stored once). Ask BMS's providers (ADR-096) are unchanged.

Amended by ADR-215 (issue #1377): lending's morning brief makes no call, so only the shop's is made again.

## Context

The gateway of `core.ai` sent every provider the same request: `temperature` 0 and, for JSON, `response_format`
`json_object`. On Anthropic's OpenAI compatible endpoint with a current small model both are answered 400, so every brief,
explanation and weekly note failed with `bad_request`. Three things made it worse: the screens quietly show their automatic
text, so nobody was told; a `bad_request` was stored as the day's (or week's) final brief; and each one kept its reservation
against the daily caps.

From Anthropic's published documentation (read on 2026-12-22), for that endpoint:

- `response_format` takes only `json_schema` with `strict: true`; `json_object` and `text` are refused, on every model.
- `temperature` below 1 is refused on Claude 4.7 and later; leaving it out is accepted on every model.
- Thinking is on by default on Claude 5 and later. `max_tokens` covers the thinking and the answer together.
  `reasoning_effort` is ignored there, `thinking: adaptive` is refused, and the page does not list turning thinking off.
- Prompt caching is not supported there.
- The endpoint is described as mainly for testing and comparing models, not as a long-term production solution for most uses,
  though it is intended to stay functional without breaking changes.

## Decision

1. **The base URL decides the request, never the model name.** `BMS_AI_BASE_URL` on the host `api.anthropic.com` gets the
   schema-only request: no `temperature`, and `response_format` only as a strict `json_schema`. Every other base URL gets the
   request it always got. The rule belongs to the endpoint, so the next model needs no change and no list of models is kept.
   The factory Ask BMS uses cannot build the schema-only request; a test pins its body byte for byte.
2. **A schema per kind of answer, beside its prompt.** Each caller's request carries the JSON Schema of the answer its prompt
   already describes; only the schema-only endpoint is sent it. The alternative, no format at all and the existing checks, is
   accepted by the endpoint too, but one sentence or a code fence around the JSON would lose a paid brief for the day. The
   schema holds the shape only (no catalogue codes, no limits): the callers' strict validation is unchanged and still decides.
   A test holds each schema to the keywords and strictness the endpoint takes and to the shape in the prompt.
3. **Room to think.** `BMS_AI_THINKING_TOKENS` is added to each call's token limit after the per call cap, and is reserved
   against the daily caps like the rest; what was not used is given back when the call finishes. Unset, it is 2,000 on
   that endpoint and 0 anywhere else. The callers' own limits (300 to 700) stay the size of the answer.
4. **An answer cut short is not an answer.** `finish_reason` `length` is logged as failed with the reason `cut_short` and its
   real tokens, and the caller gets its fallback. An answer with no text is `bad_response` the same way. It was paid for, so the day or week it was for is settled.
5. **A rejected call costs nothing and settles nothing.** `bad_request` and `auth_error` mean that no answer was made and
   nothing was billed: the call holds nothing against the caps, does not use up a purpose's calls of the day, and no brief or
   note is stored for it, so the next run (15 or 30 minutes later) asks again.
6. **One stored as rejected before this is made again by the job.** Such a row no longer settles its day or week, and the
   insert replaces it. V191 gives the application UPDATE on the content columns of the three tables, with a trigger that
   allows it only while the stored reason is `bad_request` or `auth_error`. Only today's brief and this week's note are made
   again: past days keep the automatic summary, since the jobs only ever make the current one.
7. **The operators are told.** After three calls in a row of one purpose, over every business, that end in `bad_request`, `auth_error` or
   `cut_short`, one Telegram notice goes to the operators' chat through the outbox (`ai.provider_alert`), at most one a day
   per reason, until a call of that purpose is answered. Each purpose has its own count, so one failing use is noticed while
   others are answered. The notice holds a day, the purpose and a reason, and names billing as a possible cause. Each failure past the third is also an error in the API
   log, `/actuator/info` on the management port shows `assistant.failing` and the failing uses, and the start log names the model, the request shape
   and the thinking tokens. Readiness is not affected: the pages do not depend on the assistant.

**The larger option, not taken now: a native adapter.** A second `LlmClient` for Anthropic's own Messages API would let us turn
thinking off or set its effort, cache the fixed instructions, and read a refusal as such, on the endpoint meant for production.
It needs its own request, answer, error and usage mapping and a contract test, which is more than the repair of a feature that
is down. It fits behind the same port, with no change to a caller. Take it when the assistant stays on this provider for real
use, or when the thinking tokens or the time they take prove costly.

**Prompt caching: no.** The endpoint does not support it. It comes with the native adapter.

## Consequences

**Better:** the assistant works on both kinds of endpoint by configuration alone; the answer is JSON by construction; a fault of
ours is announced within three calls, costs nothing and heals by itself after the fix.

**Worse:** each caller keeps a schema beside its prompt; a call on that endpoint reserves 2,000 tokens more while it runs, so
a business very near its daily cap is refused a little earlier; thinking is billed as output; a rejected call is asked again
every run until it is fixed.

**Watch for:** `cut_short` or `timeout` rows (the 2,000 tokens and the 30 second budget come from the documentation, not from a
measurement: raise or lower `BMS_AI_THINKING_TOKENS`); the first call with a new schema, which the provider says is slower while
it prepares the schema; a proxy in front of that endpoint, whose host would get the usual request; the count of failures starts
again at a restart; the demo business queues no notice (ADR-163), so if it is the only one failing, only the log and the info
endpoint say so.
