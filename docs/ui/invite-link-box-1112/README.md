# Invite link warning on a phone (issue #1112)

`invite-link-box-412-before.png`: the invite link box at 412px before the fix. `.alert` is a flex row, so the warning's
words, the bold expiry date and the words after it stood as three narrow columns.

`invite-link-box-412-after.png`: the same box after the fix. The words are one span, so they read top to bottom with the
date in the sentence. Checked by `layout/invite-link-box.layout.test.ts` and its WebKit twin.

Both are of `frontend/layout/invite-link-box.html` (served by `npx vite` from `frontend/`) at 412 by 915, device scale 2,
with a fabricated person and link.
