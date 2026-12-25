# ADR-134: One days chooser and one date field

## Status

Accepted (issue #988, found by the owner on a real iPhone on staging on 30 Nov 2026: on Home, Sold, Last 30 days, Choose days
put From and To side by side and the empty To over From, "date picker still bogus.. i thought you have the same reusable
component"). Amends docs/ui-rules.md rule 22. No migration, no endpoint, no permission. Since ADR-230 (issue #1507) the PeriodPicker is
gone: the days button opens this sheet under More choices, on Insights and a supplier's statement too.

## Context

Issue #971 made the PeriodPicker's Choose the days sheet stack From above To, full width, and said every screen with a date
range draws that one component. It did not: the shop Home and a seller's own figures use a second picker, `RangePicker`
(issue #428), with its own form of two raw date inputs in a wrapping flex row, and insights, the payments reconciliation, the
supplier statement and price lists drew their own From and To pairs. iOS Safari draws a date input at an intrinsic width and
an empty one collapses, so in a row it slides under its neighbour. The iOS-only rules of #971 sat behind
`@supports (-webkit-touch-callout: none)` and only on the PeriodPicker's sheet.

Three ways were weighed:

- **Fix the Home form's CSS only.** Closes this report and leaves the next screen to draw a third picker. Refused.
- **Make every date input in the app block and full width from `forms.css`.** One rule, but it changes the layout of about
  thirty single date fields in rows and grids nobody measured. Refused for now; #989 moves them onto the component instead.
- **One component, guarded.** Chosen.

## Decision

1. **One days chooser.** `DaysSheet` (`app/ui/DaysSheet.tsx`) is the kit Sheet "Choose the days": From above To, Show these
   days last, the days a draft until it is pressed, the reason in plain words when they cannot be used. The PeriodPicker's
   Custom and the Home `RangePicker`'s Choose days both open it. The RangePicker keeps its own chips and `RangeChoice` values;
   its days are checked by `range-state.ts`'s `customProblem`, which now hands the PeriodPicker's `customProblem` the 366-day limit
   and today, so the sheet and a stored choice read back use one check and one wording.
2. **One date field.** `DateField` (`app/ui/DateField.tsx`) draws the only raw `<input type="date">`; `DateRangeFields` is From
   above To at every width; each field keeps only the limits its screen gives (`fromMin`, `fromMax`, `toMin`, `toMax`), and
   `linked` adds From at or before To, as the days sheet and insights always had, so a converted screen gains no browser limit
   that would stop its own words from showing. In every browser, not behind an iOS test, the field is `display: block`, `width: 100%`,
   `min-width: 0`, `max-width: 100%`, at least 48px tall, `box-sizing: border-box`, with `appearance: none`; an empty field says
   "No day chosen" beside its label, since iOS shows nothing in an empty plain date input.
   *Amended by issue #1507:* in a form the field is one row, its name and the day in words (Today, Yesterday, Tomorrow, else
   24 Dec 2026), on a phone and on a laptop, with the date input unseen over the whole row. It was the phone's look of the money
   forms since #1407; a laptop still showed 12/24/2026, in the order of the browser and not of the shop. One tap opens the
   calendar of the phone or the browser, as before: a list of days in our own sheet first was refused, since any day but today
   or yesterday would take two more taps. A day that cannot be changed is a plain line with no arrow.
3. **Guarded.** The design guard fails on a raw date input, or `type="date"` on `Field` or `TextField`, outside `DateField.tsx`,
   and on any `rc-custom` left; it also reads `type: 'date'` as an object key. Its allow-list names only the single date
   fields #989 converts, each with how many it may still draw and why, so a new raw field in one of those files fails too.
4. **Measured.** `layout/home-range.layout.test.ts` (Chromium) and `home-range.webkit.layout.test.ts` (WebKit as an iPhone 13,
   in CI) open the real Home at 360, 390 and 412px: From and To each the full width of the sheet, stacked, 48px, 8px apart,
   nothing past the screen, and an empty To clear of From.

## Consequences

**Better:** a fix to choosing days reaches every screen at once, and the guard stops a third picker. The iOS-safe rules
apply in every engine, so the WebKit and Chromium checks measure what an iPhone gets instead of injecting it.

**Worse:** the date fields lose the native look on desktop browsers too (still the bordered 48px box; Chromium still draws
its calendar button and opens its picker, which `home-range.layout.test.ts` checks);
insights shows From and To stacked on a laptop as well. The single date fields kept the native field until #989, closed with #1507: the guard has no exception left.

**Watch for:** neither engine in CI draws the native iOS control; the check on a real iPhone (#984) stays with the owner.
