---
title: How do I count stock?
job: count-stock
order: 10
module: retail
needs: retail.stock.read
needs_any: retail.stocktake.commit, retail.stocktake.count
screens: /staff/retail/stocktake
words: count, counting, shelf, check stock, missing, stock check, difference, save the count, commit the count, not counted, started a count, throw it away, empty, cartons and pieces, carton, pieces, saved, lost my count, reload, offline, stock updated, waiting for the owner, approve, send back, send to the owner
---
Count what is on the shelf and enter it. Nothing changes until the count is saved, or until the owner approves it.

1. Choose the branch you are counting with **Switch branch**, then open **Count stock** under Stock.
   ![Open Count stock](count-stock-1.webp)
2. Find each item by typing the start of a word in its name, or scan it, or work down the list **Not counted yet**. On a phone, tap the item: only that one shows, so you never fill in the wrong line. Type how many you counted, or tap **Finished (0)** for an item that is gone. Leave an item empty if you did not count it: it stays as it is.
   Then tap **Save and next** for the next item of the list, or **Back to the list**. To scan on a phone, tap the barcode button at the end of the search. Using a hand scanner with the phone? Tap that button, then **Type the barcode or use a scanner**: the Scan box shows and stays, so you scan the next item. A barcode scanned while you type a count opens that item, and your count stays as it was.
   The owner, and anyone the owner allows, sees "In the app" with what the app holds beside each item. A count that differs says so at once, for example "2 fewer than the app", with two choices: **Use my count** (the stock is corrected to your count when you save) or **Keep the app number** (the item is left out of the count). A count that matches says "Matches the app". Everyone else who saves the count sees what the app holds only on the review.
   For an item kept in cartons and pieces, type the full cartons and the pieces left, or all of it in pieces. BMS shows the total in pieces under the boxes, and saves the count in pieces.
   Each count is saved as you type it: **Saved** shows under its box, and the top of the page says "Saved on this phone". If the page reloads or the connection drops, your counts are still there when you open Count stock again on this phone, with the day and time they were saved. Counts from an earlier day are only filled in when you tap **Use them**. To throw them away and count afresh, tap **Start again**. You may leave the page while a count is being saved: what was saved leaves the page by itself, and is never saved twice.
   ![Type how many you counted](count-stock-2.webp)
3. If your button says **Send to the owner**, tap it. If the app says some items are not counted, tap "Send to the owner anyway". If it asks about a number, tap **Confirm** if it is right, or **Change** to fix it. You are done when the screen says "Sent to the owner". With no internet it is kept on this phone and sent later. The owner checks the count, and stock changes when they approve it. If your button says **Review the count**, tap it in the bar at the bottom of the screen, or tap **Review** beside Counted items. You see each item where the count and the records differ.
   ![Review the difference](count-stock-3.webp)
4. When it looks right, tap **Save the count**. Nothing changes until you do. A line that takes an item to 0, or removes more than half of it, says how many it removes: tick it if that is right, or tap **Back to the count** to fix it.
   A screen then says "Stock updated" for the items you counted, with what went up and what went down. Tap **Start another count** or **Back to My stock**.
   ![Save the count](count-stock-4.webp)

> A count far from what the records hold is asked about first: tap **Confirm** if it is right, or **Change** to fix it.

> Staff, branch managers and supervisors who may count but not save to stock tap **Send to the owner** instead. Their count says **Waiting for the owner** and stock does not change. If you were allowed to save counts after you opened the page, you see the difference first and tap **Save the count**. If the send ends in an error, tap it again: the same count is not sent twice. Branch managers and supervisors see "In the app" too; Sales count without it.

> Counts waiting for you show on My stock and at the top of Count stock, for every branch you approve. On a phone they are one row: tap it to see them. Each shows the branch, who counted, when and how many items differ. Tap **Open** to see each item: what the app holds, what was counted, the difference and who counted it. For each item that differs choose **Use the count** or **Keep the app number**, then tap **Approve** to update stock for the items you took. Each item says what it does to today's stock, for example "Takes away 2 from today's stock". If an item was counted again or moved since, it keeps the app number: check it and tap **Approve** again. Tap **Send back** and write a note to have it counted again; the person who counted sees your note at the top of Count stock.

> A count you reviewed and left without saving shows on My stock and Count stock as "You started a count here on 29 Oct and did not finish it". On a phone it is one row: tap it to see the count. Tap **Finish it** to see its difference again and save it, or **Throw it away** to drop it. Your stock does not change until you save.
