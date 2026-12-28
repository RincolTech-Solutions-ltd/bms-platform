# ADR-244: What is new is one small file per change, shipped with the app

## Status: Accepted

Issue #1623. Builds on ADR-088 (an update is applied at a safe moment), ADR-150 (every staff screen is saved on the phone), ADR-033 (features
a business switches on) and ADR-236 (Home). No API, no migration, no permission.

## Context

The app changes several times a week and updates itself. A person met a new button only by chance, and an owner asked for things that
were already there. The guided tours tell of a new feature once, but only of a whole feature that a business switches on. A letter to
everybody would tell most people of things they do not have.

## Decision

1. **One small file per change**, `frontend/src/whats-new/entries/<day>-<words>.json`, written in the pull request that makes the change. The
   file has one plain sentence, the screen it is on, and who sees it. One file each means that two pull requests never meet in the same line.
   *A list on the server was the other way:* it needs a screen to write in, somebody who remembers to, and the internet; and it could tell
   of a change that the app on this phone does not have yet.
2. **Only what a person can see or do now.** No version numbers, and no fixes nobody noticed. `entries.test.ts` refuses a second sentence,
   more than 90 characters, a dash, a word the glossary does not allow, a word with a capital that is not the name of a screen (so no person
   and no shop is named), a screen that is not there, and a file that does not say who sees it. The client name guard (ADR-224) reads the files too.
3. **Who sees it is decided as in the menu.** `module`, `capability`, `needs` and `needs_any` mean what they mean for a tour step. A shop
   screen brings its own rights (`canUse`), so a file names only what goes beyond them. A change for all people says `"everyone": true`; nobody
   gets a change by a field that was forgotten.
4. **The list is part of the app and not of its first files.** It is fetched beside Home, which waits for it 150 ms at most,
   and saved on the phone with the other screens, so it works with no internet. When its file does not come there is no line and the page stays
   as it is: a part a page can do without (`optionalFile`) never starts the update screen, and nor does the page that asks to install.
5. **A change leaves the list after 60 days**, by the business's calendar, and the page shows the 20 newest that fit the person. Two months is
   long enough for a person who opens the app once a month to meet a change, and after that it is simply how the app works. The files stay in the
   repository until somebody deletes them; a test asks for that at 100.
6. **What a person has met is kept on the phone, by person, as the ids of the files.** Not as a day: pull requests are not merged in the
   order of the days in their names. Opening the list or closing the line counts for everything in the app at that moment, also for what
   this person cannot see. Ids are only ever added, so a tab still on the version before brings nothing
   back. Where the phone keeps nothing there is no line, since Close could not hold.
7. **A first visit has no news.** A person with no guided tour seen or closed on any device is new, so what the app has that day counts as
   met. A person who used BMS before there was this list, or who takes a new phone, sees the newest change once.
8. **The line on Home comes last of all notices.** In this order: the cover of an update; the page or card that asks to install the app; the
   notices of the shell (entries of another person waiting, the logo, notifications, two-step sign-in, a finished download, the bill and the
   plan); the notice of the AI assistant; the first item or the first sale of a new shop; then what is new. It is there only when none of
   those is, and not while a sheet is open or a form or sale is in progress. It is on Home alone.
9. **The line never pushes the page down.** Whether it is there is decided before Home is first painted. What is not known by then (its file,
   or whether a shop has its first sale to do) leaves it to the next opening of Home. When a notice comes it gives way, and is not back
   before Home opens again.

## Consequences

**Better:** a person learns of a change where they start the day, in one sentence, and only of what is theirs. The person who builds a thing
writes the sentence, while they know it.

**Worse:** the sentence is one more file in a pull request, and a reviewer has to ask for it (the pull request template does). A person with
two phones closes the line twice.

**Watch for:** a notice added to the shell must be an `.alert`, a `.card` or an `aside` beside the others, or the line will stand under it.
A business that always has a notice (an unpaid bill) sees no line; the list is under More all the same.
