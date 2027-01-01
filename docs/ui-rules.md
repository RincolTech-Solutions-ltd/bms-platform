# UI house rules

These are the rules every screen of the app follows (issue #508). They exist because the app was trialled with shop owners
who said it looked generated and did not feel smooth. The aim is the calm, quick feel of a good payments app. The tokens
that carry them live in `frontend/src/app/theme.css`; `frontend/src/app/ui/design-guard.test.ts` checks the ones a test can
check. The fuller design system is `docs/ui/design-system.md`.

The component kit (issue #520) carries these rules: `Segmented`, `Stepper`, `Field`, `MoneyInput`, `ListRow` and `Card`,
`Sheet`, `EmptyState`, `EmptyChoice` (issue #619), `Skeleton` and `SuccessScreen` in `frontend/src/app/ui`, styled in `kit.css` and shown together on
`/staff/kit` (administrators only). A new screen is built from them. Dialogs and sheets use `@radix-ui/react-dialog`
(the kit's `Sheet`), the pick-one control uses `@radix-ui/react-toggle-group` (`Segmented`), and a searchable list that opens
under its field on a wider screen uses `@radix-ui/react-popover` (the category picker, issue #578), all styled only with our
token CSS: no shadcn, no Tailwind. The sheet keeps live regions audible, closes by a swipe only on touch, and gives focus
back to what opened it.

## Look

1. No coloured stripe on any edge of a card, alert, toast or tile.
2. No purple or indigo default, no gradients on text, buttons or backgrounds, no glow, no glassmorphism.
3. No emoji as icons. One icon set (`frontend/src/components/icons.tsx`) at one stroke weight, and icons only where they add meaning.
4. At most 2 shadow levels. Corners say what a box is (issue #1521), through four tokens of `theme.css` and nothing else:
   - `--radius-control`: a button, a one-line field, a select, a chip, a tag, a count, a segmented control and its chosen part,
     a menu button, the active menu item. On one line it is a pill, and a 48px square button is a circle. The token is half of
     56px, the tallest one-line control, so words that wrap to more lines never make a tall pill.
   - `--radius-container` (20px): a card, a folded row's box, a choice row, an alert, a box for many lines of text, a menu, a picker.
   - `--radius-sheet` (24px): a sheet or a dialog.
   - `--radius-plain` (8px): what is no control and no card, such as a table, a picture, a logo or the receipt on screen, and
     the shop's name in the phone's top bar, whose words start at the very edge.
   A full width row of a list is square inside its rounded box; a list of figures with no box round it rounds its two ends. A button inside a box (Scan, the camera, Clear) shares the
   outline of the box, and the focus ring goes round the whole box. A list of cards has no frame of its own round them.
5. Content is left aligned. Only empty states and success states are centred.

## Actions

6. One primary action per screen, in one place (ADR-229): the kit's `ActionBar`, held to the bottom of the screen on a phone and on a
   laptop, on a short page and a long one. It is one blue button that says what it does, with the amount on it when it records money
   (`ActionWords`). Beside it stands at most Cancel or one other thing to do with the same work, plain and before it. No round +, no blue
   button at the top of a list, and one bar on a page at a time. A sheet, a card that saves on its own (settings) and the page that says a
   record is saved keep their buttons in themselves. A main button that has just taken the place of another takes no press for 600 ms, so two
   quick taps never do two things; the bar does it by itself, and a page that changes what the button does but not its words gives the bar a
   new `step`. The buttons that answer a question opened in the page stand in `<Answers>`, which waits the same way (ADR-229 point 8). `layout/amounts-whole.layout.test.ts` measures it at 390, 1366 and 1920px. It never looks off because of its fields: while they are not yet
   right the form passes `notReady`, the button stays enabled, sends nothing, and a press takes the person to the first missing
   field (issue #526). `disabled` stays for a block that is not about the fields.
7. Writes are optimistic, with Undo.

## Money and type

8. Every amount uses tabular figures (`font-variant-numeric: tabular-nums`) and goes through one money formatter
   (`formatMinor`, `money()` on the retail screens). UGX shows no decimals. The key amount on a screen is large: 40 to 56px,
   semibold, with its label small above it: the kit's `KeyFigure`. Tabular figures are set once on the body. Dates read
   "23 Oct 2026" through the one formatter, `showDate`; without the year `showDayMonth`, and a moment "23 Oct 2026, 14:05" through
   `showWhen` (`src/api/business-day.ts`). Never a month from the browser's own words, which say "Sept" (issue #1683).
   A text the server writes uses `Locale.ENGLISH`, never `Locale.UK` or none (issue #1699), and puts a day in with
   `DayWords` (`kernel`), never a `LocalDate` joined on as it is. A person never reads 2026-12-29 (issue #1774); that form is for a
   machine: an input's value, the API, a file name, a CSV cell, an audit entry. `components/dates-guard.test.ts` reads every screen
   and fails on a date of the API put in it, beside its label or in a sentence without a formatter, but cannot see a sentence the server wrote; where the text is in words already,
   `// date-ok:` with the reason says so.
9. At most 4 text sizes plus 1 display size, and 2 weights.

## Forms

10. Every input has a visible label. Validation runs on blur, not on every key, and the error shows under the field with an
    icon. A required field shows `Label *`: the asterisk is red and `aria-hidden`, and the control keeps
    `aria-required="true"`. A form with a required field starts with the line "Fields marked * are needed." A form where
    most fields are required may mark the few optional ones "(optional)" instead, never both styles on one form. The
    asterisk is the one allowed use of red on a normal screen. The send button stays enabled and takes the person to the
    first missing field. The kit's `Field` does all of this, and the lending forms (`form-fields.tsx`) follow it.
    Typing again in a field already flagged never swaps its words on each key: the line keeps what was wrong at the last
    leave or send, goes as soon as the value is right, and a value that goes wrong again while being typed is said at the
    next leave or send (issue #1153: Name your shop, Amount received). An error that is not a `Field` follows the same rule
    through `useLateWords` (`app/ui/late-words.ts`, issue #1783): its words wait only while the person is typing in the very box they are
    about, and are said when the box is left, on Enter, or on a press of a button. Everything else is said at once: a scan, plus and minus, a
    change made elsewhere, another box's problem: a date or a branch, chosen and not typed, is `NO_BOX`. A press anywhere on the page holds the
    words until its click, so what is pressed never moves from under the finger or the mouse (`app/ui/save-press.ts`, issue #1795). Words name
    the one thing that is wrong ("Type the selling price", or "Check the quantity" where what is typed cannot be used), and two only when both are. Words said before go as soon as they are not what is wrong any more. The red edge
    (`aria-invalid`) comes with the words; `data-needed` is on the wrong box from the start, so the first press of Save goes to it. The send
    button is `notReady`, never `disabled`: Enter does nothing at all in a form whose button is off.
    Buy stock's "Enter a quantity for at least one branch." shows once a line typed in is left or Save is pressed, never the
    moment the line is added nor for a line only passed by, so Add an item under it never moves (issue #1203). A press of
    Save still leads to the line in the same click: its first quantity box is `data-needed` while the line is held, and
    marked invalid and described by the flag once it shows. A `Field` already flagged is marked invalid as soon as its value
    goes wrong again, so Save finds it too, while its words wait for the leave or the send. A sheet that closes as another opens leaves the focus in the new one, so its empty field
    is never "left" before it is typed in (`Sheet`, the Add a category sheet).
    A field a person settles last stands last, right before the send button, and says it is missing only once the button is
    pressed: Buy stock's Supplier comes after the items, how it is paid and the total, and a press of Save with none chosen shows
    "Choose the supplier." under it and scrolls to it (issue #1045, ADR-084 decision 7). The form gives the field its error
    only once the send button is pressed (or Enter sends it), never on leaving it, and clears that state after a save, so the
    items are entered with no message about the supplier.
11. Amounts open the numeric keypad (`inputmode="numeric"`), quantities use steppers, and a choice of 2 to 5 options is a
    segmented control. How money is paid is always `HowPaid` (`app/ui/HowPaid.tsx`, issue #1507, ADR-231): "How is it paid?" and the ways in one
    row, wherever money comes in or goes out; never a select or a list of radios. A form gives its own ways, and its own words only
    where the question is another one (money paid back, which pocket it leaves). The design guard refuses a select of ways to pay.
12. Touch targets are at least 48 by 48px. On a phone two targets stand at least 8px apart (`--tap-gap`) and the screen's main
    action is in the `ActionBar` at the bottom, full width when alone, taking the width that is left beside another button; these rules hold in the app's phone layout, under 720px, which holds the
    phone of issue #825 (up to 600px). On a laptop (from 1024px) a button is as wide as its label, never wider than
    `--button-max` (320px; a main button with an amount on it 30rem), the main action at least `--button-min-wide` (160px) and at the right edge of the page in its bar, a secondary
    action right under it at the right (Clear on the forms of rule 66 is the last folded row instead), any other block button at its start, still 48px tall
    for a touch laptop (issue #825). Under 720px the two buttons of a question at the end of a card
    (`.ln-actions` with its main button: Change it, Take UGX 1,300,000 and send the renewal) each take a row, the main one last, never equal
    halves: no word of a button runs out of it (issue #1774, `layout/answer-buttons.layout.test.ts`). The gap rules hold under 720px and the width rules from 1024px; at every width a button
    is at least 48px wide, the shop chart ranges and a search's Clear are 48px, and the buttons of a bar or sheet keep the
    order below (the primary last), so between 720 and 1023px those change while the sizes of the laptop do not. The ActionBar and a sheet's buttons stand
    together at the right in the order of the page, never reversed, so what is seen matches the Tab order, and the primary
    comes last in the markup, so it stands at the far right on a laptop and nearest the thumb on a phone. The staff top bar keeps 8px between its targets at every
    width; below 412px it takes two lines in the order of the page (the menu and the names, then the icon buttons at the
    right), so the business and branch names keep the minimum of #605. A bar the page scrolls under (the top bar, the bottom
    tabs, a stuck ActionBar) keeps its targets 8px inside every edge that faces the page. The 320px cap is for an action
    (submit, cancel, a link); a field's own trigger (the category picker's button, the shared data picker's `ItemCombobox`
    button, issue #1030) is a field, not an action, and keeps the width of its field like a select or an input would
    (`layout/buttons.layout.test.ts`'s exemption list, which names each one so a reviewer sees it move, not a general escape).
    The days button beside a title (rule 22) and the icon buttons after it are 48px and 8px apart, under the title when they have no room
    beside it, and its Choose the days sheet stacks From above To, each the full width of the sheet (issue #971);
    `layout/period-picker.layout.test.ts` measures them from 320 to 1920px. That sheet is the one days chooser, `DaysSheet`, which the shop Home's `RangePicker` opens too
    (issue #988, ADR-134); `layout/home-range.layout.test.ts` measures it there, an empty To included, in Chromium and WebKit.
    `layout/buttons.layout.test.ts` measures the daily screens at 412 by 900 and 1366 by 800, and the design guard lists every
    class named as a tap target (`.btn-*`, `.chip`, `.pill`, `*-btn`, `*-button`, `*-chip`, `*-pill`, `*-clear`, `*-close`,
    `*-toggle`). A name that opens its record (`.figure-link`, issue #336) is 48px tall where it stands alone: the first thing in
    a table cell or head (an item line, a Facts value, a branch column), a section heading, or on a line of its own
    (`.target-line`: the From and To of a stock move, the name on a shop card). Inside a sentence, such as a hint line, it
    keeps the height of its text, as WCAG 2.5.8 allows for a target in a line of text. No target is widened by an invisible `::before` or `::after` box (the
    design guard fails one).

## Motion

13. Motion lasts 100 to 250ms and eases out with `cubic-bezier(0.2, 0, 0, 1)`. Only `transform` and `opacity` animate.
    `prefers-reduced-motion` is respected. No bounce. The design guard scans every stylesheet under `frontend/src` and fails a
    `transition` or `@keyframes` that animates anything but `transform` and `opacity`, a transition that names no property
    (so animates all), and `ease-in` or `ease-in-out`. Its short exception list names each colour or background fade with
    its reason: a field's and a link card's edge, and the skeleton shimmer (a button's fill changes at once since issue #682). So the tour spotlight
    glides by `transform`, the side menu folds without animating its width, and shadows and focus rings change at once.
    The one longer motion is the sale-complete check, drawn in 400ms (issue #520), still by `transform` only. A skeleton may
    shimmer for 1.2s as the existing one in `feedback.css` does (accepted, 24 Oct 2026), since the global reduced-motion
    block stops it; the kit's own Skeleton is still grey rows. `frontend/src/app/ui/kit.css` also stops each of its
    animations under reduced motion. No dot or badge pulses or blinks to catch the eye; a loop that fades may only show work in
    progress. The one exception, which the owner asked for (issue #603), is the New badge of a new feature (`.new-blink`): it
    blinks by opacity for at most five seconds per page load (the clock starts with the first badge drawn; a badge drawn again
    later, as when the drawer opens again, blinks only for what is left), then stands still until the person opens the
    feature, and it never blinks under reduced motion. Five seconds keeps it inside WCAG 2.2.2, which asks for a way to pause
    only a blink that runs longer. The design guard holds this with a plain token ban: `infinite` (shorthand, longhand or
    `-webkit-`), a bare count above one or an iteration-count longhand that is not a plain number up to one (issue #605) and any `var()` but the motion tokens in an animation value fail outside
    the named work-in-progress loops (the busy button while it writes, spinners, the skeleton shimmer, the loading mark, the
    sync dot while sending) and `.new-blink`; every `.new-blink` rule must run
    `rt-new-blink` five times; and code may not set an animation (an imported value as a style key included) or loop one with
    `Infinity` or `Number.POSITIVE_INFINITY`.

## Feedback

14. A page load shows a skeleton, and nothing at all for under 1 second. A start-up still blocked by the network 8 seconds after the app was
    opened, or later after 6 seconds with no sign of life from the server, turns patient but finite, never later than 8 seconds behind the loader (issues #1032 and #1587, ADR-146): the loading screen's label changes from "Loading" to plain
    words saying what it is doing, "No internet. Opening what is saved on this phone.", never an unbroken spinner, and the app then opens what is saved on this phone
    rather than wait any longer. It goes
    back to "Loading" as soon as what was blocking it clears, so a later, different block starts its silence anew
    (`usePatientLabel`, `frontend/src/areas/staff/route.tsx`).
15. Toasts are dark and neutral, at the bottom (at the top instead while the bottom place would cover the field being typed
    in, such as the quantity box an "Added ..., type how many" toast asks for, and the top would not, issue #1203), with an icon, for 4 seconds (8 with an Undo; the owner's ask in issue #824), with at most one action.
    Beside a message of more than 20 letters the words keep at least 176 px; where the button does not fit beside that, it stands on a line of its own under them,
    at the end, and its own words never wrap (issue #1695). A long message wraps inside the screen's margins and never runs past its edges, nor past `--page-line` on a laptop:
    a rule for the width of a page's text must leave `.toast` out (issue #1783, `layout/phone-faults.layout.test.ts`). An error is never
    a blocking dialog. Sign-in and the invitation page say an error in an error toast as well as in their error line (issue
    #122); the line stays on the page and is the one read out, so that toast is silent and carries no button. The toast shows
    only while the line does, so the next attempt and the step after it never keep an old error, and a second failure
    replaces it.
    The one exception that stays: a save that failed after its form left the screen (rule 72) is a notice at the top with Close, which no
    toast hides; of several the newest shows, with "2 more".
    Every toast names its tone: the check of `success` only where a write succeeded, `info` for a refusal (an item already on
    the sale) or a change that waits for approval, `error` for a failure. `show()` has no default tone.
    Every successful save, sale, add, edit, delete, move, purchase and payment in the staff area says so in a success toast
    of a few plain words, because most people read very little (issue #682): the screen's own `show(text, 'success')`, or
    the words in the mutation's `meta: { success }` (or `sayDone` for a write by hand) that the app's one `DoneToast` says,
    with Undo where `meta.undo` can take it back. Success is never said twice in a toast and a success note: a screen that
    already shows a success note keeps that and is exempt; where the page itself then shows the new state (a purchase order that says Sent and
    offers Receive goods) the toast alone says it, read out, with no box over it (issue #1795). A success screen that replaces the form is not exempt (issue
    #824): it still says it in a toast, and its write carries `// success-screen: <what replaces the form>`. A save that
    waits for approval raises no success toast. The success toast guard in `busy-guard.test.ts` fails a write that says
    nothing, unless `// toast-exempt: <kind>: <reason>` sits above it, the kind one of `saves nothing`, `waits for
    approval`, `said elsewhere` or `success note`, and never takes a success screen as that reason.
    The words say what happened and to what, from what the screen already has, money through the money formatter
    (issue #836): 'Category Transport added', 'Expense of UGX 20,000 saved', 'Sale deleted, stock put back'. The same guard
    refuses a toast of one word, or only Saved, Done, Success or OK.
    A press shows at once: every button, tile, link card and row sinks to `--press-scale` and dims to `--press-opacity`,
    by transform and opacity only, in `--motion-fast` (100 to 160ms); under reduced motion it only dims. A busy button
    is the `BusyButton` (rule 6 of the design system) and a disabled one is flat grey, never only faded.
16. Status colours are only for real status. An information note is neutral grey with the info icon, never a lavender or brand
    tint.

## Words

17. Copy is plain and concrete. No dashes.
18. Words come from the glossary, `frontend/src/app/glossary.ts` (issue #547, D24): Buy stock (a record of it is a
    purchase), Count stock (a stock count), Difference, Lost or damaged stock, Customers who owe, Counted in for the
    smallest unit of an item, and Cartons and boxes. `glossary.test.ts` reads the source strings of the
    frontend (string and template literals, and all JSX text) and every tour and menu hint, and fails on a banned word
    (SKU, variance, shrinkage, UOM, restock, in any case) or a retired label (stock-take, credit buyer, pack size). It
    reads source, not the rendered page: words built at run time and the backend's refusals are not checked by it, so a
    new backend message a person reads is worded from this list by hand. Routes, API fields, permission names and error codes
    keep their old names; only words a person sees change. A tour whose words change takes a new version.

## Shell and navigation (issue #526)

19. The staff area has one 56px top bar. On a laptop it holds the way back and the breadcrumbs, Search, Refresh, the one help button
    (How do I...?) and one menu for who is signed in, the theme and signing out; the business and the shop in use, which switches shop,
    are at the top of the side menu, the name on two lines when it is long, cut in its middle when it is longer, with its code always whole (issue #1505, rule 67). On a phone
    the business and the shop are the bar's title, which switches shop: with several shops the code always shows whole, on a small line of
    its own when the name leaves no room, and only the name is cut (issue #1526). Help is in the one menu. Refresh is
    named Refresh, its icon alone on a phone (issue #631). The menu holds
    Sign out and Sign out everywhere (issue #647, on every screen size, after a question in the kit's Sheet). The Online dot shows only when it has news (offline,
    sending, sales waiting), and always for a manager, whose sheet settles other phones' sales; below 430px wide the controls
    sit closer, the Online dot is the dot and the number waiting alone in every state (its name keeps the words, "Offline, 3
    waiting to sync"), or a warning icon and how many need attention while an entry failed (issue #1762), and Ask is its icon alone; with Refresh in the bar the controls touch, each exactly a 48px target (issue #631), so the business and the branch keep their first word and the start of the
    second (issue #605; at a phone's double text size, their first two letters). An offline banner sits under the bar while the device has no network. The Powered-by footer
    shows only on More and the settings pages, and the page colour fills the viewport. Beside the sidebar a small window has less room: below 1250px
    the bar leaves out how old the figures are, and below 1100px its controls are icons with their names kept. The breadcrumbs get what is
    left: the whole trail, or the page above and this page, or in the narrowest window the page above alone, each name whole or cut with an ellipsis. On a phone, every page has the one-row bar of rule 52
    instead (issue #1412), except while two-step set-up blocks the page.
20. A phone shows one crumb, a back chevron and "Back to" the parent, with no slash, only where the header has no back arrow
    (Home; issue #1075: the arrow is the one Back elsewhere, rule 45); a screen never adds a second Back to
    link under its title, nor a "Branch: X" line or a shop label of its own, since the top of the side menu (`MenuShop`) names the
    branch on a laptop and the bar (`BranchTitle`) on a phone (issue #1505, rule 67): a write screen records at exactly that
    branch or asks for one (`useSingleBranch`, `useStockingBranch`, held by `branch-scope.test.tsx`).
21. An empty list, a "nothing in this range" and a no-access state are one plain line with at most one action, with no
    border or box. The no-access line (`NoAccess`) says who can give access and links Home. One part of a page that the person may not
    read, or that this business does not have, is left out (`partLeftOut`, `retail/ui.tsx`), never a red box (issue #1774).
22. The days a page opens on are `lastDays(n)` (`api/retail.ts`, issue #1438): today and the n - 1 days before it, as the server, the exports
    and the PDF count them; never `daysBefore(today, n)`. The days of a list or a report are the one days button, on a phone and on a laptop
    (issue #1507, ADR-230): `PeriodButton` beside the title, or beside the one part they are for; `PageDays` for a list further down the page. It
    says the days in words and never Custom. There is one sheet for two dates (issue #988, ADR-134): More choices of the days button, and Choose days
    of the shop Home's `RangePicker`, open the same `DaysSheet`
    (From above To, each the full width, 48px tall, 8px apart, Show these days). A From and To typed on a screen is
    `DateRangeFields`, stacked at every width, and every other day is `DateField` (`app/ui/DateField.tsx`), which in a form is
    one row the full width of its column, at least 48px (issues #989 and #1507): the name at the left, the day in words at the right (Today,
    Yesterday, Tomorrow by the shop's day, else 24 Dec 2026, or No day chosen; `dayWords`), on a phone and on a laptop, so a day never reads
    in the browser's own order. One tap anywhere on the row opens the calendar; a day that cannot be changed has no arrow. `Field day` and
    `TextField type="day"` are the same row with a form's own errors. A raw `<input type="date">`, or `type="date"` on `Field` or
    `TextField`, is refused by the design guard outside `DateField.tsx`, with no exception.
    Never autofocus a native date input (issue #1249): iOS opens its calendar over the screen the moment one is focused and
    hides the labels. The days sheet opens on its quick choices (Today, Yesterday, Last 7 days, This month, Last month,
    This year; one tap fills both days), From and To show their day in words under their labels and open the calendar only
    when tapped, and From after To is said under From on leave or on Show these days, never on each change. A mouse or
    trackpad click on the box opens the calendar by `showPicker`, since desktop Chrome and Edge open it only from an icon the
    box hides; a half typed day keeps the last whole day on the box. Only the first quick choice that matches the days shows
    as pressed.
23. A related screen is a row with a chevron (`link-row`, `ScreenLink`) or a tile; an action is a button; a figure that opens
    the rows behind it is link coloured with a chevron. No navigation is an underlined word.
24. A help text is one line (`Hint`); the rest is behind its info button or in Help. A warning or a consequence that changes
    what the person does next is never cut (`Hint full`, or a `Note`).

## Empty lists on a form (issue #619)

25. A list a form needs is never a dead end. When a select or picker has no options it is the kit's `EmptyChoice`: the
    field's label, one plain line saying what is missing ("No units yet."), and one way to fill it. Where the list is made of
    names (units, categories, suppliers, customer groups, cash parties) the button adds one right there, by its name, and
    chooses it (`AddByName`); otherwise it opens the screen that adds one with `?back=` the form, and that screen comes back
    once it is added (`useComeBack`). Someone who may not add one reads who can ("Ask the owner to add a unit first."). Never
    only a "Choose a unit" with nothing under it, and never shown while the list is still loading. A list not known yet says so
    (issue #1584, FR-UXN-40): "Loading your units", with no add and no choice but the records added on this phone, which stay choosable beside the words; with no internet, "No
    internet, so your units cannot be loaded yet. Nothing is deleted." with Try again. A list the phone already holds stays in use
    when reading it again fails. Pass `loading` as "never read" (`data === undefined`, never
    "and not failed") and `load` as the read itself, or a part of the list looks like all of it. A needed field's way to add
    is where Save takes the person (`data-needed`, read by `focusFirstMissing`). Counted in on both item forms always offers
    Add a new unit (`UnitPicker`). An info toast never hides an error toast still showing: it is said after it. The design
    guard fails a `<select>` of a list read at run time that has no `EmptyChoice` near it and no `empty:` comment saying why it
    is never empty (a filter with its "All", a select drawn only when it has choices). The help article is
    `frontend/src/help/articles/empty-list.md`.

## Add it in place (issue #688)

26. Every picker that chooses a record ends its list with "+ Add a <thing>" for whoever may add one (the permission of the
    full add screen; hidden from anyone else). It opens a small Sheet over the form with only the fields that record needs; on
    save the record is chosen and the person is back on the same form with everything typed still there, and on cancel
    nothing is lost. Nothing navigates away. It is one component, `PickerWithAdd` (a select) or its hook `useAddInPlace` (a
    picker that draws its own list, as the category picker does), in `frontend/src/app/ui/PickerWithAdd.tsx`. The design
    guard fails a record picker built without it unless the guard lists it as exempt with a reason.
    An answer chooses only while the sheet that sent it is open (issue #1771). After that the record is only in the list, the
    form keeps what was chosen or typed since, and the app says "... is now in your suppliers, but not chosen here.", or "... is
    saved on this phone, but not chosen here." when the network went. It says nothing when that very record was chosen
    meanwhile, and leaves "but not chosen here" out once the form has gone. `done` answers which of these it is (`Outcome`,
    worded by `lateWords`), and a name whose record was made does not open the sheet again after a sign-in. A form that adds a row by its name with no sheet (`AddByName`) is told the same by `onAdded`'s `open`.
    Since ADR-138 a record picker is drawn by the shared `ItemCombobox` (rule 27), and the add row moves with it: the same
    "+ Add a <thing>" through `useAddInPlace`, so the add sheet and its permission rule are unchanged. This guard keeps failing
    a hand-built select of records until the last one is converted; a picker that is not a select is not its business.
    A name typed in the add sheet that matches a record switched off (case blind, trimmed) is never refused as "already in
    the app" while the picker cannot show it: the sheet says it is in the list but switched off and, for whoever may manage
    that list, offers "Switch on and choose", which switches the same record back on and chooses it; anyone else is told who
    can (ADR-147, issue #1039, the cash party picker; ADR-118 decision 3 is the expense item's own form of this rule).
27. A drop-down that chooses from data (items, categories, suppliers, customers, branches, units, products, people) is the shared
    picker, `ItemCombobox` (ADR-138), as a form field `DataPicker`: on open it shows every entry A to Z (name, case blind), typing filters, full screen on a
    phone. A short list the code fixes (a payment method, a status, a month) stays a segmented control or a plain select. The
    design guard fails a new `<select>` over a run-time list, a `<datalist>`, a `SelectField` over a run-time list or a
    hand-built `role="combobox"`; the screens that had one are in `PICKER_ALLOWLIST` with their area, and the list only shrinks
    (`docs/specs/picker-audit.md`).
    A required picker counts as filled for rule 10 once a value is chosen (its button carries the value), so Save goes to the
    first field still empty, never back to a picker already chosen (issue #1049, Buy stock's Supplier).
    A required record field with the add row is `DataPickerWithAdd` (`frontend/src/app/ui/PickerWithAdd.tsx`, issue #1095):
    `DataPicker` with `useAddInPlace` and the kit's `EmptyChoice` for no records or a list that could not be read, so a field
    #1008 converts reuses it rather than a copy. A chosen value the list no longer holds says so in plain words
    ("Supplier no longer listed", `DataPicker`'s `missing`), never the raw id.
28. (ADR-139) A row that stands for everything inside a group (an "All" row above the rows it opens onto, a total above a
    list) shows the group's own figures as the server summed them, never a sum recomputed from the rows loaded so far: the
    two would disagree while only part of a paged list is loaded. It opens and closes through the same shared state as the
    rows beside it, not state of its own, so it survives exactly what they survive (a re-render, a navigation away and
    back). Where the rows beside it change what leads (credit, profit), the row reuses their own figures component rather
    than drawing its own copy. Where it opens onto rows, it is offered only where its total and its rows are both whole, or
    both the same narrowed share: never at the last level below a category or an item filter (a category or an item chosen
    anywhere above it) when that level lists whole sales, whole restocks or whole records that include it, which would add
    up to more than the total shown; the sale lines of the items under it (ADR-155) are that share and may be listed. Above
    the last level All goes on down the chain with the same choice (rule 29), so every figure under it stays the share and
    it is offered there too (`offersAll` in `LevelList`, `sales-chain.tsx` and `list-chain.tsx`).
29. A dated record list grouped by a chain of levels (shop, year, month, day and the rest: Sales, Savings, Expenses, the
    rest of the cash book, Purchases, Stock and Usage) draws one level at a time, never a group opening onto its siblings
    still on the page (ADR-140, issue #1019): the first screen lists the top level's groups only, choosing one replaces the
    screen with the next level's groups, and a breadcrumb above them names the path, each part a link to what it opened onto
    (only what was chosen under it closes, the part itself stays chosen), with a back arrow and the phone's and browser's
    own Back going up exactly one level the same way; each level is one history step in the address (rule 45, ADR-159). An All row is the first row of every level, AppSheet's own flow, and
    goes on down the chain with every one of that level's choices (All days, then the categories of every day; ADR-155), never
    ending it on a flat list; only the last level opens onto rows, and below a category or an item it offers All only where
    rule 28 allows: where a level has one above it, All reads that level's own already-summed figure; only the first
    screen, with none above it, sums the groups already asked for, and only once every page of them is in hand, showing no
    total rather than an undercounted one. The place is remembered per person; the breadcrumb's first crumb, All, goes back to the
    top (issue #1159, rule 50, in place of the Start again link). With up to 31 days chosen the days stand where the year stood, with no year
    and no month, and one day chosen has no step for it (issue #1837, `few-days.ts`). One shared
    engine, `drill-ui.tsx`, built into `ListChain` and `SalesChain`.

## A field error that needs a round trip (issue #1022)

30. A field whose error needs a round trip to judge (the Sell and Edit this sale selling price, against the owner's minimum
    profit bands) shows it live instead of waiting for blur: debounced about 300ms after the last key, under the field as
    any other error. Nothing shows while the answer is still settling, and nothing at all offline or when the round trip
    cannot be reached, same as any other blocking rule the device cannot ask. Where a permission lets someone go ahead
    anyway, the send button still never blocks them outright, but they confirm once more in words that say what they are
    about to do, never silently: the permission removes the refusal, not the second look.

## The bottom tab bar and its Retail catch-all (issue #1026)

31. The phone's bottom tab bar holds at most five tabs, each drawn only while the session may use it: Sell, My stock,
    Retail, Money and More, in that order, More always last and always there (D29, D31). A page that would need a sixth tab
    is a row of an existing one instead of a tab of its own: Retail (in Buy's old place) opens every shop page the session
    may use in one list, grouped like the staff menu (Sell and sales, Stock, Buying, Money, Reports, Controls) as plain
    headed rows, `Card` and `RowList` of `ListRow` (title and hint, no icon), never a tile grid.

## The app never restarts under a person's hands (issue #1031)

32. An app-wide notice that something is waiting (a new version, or a screen that could not open) is one neutral, persistent
    `Toast` (rule 15's info tone, never a coloured or blocking dialog) with at most one button, built once in
    `AutoUpdateLayer` (`frontend/src/app/auto-update.tsx`) and never duplicated by a screen of its own. "A new version is
    ready. It starts when you are not busy." shows the moment a new version is ready and stays until it applies, with its one
    button, Update now. Opened or come back to with nothing touched since, the app takes a new version by itself, with no notice
    (issue #1519). The change is always the one cover (`.update-cover`: the page colour, the app's icon, "Updating the app"), over
    the old page and the new one alike, so nothing flashes or jumps; over the old page it never stands longer than 5 seconds, and over the
    new one it stands, with its bar and its words, until a screen is there: never an empty page after it (issue #1622). Where the
    person has to wait for the new version it is `UpdatingScreen` (issue #1594), the same cover with a bar and the share in words, and no
    screen writes a waiting line of its own: the share is counted from what is saved, never guessed, never goes back and never says 100%;
    not known, the bar moves without a number; each trouble has its plain words (a full phone is told to free space, never to check its internet; when Try again brought nothing more for a minute, to close the app fully and open it again), and only a failure has a button, Try again. Anything
    typed, chosen or attached on the page and not saved or left (`page-work.ts`) leaves only the notice and Update now, whether or not
    the form registered it. Each piece of work holds for itself (issue #1651): a form that registers and stays on the page after its
    save or Cancel gives `useUnsavedWork` what its fields hold, so they are let go with it. Otherwise the update never applies at a move between screens, only when the tab is hidden or shown again,
    when 3 minutes pass with no touch, key or scroll and nothing is unsaved, typed or on its way to the server, or when Update
    now is tapped, each gated the same way a save never is interrupted (rule 7, "writes are optimistic" stays true throughout):
    registered unsaved work (`useUnsavedWork`) and a focused field that actually carries typed text are never lost to an
    update; a form that registers neither and whose focus has already moved elsewhere (a `<select>`, the background) is not
    protected by this rule alone (ADR-088 "Worse"). "This screen could not open." with its own Load the page again button replaces
    the same screen's own emergency reload when something on the page is unsaved, so a deploy landing while someone is mid-sale
    or mid-form never reloads without asking. Offline its button opens the version saved whole on the phone when there is another
    one, and otherwise says the phone is offline (issue #1433). The same notice serves a browser with no service worker (issue #1425); there a touch, key
    or scroll since the safe moment calls the update off, and Update now always says in the notice what came of it.

## Money (issue #1021)

33. Every amount a person types is the shared grouped money input, `MoneyInput` (a field of its own, with its label and the
    UGX badge) or its bare `MoneyAmountInput` (dropped into a screen's own markup, such as the Sell screen's line price):
    both in `app/ui/MoneyInput.tsx` (ADR-141). It groups the digits live (3 -> 30 -> 300 -> 3,000), keeps the cursor after
    the same digit once the separators move, accepts a paste, a drop or any other multi-character insert of "30000",
    "30,000" or "UGX 30,000" alike (a clipboard chip or voice input commits as a plain multi-character insert, not a
    paste, and is let through the same way), and hands back the plain digit string a screen stores, exactly as before;
    a quantity that may carry its own decimal point stays a plain number, a `Stepper`, or the bare `CountInput`
    (`groupedCount()`/`countChangeHandler()`: a whole-number count of 1,000 or more groups the same way, shown
    exactly as typed from the moment a decimal point appears, never grouped, since grouping a fraction has no
    meaning the way a thousand does; a single typed "," is read as a "." on `CountInput`'s own native `beforeinput`,
    since our own grouping never needs one typed and a locale's own decimal key may send one -- the stock count box
    in scan and the stock-take, and every pack, carton and loose-pieces count on `ui.tsx`'s `PacksAndPiecesFields`,
    a ladder's own per-level boxes included).
    A single typed "." does nothing, the same as a typed letter, and
    every digit typed after it is swallowed too, cents dropped rather than run into the whole number, filtered on the
    field's own native `beforeinput` rather than `keydown` so an Android soft keyboard, which reports every keydown as
    `key: "Unidentified"`, is filtered the same as a physical keyboard. A dot that still lands despite that filter (a
    composing keyboard can send a `beforeinput` that is not cancelable) re-arms the same block once it is seen
    committed, never a paste or bulk insert normalised the same way; the block clears on blur, a pointerdown or an
    arrow-key, Home, End, Page or select-all keydown, so stepping away or moving the caret by hand mid-attempt never
    leaves a later keystroke swallowed with nothing on screen to explain why. The design guard fails a raw `<input>`,
    a `Field` drawn without a `control` (which falls back to Field's own plain, ungrouped input), or one whose
    `control` still draws a raw `<input>` of its own, over a money word (price, amount, cost, total, limit, balance,
    principal, fee, deposit, collected), whatever its keypad or type, found either in the tag's own attributes or in
    a `<label htmlFor>` naming the same id, so a field whose own id does not say money is still caught through its
    label; a type a money box never is (a date, a checkbox, a radio and the like) is excluded, and so is a
    `maxLength` well past an amount's own digit cap together with a reason or note word, never the length alone, so
    a date field whose id merely kept a money word from an old refactor, or the reason a price changed, is not
    mistaken for one. The fields that had one are in `MONEY_INPUT_ALLOWLIST` with why (most a lending, onboarding or
    billing amount in a currency that may take cents, which the shared input does not yet group, moved to #1029);
    pinned at exactly 24 lines by the literal count in one test, not an editable constant a pull request could bump
    in the same diff as adding a line, and the list only shrinks. The Sell form's cash received (`sale-change.tsx`)
    is the one exception: it groups the same way whenever the typed text reads as a plain whole number, and groups a
    typed "-", "." or letter's own digit runs too, its sign, its point and the letter kept exactly where they were
    (through `groupDigitRuns()`/`nextCaretKept()`, never swallowed), so `readReceived`'s own plain-words error for
    each ("cannot be negative", "whole shillings only", "numbers only") still reads the untouched raw text; it reuses
    the shared grouping directly rather than the component itself, for that reason, and is named in the allowlist too.

34. A day a person chose on a form is never changed behind their back (issue #1041, ADR-137 decision 8). A form that offers
    a Date box online offers it offline too when the entry may be kept on the phone (Expenses and Savings), with the same
    limits and "Entry for ..." line, today being the server's day where it is known and else the phone's (ADR-257); the day chosen goes with the entry kept on the phone and is
    named in what was kept ("..., for 30 Nov 2026"). When the outbox sends it, the server judges that day; a refusal shows on
    the entry as "Not recorded:" and the server's words, with Fix opening the form on that day. Nothing re-dates it to the
    phone's day or drops it in silence.

## A reason only when the Owner asks for one (issue #1042)

35. A box that asks why something changed (a price, a sale, a void, a cancel, a reversal, an earlier date) is the shared
    `ReasonField` (`frontend/src/areas/staff/retail/change-reasons.tsx`), and whether it is asked comes from one hook,
    `useChangeReasons()`, which reads the Owner's `require_change_reasons` on `/me` (ADR-148; off by default for every
    business, so "not asked" is the usual screen). Asked, the box shows with its
    question and the screen's own rule decides when the action is ready (rule 6). Not asked, the box is not drawn: one small
    "Add a note" button opens it as "Note (optional)", nothing typed never holds the action, and the server keeps its fixed
    reason. Where the words also said "I mean it" (a second item with the same name, issue #1865) the tap says that. A box that is a
    rule rather than a reason (the second reason for discarding one's own offline sale, an expense item's explanation) stays as it is
    and does not use `ReasonField`.

## Add an item under the lines (issue #1048)

36. A screen with an item search above its lines (Sell, Buy stock, Count stock, Move stock and the rest, FR-RET-109) draws the
    shared `AddItemBelow` (`frontend/src/app/ui/ItemCombobox.tsx`) directly under its last line: "Add an item" with a plus, a
    48px target, full width on a phone, never drawn while there are no lines (the search at the top is the start, and stays
    there). It opens the screen's own item picker through `openItemPicker` (ADR-149), never a second picker or a second list,
    and a pick that adds a line scrolls it into view with the cursor in its quantity box; Back leaves the page where it was with
    the cursor on the button. A new screen of this kind passes its picker's id, the keys of its lines (so the line a pick added is
    found wherever the screen puts it) and the id of a line's quantity box. Nothing in a line that is read after the line is drawn
    (a stock hint) may grow or shrink it under the button: its space is held from the first draw, two lines for Buy stock's
    "In stock now" hint whether it arrives on one line, wraps, or never comes. This covers what arrives on its own; a hint that
    grows because the person typed a quantity (after this, Amount) is their own change. The one exception is the line that says the chosen
    price list has no price for the unit (issue #1502): it is rare, it is said once the server has priced the item, and it must be read.

## The app opens with the data off, and says whether it can (issue #1053)

37. The installed app's own files are the service worker's job, never a screen's (ADR-150, NFR-OFF-01, NFR-OFF-12). A start
    with no network opens the app on what is saved on the phone (ADR-146), never Chrome's own "You're offline" page: a page
    the worker cannot open from its saved shell nor from the network is the worker's own plain page, "No internet" when the phone says so (ADR-088 decision 15), which
    says what is saved on this phone (who is signed in, the shop, when the items and prices were saved, how many sales wait
    to send) and offers Try again, with no script of its own. Whether the app itself is saved is one plain line in the You
    card on More, `OfflineReady` (`frontend/src/offline/ready.tsx`): "Ready for offline: yes, saved today at 14:05." or
    "Ready for offline: no." with what to do ("The app is saving itself on this phone now; keep it open with the internet
    on." online, "Open the app once with the internet on to save it on this phone." offline). It reads the same caches a
    cold start would, so it says no after the phone cleared them. No screen draws a second readiness notice of its own.

## Offline: say it before, keep what can be kept (issue #1055)

38. Whether a screen's work can be kept on the phone with no network is said before the person types anything, never after
    Save (ADR-151, NFR-OFF-13). A form whose work is kept (Sell, Buy stock and the daily forms of NFR-OFF-10, and a new item
    added in them with Not in the list? Add it here) shows its offline note at the top and saves to the outbox; a form whose
    work cannot be kept (Quick add, Items, Add it here on Count stock, an edit of a saved entry, an approval) shows one plain
    line at the top saying it needs the internet and, where there is one, where the same thing can be done offline. A record
    the phone makes offline that later entries name (a new item) has a temporary id, shows at once in every list and picker
    the phone searches, and is never shown with a code it does not have yet ("New item" until the server answers). An entry in
    the outbox that waits for such a record says which one ("Waits for the new item Test Soap to be sent first."); a refused
    record is fixed in place in the outbox under the same temporary id. An entry that was certainly never sent has Fix and
    Discard as a refused one has; one that may have reached the server says why it has not (issue #1741, ADR-253): `neverSent`
    in `offline/outbox.ts` is the one place that decides. While it is changed it stays in
    the list, unsent, and says so, and saving the form puts the changed one in its place. No row of the open list moves while entries go.
39. A payment, a payment reversal, a price change, an advance and a repayment are kept on the phone with no network (ADR-152,
    NFR-OFF-14): the form shows its offline note at the top ("This payment is kept on this phone and sent when the phone is
    back online") and, on Save, Saved on this phone in its place with the entry's state; nothing typed is ever lost to a
    missing network. Offline a form uses only what the phone has (the items, accounts and advances it last loaded) and says so
    before anything is typed when what it needs is not there ("this item is not on this phone"). A screen whose work is kept
    only in part says what waits before the person starts: Count stock keeps the counts on the phone as typed and says that
    reviewing the difference and saving the count wait for the network. A refusal that means someone changed the record since
    (a price changed after the offline change was made) says so in plain words with Fix, never the server's version number.
40. Adding what is missing works with no network wherever what is saved with it is kept on the phone (ADR-153, NFR-OFF-15):
    "+ Add a supplier", "+ Add a category", "+ Add your own" (a unit), "+ Add a beneficiary" and a buyer kept as a new customer
    on Sell are offered offline too, and the record added is chosen at once and listed in that screen's pickers until it is
    sent, with the toast "New supplier, Test Depot saved on this phone". Items and Quick add keep a new item offline and say at
    the top, before anything is typed, what is kept and what needs the internet (sizes and colours, packages, a photo, paying
    from the till); a press that asks for one of those offline says so plainly and keeps nothing. An entry waiting for a new
    record says which ("Waits for the new supplier Test Depot to be sent first."), and a refused record is renamed in place in
    the outbox with Fix. A screen whose route cannot name a record added offline keeps its add row online only.
41. With no network nothing is started that cannot be finished (ADR-154, NFR-OFF-16). Count stock reviews the difference on the
    phone, says whose figures System holds ("System is what this phone last loaded"), and Save the count keeps the whole count
    with Saved on this phone in its place; a count refused because someone else sold or moved a counted item since says so in
    plain words, naming the items, and Fix brings the counts back with a line to check them. A repayment of an advance kept
    on the phone lists that advance ("New advance on this phone, Test Owner, owes UGX 30,000") and says what it waits for. What
    stays online (a void, a correction, a sale edit, a write-off, receiving or taking back a stock move, a return, a stock
    correction, an approval, a user or role change) never shows its starting button offline: one plain line takes its place
    ("Deleting a sale needs the internet. It is not kept on this phone. Connect, then do it here."), and a screen that is
    wholly online says it at the top, before anything is typed.

## Bare lists like AppSheet, filters out of the way (issue #1060)

42. A level of a dated record list (Sales, Savings, Expenses, Purchases and the rest of rule 29) is a bare list, not a stack of
    cards (ADR-155): each row is the name on the left, the count in small grey text under it and ONE amount on the right (the
    money taken, or the profit while the Profit switch is on), drawn with the catalogue's `ListRow` (issue #1062, as `ItemRow`
    draws an item): the name in full on its own line, wrapping when long and never cut, the one muted line under it, the
    amount at the right, a chevron, at least 56px, a hairline between rows (`.row-list.rt-drill-list`).
    No sentence of figures and no second amount on a row; a level adds only what it cannot do without (a Paid by group's
    share and the credit payments it took in, what Credit still owes; on the Cash book, issue #1164, the closing cash at the
    right with its word over it and, under the name, the days, cash in, cash out and the cash expected, each with its word and
    wrapping inside the phone, and on a day its shortfall or surplus in words, `layout/cash-summary.layout.test.ts`). Only the current level is on screen: the chosen
    group is named in the breadcrumb and its figure is on the All row, never left as a card above the next level. A level's
    own search shows only once it holds more than twelve rows, as a Search icon (rule 50). On All sales the default chain (shop, year, month,
    salesperson, day, product category, item) runs all the way and ends on the items, whose own sale lines (item, quantity
    and price, day and time, how it was paid, the sale number) add up to the amount on the item's row; over more than a
    month they come a page at a time with Show more, under a line that says so. In the profit view a missing profit is
    withheld, never shown as the cash. Today and Yesterday sit under a day level's rows, so All is always the first row.
43. A list's filters never stand between the person and the first row (issue #1060): they wait behind one Filters button
    (`details.rt-filters`), closed by default, whose summary carries a short line saying which filter is on and nothing
    when none is. A switch that changes what every row reads (Cash and Profit) stays outside it, above the list, on every
    level. The first row of the list is visible without scrolling on a 360 by 640 phone (`layout/sales-bare-list.layout.test.ts`).

## Back goes back one step at a time (issue #1075)

45. Every staff screen but Home (the person's layout's Home) has a back arrow at the top left of the staff bar, before the
    menu button (ADR-159): the arrow icon in the header's own ghost button, a 48px target, "Back" for a screen reader, no new
    colour; on a phone the bar then takes its two lines and draws no "Back to" crumb under it. It is the same step as the phone's Back and swipe-back, in the order
    the person opened screens and views. A view a person can go back to is in the address, never only in `useState`: a record
    is its own path or parameter (`useAddressRecord`), a drill-down level is `drill` (rule 29), and a tab, a filter that
    changes what a list shows or a view switch is its own parameter (`useAddressText`), each one history step; typed words
    replace the step. With no earlier step it goes up: a drill-down level, then the breadcrumb parent, never Home unless Home
    is the parent. Every overlay (sheet, dialog, drawer, menu, tour card, camera) takes its own history step and closes first,
    the top one only when two are stacked (the kit's `Sheet` does it; any other overlay calls `useBackCloses`).

## Item names are never cut in a search (issue #1068)

44. An item name in an item search or picker list (every `ItemCombobox`, the phone's full screen list included) shows whole: the
    name and code wrap onto as many lines as they need, never an ellipsis, a line clamp or nowrap, and the row grows to fit
    (at least 56px, no fixed or capped height). Two colours of one roll differ only at the end of the name. The windowed list
    lays its rows out from their measured heights (ADR-156). `design-guard.test.ts` and `layout/item-list.layout.test.ts`.

## Version, build number and copyright (issue #1097)

46. The app says which version and build it is in one shape, "Version 0.1.0 (build 412)", or "Version 0.1.0 (dev build)" in a
    build without the number, never an empty line and never a `SNAPSHOT` (ADR-161): an About row at the bottom of More and of
    the settings pages, with the sha tag smaller under the line, and the line alone in small quiet text under the sign-in form.
    The footer keeps Powered by and the Rincol Tech logo and adds "© <year> Rincol Tech Solutions Ltd. All rights reserved."
    with this year from the date, the copyright sign only. The footer shows on the public pages, sign-in among them, More and
    the settings pages, never on a working screen. All of it is small text in the muted colour token, no box, no stripe, no
    dash in its words, and fits a phone 360 and 412 wide. `about.dom.test.tsx` and `layout/about-app.layout.test.ts`.

## A how-to video at the top of a help article (issue #1098)

47. An article with a how-to video (ADR-162) shows it right under its title and before Ask BMS and the steps, through the one
    `HelpVideo` block (`areas/staff/help/video.tsx`, `help.css`): the video's poster, at most 360px wide and no taller than what shows between the top bar and the tabs, in its own shape, but never narrower than 240px or its column, so on a small or sideways phone it scrolls (issue #1773, `layout/help-video.layout.test.ts`),
    with the native controls, tap to play, played inside the page (`playsInline`), never `autoplay` (with or without sound),
    never `loop`, and `preload="none"` so nothing of it loads before the tap.
    On a phone (a touch screen with one short side, so a 7 or 8 inch tablet held upright too) the whole poster is one play button with its name, a 64px circle in the middle, in
    place of the native controls; its tap shows the video full screen, or in the page where the phone refuses, and leaving it or the end
    of the video brings back the same place and the button (issue #1784). The button never lies over a video that is playing. A file that does not load
    leaves full screen and says so in an alert above the player, and there, on every screen, the button tries again.
    It carries the English captions track, off until turned on
    (the captions are burned in, so on by default they would show twice), and a title; under it one muted line says what it is and how long ("Video: How to record a sale, 46 s. Tap to play. It needs
    the internet.") and a closed "What the video says" (a 48px summary) holds the transcript, which is also its description. The
    public page `/about` (rule 48) is the only other screen that plays one, through the same block. With no network neither the video nor its poster can load (they are not saved for offline), so the block shows no player and no poster box: only the line "Video: How to record a sale, 46 s. It needs the internet: connect to watch it, or read what it says below." and the transcript (issue #1105). The videos are static files under `/help-videos/`, never in the offline precache or the run-time
    list (rule of ADR-150), and every address carries the file's hash. A video shows the light theme at a phone's width in a phone
    frame, one calm blue ring round the control in use and a soft mark where each tap lands, and its captions in a band above the
    phone, never over the app (ADR-252). `video.dom.test.tsx`.

## The public page that explains the app (issue #1107)

48. `/about` explains the app to someone a business shares it with (ADR-164): no sign-in, the shared shell with the Rincol Tech
    brand and the footer of rule 46 on every host, and the plain link "What is this app?" under Forgot password? on sign-in. Phone
    first: one column of plain cards, left aligned (rule 5), no stripe, no tint and no illustration. Its words are the owner's
    approved wording only, with no en or em dash (the hyphen of "made-up" is the owner's); a change waits for the owner. See it working uses the `HelpVideo` block of rule 47 as it
    is, poster only before a tap. One primary button, Talk to us on WhatsApp; Open the demo shop is a plain button and shows only
    when `BMS_DEMO_SHOP_URL` in `/app-config.json` is an https URL. It reads no business data and makes no API data call; the tab
    icon and manifest stay the host's (`/api/v1/branding/app/*`). `about-the-app.dom.test.tsx`.

## A report page is only a report (issue #1142)

49. A list or report page (Expenses, the Expenses report, Savings, Banking, the Banking report, Cash withdrawals, Advances and every new one)
    is only the list (ADR-169; Advances starts with what it shows, Who owes first, ADR-237): the title, then the period picker (Group by an icon on its days line, rule 50), then the drill-down or the report. No entry form,
    explanatory paragraph, hint, card or duplicate link above the period; a related page is a link row under the list, and a
    rarely used second view is one small icon control on the period's days line (rule 50), its label fixed and its state in `aria-pressed`. The entry form has its own page under the list (`.../new`),
    opened by the page's main button (`AddButton`, rule 6): in the bar at the bottom, its words on it ("Add expense"), and the page
    keeps room under its last row so the bar never covers one. Its done screen's main button is Done, back to the list.
    `design-guard.test.ts`, `money-pages.dom.test.tsx` and `layout/money-pages.layout.test.ts`.

## The figures first: one compact report header (issue #1159)

50. Every drill-down list (rule 42) opens with one compact header (ADR-169 decision 6), the same on every list: the days button beside the title (rule 22) with the
    report's small icon buttons after it (Totals, Group by and, on a level of more than twelve rows, Search; each 48 by
    48 with an `aria-label`, `.report-tool`), then one line of navigation: the back arrow and, `--tap-gap` (8px) from it, the
    breadcrumb, All its first crumb, scrolling sideways when long, never two lines. An icon is named for what its sheet holds
    (Past purchases: Show and group), and a choice in a sheet that is not how the page opens is shown under the title
    in the sheet's own words ("Showing: Voided"), never only inside the sheet. No Back button of its own, no Start again, no
    inline Group by card (Group by opens a `Sheet`), no search box until Search is tapped, and the box stays while it still
    holds words, even on a level that drops to twelve rows or fewer. A drill-down place in the address that does not follow
    the levels drawn now, in their order (Back onto a step from before a new Group by order), is cut back to the top in place. On a 412 by 900 phone the first row of figures starts
    within the top 45% of the screen at every level (`layout/compact-header.layout.test.ts`, the eight lists of rule 49 with All
    sales and Past purchases).

## Why the cash looks wrong (issue #1146)

51. A screen that shows a day's cash (the Cash book day card, the banking done screen) adds at most one small Why? link
    beside the day's name, and only when the server's `checks` for that day are not empty and the person may open the why page
    (ADR-172). It is a 48 by 48px target (`.why-link`): the word Why? in the link colour, semibold at the small text size, with a 1px
    neutral border (`--color-border`) on the surface colour, never a banner or a coloured card. It opens its own page, titled as its
    route: what looks wrong in one tinted warning note, the short sentence only once its own call has answered with one (the causes never wait for it), then "Likely causes", each a
    full-width row with the server's words, the fix as its label and a chevron, opening the record. The page works out no
    figure, and a report page carries no explainer of its own (rule 49). `cash-why.dom.test.tsx` and
    `layout/cash-why.layout.test.ts`.

## A list on a phone (issue #1395)

52. A phone's list starts high (ADR-216): one row on top (the menu, the shop as the only picker, the account), one search with a
    Filter button in it, one row of chips, then the column headings and the lines, all from `ListHeader`
    (`frontend/src/app/ui/ListHeader.tsx`). At 412 by 915 and 393 by 760 at least 7 whole items show when it opens and 9 after a
    scroll, with at most 100px fixed then, headings included. Filters go in the sheet, never in rows over the list; each one that is
    on is a chip that takes it off, and the button says how many are on. Scrolled, the shop on screen is still named. The header
    moves by `transform` alone, never for a person who asks for reduced motion, and no gap opens over the list. Every other page's
    way to refresh and to help is in the account menu there. A notice over the list is one 48px row that opens (`Folded`). My stock,
    Items, Customers who owe, Orders, Supplier payments, Documents, Quotations, Purchase orders, Goods received and Supplier invoices
    (issue #1402) have it; `layout/stock-list.layout.test.ts` and `layout/shop-lists.layout.test.ts` measure it,
    and a list that moves to it adds the same measures. A list with nothing to filter has no chips row. A list that is not a tab of its
    own keeps the back arrow, before the menu. A row carries no button: a tap opens the record, or its sheet, where every action is, and
    adding is the main button in the bar at the bottom (rule 6), which opens the form used most (Items: Quick add). A record is a line of who, a word, a day and an amount (`RecordLines`), always two lines: a long name is cut before the number, and only where the number and a word that needs a look (Held, not costed) leave it no readable part do they take a line of their own under it; help and the pages beside a list come after its
    rows. A list this phone never loaded says so offline. Items shows the phone's own copy instead (ADR-067 decision 15): with no internet, after 3
    seconds with no answer, or when the read failed, under one line that says why and from when, and the server's answer never moves the rows.
    Export is in the top bar, beside the account. How a list is shown (item by item, by category, by shop) is one labelled menu at the end of
    the chips (`PickMenu`): one tap chooses and closes, with nothing to order, take out or finish; a report's Group by does the same on
    a phone (`GroupPick`), with More choices as its last line for the full order. Filter shows a number only from two filters. Groups with two amounts are one line a row (`stock-worth.tsx`):
    the name gives way, an amount never, the currency is said once in the headings, and the total is the first row (issue #1444).

## Tables on a phone (issue #1405)

53. No page of a loan, a statement, an investment or a credit note has a table wider than a phone. Under 720px on a screen the
    table gives way to `PhoneRows` (`frontend/src/app/ui/PhoneRows.tsx`), placed straight after a `.table-wrap` with the class
    `has-phone-rows`: one line per row, what it is and its day on the left, the amount and its state on the right, neither ever
    over two lines. The other columns open in place under the row (a native `details`, a 48px line), with any action of that row.
    The full table stays from 720px and on paper, printed from a phone too: on a phone its cells keep every line they have on a
    computer, only the buttons and boxes to tick are left to the rows (issue #1877). A page about a loan is headed by the borrower's name
    (ADR-218), and a page where money is decided never fills a gap with a guess: what could not be read is said. On a phone the
    pages of one loan and one member, and the start pages (Home and the shop's own, with no title drawn), have the one-row bar of
    rule 52 with the name, or the first card, within 100px of the top, and a loan has one main
    action with the rarer ones under More (issue #1432).
    `loan-top.dom.test.tsx` and `layout/loan-pages.layout.test.ts`.
    Every report, statement and count that is a wide table does the same through `WideTable` in that file (issue #1810), which draws the table and, on
    a phone, its rows: what the row is at the left, the figure a person looks for first at the right (what a buyer owes, the profit of a day, how
    many to buy), and the figure that explains it under that. `heads` names the two sides where the title does not. **No figure and no link of the table may
    be missing from the rows.** Up to about five columns all of it stands in the line, and the name is itself the link; with more, the rest opens in
    place, and there the line has no link in it, since a tap would do two things: the way there is a part or a button under it. What a person must
    answer (a big drop in a count, a payment that is not ours) is `below`, always in sight, and drawn once. A group heading stays a heading
    (`GroupedRows`). A new wide report is added to `wide-reports-test-data.tsx`; `wide-reports.dom.test.tsx` holds its rows to its table and
    `layout/wide-reports.layout.test.ts` measures 412 and 360.
    The lines of one saved record (a sale, a receipt, a quotation, a customer order, a purchase order, a delivery, a supplier's invoice, credit note or payment, landed costs) are a
    `LineTable` (`frontend/src/app/ui/LineTable.tsx`, issue #1795). Under 720px on a screen each line has the shape it has on Sell: the item with its
    total at the right, "2 x UGX 1,000" under it, then what else is said of it, each on a line behind its name. With very large text the price
    stands on its own line right under its quantity (issue #1811). Only a total that the
    quantity and the price under it come to stands without its name; any other figure (what an invoice says, a share of charges) is `more`. From 720px and on paper it is the
    table. It is one table for a screen reader at every width. `layout/phone-faults.layout.test.ts`.

## A total says what it covers (issue #1401)

54. Every total says which shops and which days it is of, within 48px of the figure: the shared `Covers` line
    (`frontend/src/areas/staff/covers.tsx`), "Town Shop, as of today". **Neither half is worked out on the screen.** The shops, and
    whether the records are only the person's own, are the `covers` of the answer the figure came in (`FiguresCover`, made by
    `Branches.cover` from the same branch filter the figures were read with); the day is the answer's own date, so a copy saved on the
    phone says its day and never "today". An answer that says nothing leaves the shops out. `KeyFigure` asks for `covers` by type, and
    `covers-guard.test.ts` fails on another total, a table of an answer's totals or a drill of levels drawn without it. A group of
    figures under one heading says it once, at its head; the amount of the one record or form on screen needs none, nor does a cash
    book list that adds up its own rows (its shop and days are its levels).
    A page that always counts every shop, whichever is chosen, is in `ALL_SHOPS_PAGES` (`areas/staff/page-scope.ts`) and has nothing to
    choose at the top: the picker's place, in the bar and the menu too, says what the page's answer covers (`useSaysCovers`). A business
    with a shop says shops everywhere, one that only lends says branches (`placesWord`). A closed shop is in no picker: its part of a sum
    is named beside it. A stock total leaves closed shops out unless the page's Show closed shops is ticked, and its line says All open
    shops (ADR-041 amendment, issue #1582). Two totals of the same thing on one page cover the same shops and days, or each says how it differs.
    `layout/totals-scope.layout.test.ts` measures 412 and 360.

## A lender's lists and tabs (issue #1404)

55. A business that only lends has the tabs Home, Loans, Members, Savings and More (ADR-219), from the one list in
    `frontend/src/areas/staff/lender.ts`. Its lists are drawn by `LenderList` (`lending/lender-list.tsx`) over the header of rule 52:
    the person's name first, then figures in columns under headings, the loan or account number small, a row that is one link. The
    screens beside a list stand under it on a phone, and its one action is the round button. A total over a list says what it
    covers as rule 54 has it. The same measures as rule 52 at 412 by 915 and 360 by 760: `layout/lender-lists.layout.test.ts`.
    **A member's page opens on what they owe** (issue #1514, ADR-234): the server's sum for that member, what is late, the next payment with its
    day; then their loans, savings and investments as rows. Its one main button takes a payment on a running loan, or starts what the member needs
    next (`memberStep`). Who they are, the check of the details, next of kin and photos stand under that, beside it from 1200px. What could not be
    read is said, never shown as nothing owed. `member-money.dom.test.tsx` and `layout/loan-pages.layout.test.ts`.

## A form never undoes a colleague's change (issue #1436)

56. A form that changes a saved record uses `useEditForm` (`frontend/src/app/ui/edit-form.tsx`, ADR-221): it saves over the record as it
    was when the form opened and sends only what was changed. When someone else changed what the form shows, `ChangedMeanwhile` stands
    over the form, which starts again from the newest record: "Someone else changed X while this form was open, so nothing was
    saved.", with what the person had chosen. Save tapped with nothing put in again says "Nothing is saved yet." and never closes the form.
    `edit-form-guard.test.ts` fails a screen that takes a record's version by itself.

## Rows of figures, each a shade apart (issue #1449)

57. In a list or a table of figures each row is a shade apart from the one before, white and then a light tint, with no line between
    them (`frontend/src/app/ui/rows.css`, tokens `--color-row-alt`, `--color-row-shade` and `--color-row-total` for light and dark). It comes with the
    shared styles (`.ps-list`, `.phone-rows`, a `.row-list` whose rows end in an amount, a table), so a screen adds nothing. What a table
    row opens under itself is a `tr` with the class `row-detail`, and a total among the rows one with `row-total`, which has a background
    of its own. A row under the pointer or a finger takes `--color-row-hover`, seen on both
    shades; a chosen row and a heading keep theirs. Not on cards, forms, menus, choices, the facts of one
    record (`facts-table`) or the receipt on screen. Paper keeps the lines: a tint that light does not print. `rows-guard.test.ts` holds the contrast of every text colour on
    both shades, and that no other stylesheet shades rows.

## An amount is one piece, beside its label (issue #1409)

58. An amount never breaks over two lines: "UGX" and its digits stay together, and the words around them wrap. On a screen it is drawn by
    `Money` or by `Amounts` (`frontend/src/components/Amounts.tsx`), which takes a sentence too, as one piece of its button or alert, and keeps every amount in it whole
    (`.amount`, `app/ui/amounts.css`); `money()` and `formatMinor()` stay plain text for a message, a label or a file. Where a row is
    short of room the amount goes under its name or label, and the main figure gets smaller, never cut. The figures under a row are label
    and amount pairs, `Figures` (`app/ui/Figures.tsx`): label left and amount right, or `columns` with each label above its amount;
    never a sentence in a narrow column. A label with its "?" stands at the left and its amount at the right, on one line and one baseline, and
    every row of such a list is as tall as the 48px of the "?", with one or without (issue #1776, `app/ui/amounts.css`,
    `layout/figure-rows.layout.test.ts`); the amount goes under its label only where the two do not fit. In a `ListRow` too the amount goes under the words where they do not
    fit beside each other, never over them, and the arrow keeps its place at the right in the middle of the row (issue #1778). What the amount is
    made of is the row's `figures`: a line for each, name left and amount right, never one sentence (issue #1795). An amount of ten digits or more
    (`.amount-long`) gives way in size, not in shape, where text made very large leaves its row too narrow. The values
    beside a chart come from `axisOf` (`insights/charts.tsx`), so no two are written in one place. A main figure with a "?" puts both
    its label and what it covers beside it (`.key-figure-head`). A big figure stands in a box that is its container and
    takes its size from it (`cqi`), so ten digits and a minus fit with text 1.3 times larger, and never below the text beside it. Figures
    in cards beside each other keep their size and follow the person's text size: a card whose figure does not fit takes the row. `components/amounts-guard.test.ts` reads the
    screens, the offline ones too, and fails on an amount drawn bare, a helper's or a constant's words included, and
    `layout/amounts-whole.layout.test.ts` opens every page of the shop with UGX 999,999,999 written over every amount, at 412 and 360,
    then larger text at 360: none may break, leave its card or meet another.

## A report opens on its figures (issue #1410)

59. On a phone a report starts with its figure, under the one-row bar of rule 52. Its
    head is one row, the page's `PageTitle` (rule 67) with `Gate`'s `head` (`app/ui/ReportHead.tsx`) as its controls: the title, the days as one button that says them in words
    (`PeriodButton`, "Last 7 days"; `DayButton` for a report of one day), and every other choice behind the Filter button (`ListFilter`).
    The days open as the one-tap choices of rule 52, with More choices for any other days. A laptop has the same days button beside the title (ADR-230). Then the main figure with what it covers
    (rule 54), at most 260px down with at most two controls over it; Export is in the bar, one button however
    many lists the page can export: it asks which. **Filter and Export say their word where there is room, and
    never at the cost of the shop's name** (issue #1876): in a phone's one-row bar Export is its word on a screen wider than 23.5rem (376px at
    normal text; in rem so large text counts) and its sign below that, decided in CSS; elsewhere it is the sign and the word. Filter says
    its word beside a report's title and in the search field, where a narrow field keeps the word and drops the sign; on a phone beside the days and the By shop or By day button both are
    their sign alone, so the title and its controls stay on one row. Both keep their names for a screen reader. The account menu stays the round picture at the top right ("Menu for" the person), as other apps have it. On All sales Filter, Cash or Profit and Group
    by share the one row under the title, and a drill-down keeps its path (rule 50). Days that choose only one
    part of the report stand at that part, never over a figure they do not change.
    **Nothing is said about nothing:** a part with no rows is a name in one line at the end (`NothingIn`), a line of UGX 0 under a day is
    left out, Controls shows the checks that found something and
    names those that did not run, and a day with no sale says No sales yet today, but only from an answer just read with nothing waiting on the phone:
    otherwise Not known yet, and when it was read. A list of years with one
    year in it has no All row. The choices a person takes are kept for them, by the name tapped, on that phone (`retail/remembered.ts`); days picked by hand
    are not. `layout/report-pages.layout.test.ts` measures every report at 412 by 915 and 360 by 760.

## What is changed often is changed in one place (issue #1472)

60. What a person changes daily of a record stands in one sheet behind one button, **Change**, wherever the record is shown, filled in with
    what is there now (`ChangeItem`, `frontend/src/areas/staff/retail/change-item.tsx`: the quantity, the name, the selling price and the wholesale prices of an
    item; why a quantity changes is asked only while the business asks for reasons, ADR-148). It may be several saves underneath, each with its own right, version, key and approval. Only what was changed is sent, and what
    it says afterwards names each part: saved, kept on this phone, waiting, or not saved and why. It never says Saved for all when a part
    is not, and Saved of a part only once the server answered yes to that very change. When the answer is lost it reads what is there now, and
    says **Not known yet** until the server has told it; it never blames someone else for the person's own save. Nothing that happens to the
    internet takes away what was typed: the form stays open, and the lists behind it are read again when it closes. A figure the app works
    out, such as the buying price, is shown with where it comes from and the way to change it, never as a field.

61. On a phone, what is being changed or counted stands alone (issue #1476): no field of another item beside it. The Change sheet covers the
    screen (`Sheet full`), and Count stock lists its items as rows that open one at a time, with **Save and next** in the order of the list
    and **Back to the list**, the phone's Back too. A scan opens the item it counted and keeps the Scan box.
    A barcode a hand scanner types into an open count is a scan too (`scanner-typing.ts`): it opens that item, and the count stays as it was.
    Every way out keeps the count as counted, and so does a reload. A laptop keeps the whole sheet.

62. On a phone an entry form starts with the first box a person fills (issue #1407), under the one-row bar of rule 52 (the daily shop forms: Sell, Buy stock, Count stock, Move stock, Usage and damage, Quick add, Add banking,
    Add savings, Add expense, Add withdrawal, New advance, Repay an advance, Pay a supplier, Take goods back and goods received without an order;
    and New loan application, Register collateral and Existing loans) and its title in one small row (`Gate` draws it so on every page of the shop on a phone). With no notice to show,
    the box is at most 300px down at 390 by 800, 412 by 900 and 360 by 760, and with no internet it is still on the first screen. What the form
    does not need first stands lower: the day, today already, beside how it was paid (a purchase edited or entered again, or a draft of an
    earlier day, keeps its day at the top), what saving changes right over the save bar and never cut, the help and the pages beside the
    form after it. Offline words and refusals stay at the top, whole; a count not finished or waiting is one 48px row that opens (`Folded`),
    and one the owner sent back stays whole. The exception: with no internet and the phone's text at double size the offline words fill the
    first screen, and the box is a scroll below them. A laptop keeps its layout.
    On a money form the amount is on the first screen too, over the save bar, and the figures it is judged by stand right under it.
    **The day is one row**, its label and "Today" (rule 22): one tap opens the calendar, the date saved is
    the same, and the line, rules and reason about the day show once another day is chosen. **The scan button stands inside the item
    search** (`scanBeside`), and the Scan box shows when asked for, before any question about the camera, or at once where there is no camera; it then stays on
    that phone until Hide the Scan box. Where a mouse is used the box stays as it was. **The save bar** (`ActionBar`) is on every one of these
    forms, at most 80px high and at the bottom of the screen right above the tabs, on a page too short to scroll as well (`data-one-bar`, `kit.css`); with it
    the way out is the back arrow, so a new entry has no Cancel beside Save. Its label is in the middle, and moves aside only for an amount. **One spacing**: 16px over a label
    and 6px to its box, on the page's own background; a form built of stacks takes `form-flow`. **An amount is said to be wrong** once the person leaves the box or presses Save (`useLeftBox`), never as the
    form opens; a wrong box carries `data-needed` from the start, so the first press of Save takes the person to it. **A note reads top to bottom**, its words in one flow and its buttons under them (`.alert` in `feedback.css`, issue #1129).
    **Leaving a box by pressing Save says nothing until the press
    has ended** (`useSavePress`, `app/ui/save-press.ts`), or the words would move the button from under the finger; after any other press they come once its click has done its work, since a form
    drawn anew in the middle of a click puts a tick back (issue #1795). New loan application, Register collateral and
    Existing loans do the same through `useFormErrors` (`form.press` on the form); the other loan forms do not yet (issue #1488).
    The help has the same bar: an answer starts with its words, and asking stands under them. The way to other pages (Past usage and damage, Adding many, What I owe suppliers) stands after the form.
    `layout/shop-lists.layout.test.ts` measures them all.

63. A page that does not open says which of two things stops it (issue #1412, `areas/staff/switched-off.tsx`). **Switched off for the
    business**: "Customer returns are switched off for this business.", by the name the switch has, with one button to that very switch
    (`/staff/retail/settings#cap-<feature>`; for Shop and Lending **See Plan and modules**, `/staff/setup#plan`, since adding one may need an answer first) for whoever may use it; anyone else reads whom to ask.
    **No right to the page**: `NoAccess`, whatever is switched on or off, so a person without the right is told nothing about the features of
    the business. An owner is never told they have no access to a page that is only off, nor to a step of a loan that its status has passed
    (`StepRefused`). `Gate`, `RetailRefused` and `lendingOff` choose the words from the page's own check; what opens does not change. On a phone the title of
    such a page is one small row. No link leads to a page that is off: its name stays as plain words. The **More** page has the menu's
    groups under the menu's names.

64. A settings page is plain rows (issue #1412). Each setting is one `SettingRow` (`frontend/src/app/ui/SettingRow.tsx`): its name on the
    first line, one short line about it under the name, its control at the end, and the whole row is its label, at least 48px high. A setting that
    counts the moment it is tapped is the rounded switch (`type="switch"`, issue #1795), and so is what shows, hides or groups a list at once, on any page
    (Show closed shops, Show ended prices, Group by category; issue #1810): those stand in `ListSwitches`, a row each on a phone and side by side on a wide
    screen, and the words stay the same on and off. `app/ui/design-guard.test.ts` refuses a tick that says Show, Hide, Include, Only or Group by. One that waits for a Save, one of a list, and words a
    person agrees to are a tick. While it could not be read whether it is on, or not yet, no switch is drawn (`unknown`): an empty one says Off. A
    choice of one is the same row with a round mark, and a number or a time stands in a small box at the end (`SettingBox`). What needs
    more words than one line keeps them behind the info button (`Hint`). Related rows are one card (`rt-card`) under one heading, a
    hairline between them: **no bullet, no box in a box**, and no name run together with its explanation. The page carries `settings-page`
    (`Gate`'s `settings`), which gives any older field on it the same look (`app/ui/settings.css`). What a switch does, the review step before it is
    saved, and landing on a switch a link named (rule 63) are the page's own and stay.
    What is typed (a name, a colour, hours, a limit, the words of a message) is a `FoldedRow` that says what is set now and opens in place, and
    Undo and Save stand in the `ActionBar` only while something is typed (issue #1515, ADR-238); the row then says Not saved yet. A refused Save is told right above the bar (`BesideSave`), a refused
    switch or date in its own row: never only at the top of the page. A test of a message checks that it is in sight, since a query also finds what is folded. A business sees only the words of the modules it has on.
    `layout/settings-pages.layout.test.ts` measures every settings page at 412, 390, 360 and 320 px, with larger text, and set-up and messages on a laptop. What is no setting on
    such a page keeps its own shape: the message a member will get (SMS, Wording) stands in a frame.

65. A page has one name and, on a phone, one home (issue #1412). The name is the `label` in `retail/permissions.ts` (`SCREENS`,
    `CATALOGUE_LINKS`) or in `menu.tsx`; the crumb in `app/router.tsx`, the page's own title, the search, Money and every link to the page
    say the same words, the plainest there are ("Sell", not "Record a sale"). Two pages that differ keep two names: **Customers who
    owe** is the people, **Credit sales** the sales; **New supplier credit note** is what a supplier owes the shop, **Take goods back** what a
    customer returns. A button that starts a job may be a verb ("Add your first item"). On a phone, Retail and More leave out what another
    tab holds (`useElsewhere` in `tabs.tsx`); a new page goes on one list. `one-name.dom.test.tsx` holds both.
    The help has **one question box** (`help/question-box.tsx`): a new thing to ask is a button on it, never a second box.

## One compact page, and what a form does not need every time (issue #1502)

66. A daily screen puts what is needed every time in sight and folds the rest. Sell is the first: the search, the prices of the sale, the
    items, how it is paid; then one row each for the change, the customer, the name on the receipt and the receipt photo (`FoldedRow`).
    A row opens in place in one tap and shows what is set, or "None". Folding keeps what was typed. A field with an error is never folded
    (`forced`), and what a sale needs (the customer and the day of a credit sale) is never in a folded row.
    A choice between things that have a price shows the price on each (`Segmented` with a `note`), and that price comes from the server
    or the saved item, never from a sum made in the browser. A price that is not known is said in words with a way to ask again, never
    drawn as another price, and the total with it is left out. A choice from a list the shop makes itself is a `PickOne`: up to three in
    sight, more in a sheet. The total of a form with a stuck save button is on that button, once; a live line says it to a screen reader.
    Buy stock, Move stock and Usage follow it (issue #1508, ADR-233): class `sale-form`, `LinesTitle` over the lines, one `.line-cards` card
    with a `LineHead` on each line (`areas/staff/retail/entry-lines.tsx`), and `FoldedRows` with Clear last. Every item search says the price
    and what the branch holds, and never a stock the person may not see: a blind counter reads the price alone. How an item is packed is
    asked before its price, its stock and the payment, and the question names boxes, cartons and rolls.

## One page frame (issue #1505)

67. Every signed in page stands in one frame, on a phone and on a laptop (ADR-227). `PageTitle` or `PageFrame`
    (`frontend/src/app/ui/PageFrame.tsx`) draws the title: one size, one row, in the same place under the top bar, always in sight. A page
    never draws an `h1` or sets the size, the place or the width of its title or of itself; `page-frame.css` does. Content starts at the
    title's left edge and is not centred. A page to fill in is a `form`, which stays narrow at the same edge. What a person reads beside the
    work (how it was paid, who sold) goes in `PageColumns`' `facts`: beside the work from 1200px, under it on a smaller screen.
    A laptop has **one shop picker**, at the top of the side menu, and **one help button**, at the top right; a phone has the shop in its bar
    and the help in its account menu. A page brings neither. The menu always lights one row, on a detail page too (`page-home.ts`): a page
    whose address does not say which page it belongs to is listed there. `page-frame-guard.test.ts` and `shop-here-layout.dom.test.tsx` hold it.
    A page stands where the person expects it (issue #1783, `app/ui/kept-place.ts`). A part that changes in the address, such as Made so far by
    year and month, stays in sight: `usePartInPlace` and the class `kept-part`; a switch of the same figures (Gross or Net) moves nothing, and
    Back stands where the person left. What takes the place of a form once it is saved is read from its top, the title clear of the bar:
    `useFromTheTop(what was saved)`, or from the top of its own card where the form is far down a page (a repayment on a loan, issue #1795).
    A line opened on Controls opens where it is. `layout/phone-faults.layout.test.ts` holds both.

## Lists of money (issue #1509)

68. A list of money opens on its answer (ADR-228): the one big amount for the days or the debts shown (`KeyFigure`, with the count and the
    days in its `note`), then chips with counts (`CountChips`), then the newest records as rows (`ListRow`), older days as one row each. The
    amount and the counts are sums the server made for the very filters on screen; rows loaded so far are never added up. While the figures
    of a new choice are on their way the old ones are not shown under its name. The days are the button beside the title (`PeriodButton`),
    the other filters are behind Filter, and every other way to group the list is one choice of the Group by button.
    The cash lists (Banking, Expenses, Shop savings, Cash withdrawals, Advances) follow this rule too (ADR-237, `CashRecords`): they are not paged,
    so the page adds up the rows it holds; Day by day is the first choice of Group by, and rules 42 and 50 hold for the levels behind it.
    A person who saved their own order of levels and never chose the view opens on those levels instead, on every day, All first on every
    level (issue #1614, ADR-228 amendment); Day by day chosen is kept (`opensOnLevels`, `opensWide` in `remembered.ts`).
    On the steps, which a person opens with By shop and which the phone keeps until By day (issues #1861 and #1873, ADR-259 as amended, `useOpensOnSteps`), All sales, Credit sales, Past purchases, Past usage, the Cash book and the seven cash lists (issue #1868, their steps added up on the server) follow its choice instead: the first level, every
    day, nothing kept on the phone. The first level is the shops for whoever may see more than one, also with one shop chosen at the top
    (`useReportShops`), and the picker then says every shop (`useCountsEveryShop`). A row there is a name and one amount, and only the level's name stands
    over the rows (`LevelHead`); `Covers` joins it when the person narrowed the days or the figures are not everybody's.
    A record in a list is one row that opens it, at most 72px high unless its name wraps, and no button stands on a row (`layout/cash-lists.layout.test.ts`). What a person does most with an opened record stands right under its amount (Record payment,
    Share receipt); what is done now and then is a folded row at its end (`FoldedRow`), shown only to whoever may do it.
    All sales has All items as the second choice of Group by (issue #1616, ADR-242): one row per item, the quantity and the other figure in
    its muted line, the amount on the right, under the same big amount as Day by day; it is in the address only and never kept.

## Stock (issue #1512)

69. A row of stock says how many there are first (ADR-235): the name and the quantity on one line, the prices in one grey line under the
    name, and under the quantity a word in colour only when the item is low (amber), out of stock or below zero (red). `StockRows`, `RowQty`
    and `StockTag` (`areas/staff/retail/stock-rows.tsx`) draw it on My stock and Items. What is low or out is the server's answer
    (`useStockLevels`), never a sum or a comparison made in the browser, and the chips count the same two lists they show. A report with
    several parts has `CountChips` that show one part, All first; the page keeps the part when the days change.
    After a save the row of the item takes its new number before the list is read whole (ADR-240). Until it is here the word under the old one
    is Reading again, and `ReadingRest` says in one line that the rest is being read. A total over a whole list is not shown while `useListBehind` says it is behind. A new list of items gets its scope in `scopeOfKey`
    (`offline/item-figures.ts`), and a write of stock goes through the API client, never a bare `fetch`.

## Today first (issue #1511)

70. A page about the day opens on today and says one answer first (ADR-236): what was sold, the cash that should be in the shop, how many
    things are left to do. Under it stand only the lines that have something in them; the ones with nothing are one folded row that says how
    many they are. A list of what needs somebody shows a row only when there is something to do, and says so when there is nothing. A page
    that counts what is left never says Nothing while a read failed or the phone is offline: it says it is not sure.

## Before sign in (issue #1515)

71. A page before sign in asks one thing (ADR-238): one main button, every other way on a link in a row at least 48px high (`auth-links`),
    and no tour that starts by itself. The top shows the business whose address it is, or nothing until it is known, never the maker in its
    place (`useShellBrand`); the maker is at the foot. An address with no page is `NotFound` (`app/not-found.tsx`): what happened, that nothing is
    lost, and one button on. `layout/public-pages.layout.test.ts` holds it.

## One page for each record (issue #1563)

72. A form opened on one record is never open over another (ADR-239). An id in the path: the router draws the page anew, so it needs no `key`. A
    record in the query (`?supplier=`): add its name to `RECORD_IN_QUERY`. A record opened in place over a list (`useAddressRecord`, or one kept
    in the page's state): give what is drawn for it `key={id}`. A form with a kept draft has the record in the draft's name; when the record can
    be chosen in the form itself, use `useRecordAddress` and `handTo`, so the typed work and its key go along, and switch
    the choice off while the form is saving. A form that takes its record from the router's location has it in its `key` too: the location moves
    before the page does. `record-pages.dom.test.tsx` fails on a name read from the query that nobody declared.
    A save may be answered after the page went to another record (issue #1568): leave the page with `useNavigateHere`, or `useWhileHere` for
    anything else, and name the write and its record in `meta.what`, such as 'The payment to Test Supplier 01', with its Idempotency-Key in
    `meta.key`, so a late failure is told in a notice that stays until it is closed. A write by hand uses `useStillHere`, `failureTeller` and
    `useSayDone`. `busy-guard.test.ts` fails a write that names nothing; `late-answers.dom.test.tsx` fails a form that goes on without asking.

## An entry that may already be saved (issues #1571 and #1576)

73. A form that keeps its draft with its key says when what it sent may already be saved, and offers a new entry, which asks first (ADR-152
    decision 7). With a Clear button that is `ClearForm`; with a Cancel, `MaybeSaved`; with neither, `UnsureEntry` right under the error, which
    shows nothing until it is needed. All three are in `areas/staff/retail/clear-form.tsx`; never write the words again.
    `SentEarlier` stands at the top of each such form, under its title, and `SaveButton` holds Save where the outbox can have the entry (issue #1734).
    `kept-draft-guard.test.ts` fails a form that draws none of them; when it is drawn, and a key kept without `usePersistedDraft`, are for the
    form's own test. "Send it again to check" must really send: a form that works part of its request out itself (the day, how a refund is paid)
    keeps it with `keepSent` and sends `sentAs` while the form is unchanged, and no check of its own holds that back. No words ever say to
    enter it again: they say to look at the first one. The same holds for an entry on the phone (`EntryState`): a key already used shows those
    words, no Fix and no Send again, and opens as a new entry only after a question. Whatever the refusal, an entry has a button that leads on: `unsure-again.dom.test.tsx` walks every kind, refusal and state. An amount to bank is not filled in while a banking of the shop waits on the phone,
    whoever kept it, nor after an unsure one was cleared until the figures are read again (issue #1575).

## A price says what it is for (issue #1610)

74. A price shown before an item is picked is the price the record will take: while a price list, or a customer who may have one, is on the sale
    the search and the pictures ask the server (`useSearchPrices`), and until it answers they show no figure, never the retail one. A sale kept on
    the phone shows the price of the chosen list in the phone's copy (issue #1613); only where the phone does not hold that list does it show the
    item's own price, with one line that says so. A field
    for the price or the quantity of an item that is sold in several units names the unit chosen ("Price for one roll"), never "per unit". A form
    that a button at the bottom opens somewhere else on the page comes into view under the bars (`--under-the-bars`) with the focus in it.

## News is quiet (issue #1623)

75. What is new is one line on Home and one page, never a dialog, a badge or a dot. The line comes after every other notice and is not there beside
    one: the order is in ADR-244. It is there as Home opens or not at all: nothing comes in above what a person is about to tap. A change a person can see or do has its own file in `frontend/src/whats-new/entries/`, in the same pull
    request: one sentence of at most 90 characters that says what the person can do now, in the words of the screens, with the address of the
    screen and who sees it. No version, no "we", no praise, and nothing for a fix nobody noticed. `entries.test.ts` checks it.

## A failure is said when it is known (issue #1779)

76. A request that is safe to repeat and got no answer is not a failure yet: send it again, then ask the server what it holds, and only then say
    that it did not work. The words say what is so ("Notifications are not on yet."), then one thing to do, each one short sentence, with Try
    again in the same place and never only a pointer to another page. It holds for turning off and removing too, and what a person turned off is
    never turned on again by the app itself (issue #1782), nor is a device that was removed or signed out everywhere (issue #1792), and what the server turned off is told after signing in, not only on a settings page. What is told above a page never comes in over one that is already drawn, since it would push another button under the finger: on Home at once, elsewhere together with the next page (`TurnOnCard`, `useDrawnPage`). A wait that can be long has an end, and says how long it can take.
