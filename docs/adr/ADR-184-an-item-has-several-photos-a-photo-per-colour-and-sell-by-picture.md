# ADR-184: An item has several photos, a photo per colour, and Sell by picture

## Status

Accepted (2026-12-17, issue #1196, slice 1). Extends ADR-053 (item photos through core.documents, served from the same origin)
and ADR-051 (an item with sizes and colours is a group of products); it supersedes neither. The migration is `V173`. The
requirement is FR-RET-129. Photos on the WhatsApp catalogue or price list share and on shared receipts are the next slice,
issue #1199.

## Context

Clothes, baby clothes and bedding shops asked for photos the way a marketplace listing has them ("check Alibaba to know what I
mean", 17 Dec 2026). Today (V71, ADR-053) an item has one photo and each size or colour may have one of its own, shown small in
the lists, on Sell and on the item's page.

What the three marketplaces named in the issue do:

- **Alibaba** treats images as one of the four groups of listing data: up to six images per product, the first is the main
  image shown in search, and each SKU (a colour, a pattern) may carry its own image, which the buyer sees switch when the
  colour swatch is chosen.
- **Amazon Fashion** (the clothing image guide) wants one main image on a plain background, up to eight more (back, detail,
  label, worn), and one main image per colour child: choosing a colour on the page shows that colour's images, and the
  colour on the photo must be the colour named.
- **Jumia** asks for between one and eight images per product, the first the main, square, at least 500 px, zoomable on the
  phone; buyers tap the photo to see it full screen and swipe.

Common to all three: several ordered photos, the first is the main one, a photo per colour, tap to see it large, swipe and
zoom. Our own constraints: the content security policy allows images from our own origin only (ADR-053), each business sees
only its own photos (row-level security), the 5 MB in and 1200 px stored limits of #384 stay, the phones are cheap Android
phones on a weak connection, and no photo is ever needed to sell.

## Decision

1. **An ordered list of up to 8 photos per item and per item with sizes and colours.** A new table
   `retail_item_photos` (`V173`) holds one row per photo: the product or the item with sizes (exactly one of the two), the
   `core.documents` document, its `position`, and for an item with sizes an optional `colour`. Forced row-level security, the
   standard policy, composite foreign keys on `(tenant_id, ...)` to `retail_products`, `retail_product_families` and
   `documents`, and a photo once per list (a document may be on two lists, so nothing is skipped when V173 copies today's
   photos in, each as the first of its list; the counts go to the migration log). The rows go with their item (`ON DELETE
   CASCADE` on both item keys); the documents are kept and go only with the business, whose purge (V102) deletes every table
   with a `tenant_id` in passes. Every query of the new code also names the bound tenant
   (`tenant_id = current_setting('app.tenant_id')::uuid`) besides the policy.
2. **The first photo is the main photo, and the main photo stays in `photo_document_id`.** The existing columns of V71 keep
   meaning "the main photo", kept in step with the list in the same transaction, so every read that shows `photo_id` and
   `item_photo_id` (the lists, Sell, every picker, the offline copy) is unchanged. `V173` copies each existing photo into the
   list as its first row, so a business with photos today sees the same main photo. "Set as main" moves a photo first (the
   marketplace rule: the main image is the first). The old single photo routes stay: `POST .../photo` replaces the main photo
   (the old main leaves the list), `DELETE .../photo` takes the main photo off and the next one becomes main.
3. **Limits.** At most 8 photos per item (and 8 per item with sizes, the colour photos included), refused with 409
   `photo_limit_reached`; each photo goes through the #384 checks unchanged (PNG, JPEG or WebP by content, never SVG, 5 MB in,
   re-encoded without metadata, 1200 px and a 240 px small copy). The phone shrinks a picture to 1600 px on its long edge as a
   JPEG before sending when it can (canvas), so a 4 MB camera photo leaves the phone as a few hundred KB; the server's checks
   are the same either way.
4. **A photo per colour.** A photo of an item with sizes and colours may name one of the item's colours (422
   `unknown_colour` otherwise; a plain product's photo names none). A size and colour's `item_photo_id` is now its colour's
   first photo when the item has one (case ignored), else the item's main photo. Every product read builds it in the one
   product query of the catalogue (`SELECT_PRODUCT`): the item list, the search and the whole list the pickers and Sell by
   picture read, the offline copy (the same `GET /retail/products`), a family's sizes and the barcode lookup, so they all
   show the colour's photo with no new field. Nothing else writes `photo_document_id`: making an item a size of a new item,
   joining items and adding sizes keep each product's own list as it is. When a colour is renamed on its last size (the
   size's Change form), its photos take the new colour in the same transaction; a colour taken off its last size leaves its
   photos to the whole item. The item's page shows a photo whose colour no size has with the whole item, so it never hides
   while it counts toward the 8, and matches the colour groups ignoring case. On the item's page and in Sell by picture,
   choosing a colour shows that colour's first photo.
5. **Routes**, all under `/api/v1/retail`, for `products/{id}` and `product-families/{id}` alike: `GET .../photos` (the list,
   `retail.stock.read`); `POST .../photos` (multipart `file`, and `colour` for an item with sizes), `DELETE .../photos/{photo_id}`,
   `PUT .../photos/order` (every photo id once, in the new order, else 422 `photo_order_mismatch`) and `PUT .../photos/main`,
   each `retail.catalogue.manage`, each answering the list. A product or item of another business is 404. Each change is audited
   as `retail.product.photos_changed` or `retail.product_family.photos_changed` with the main photo and the count before and
   after. The images themselves are still read through `GET /retail/photos/{photo_id}`.
6. **A full-screen viewer.** Tapping a photo on the item's page opens it full screen over a plain dark background (no
   blur, no glass): swipe or the two arrow buttons go between photos, pinch or double tap zooms, one tap on Close (or the
   phone's Back, ADR-159 decision 5) closes. It moves with a 160 ms ease-out slide of `transform` only, and not at all under
   `prefers-reduced-motion`.
7. **Sell by picture.** Sell has a Search or Pictures switch at the top of the search area (part of the search, so ADR-181's
   nothing-above-the-search still holds). Pictures is a grid of cards, photo, name and price, read from the list the picker
   already holds (the phone's offline copy, else the whole list read once, ADR-067 and #999), 24 cards at a time with Show more.
   A card loads its 240 px small copy only when it scrolls into view. An item with sizes and colours is one card; tapping it
   asks for the size and the colour as chips, the colour chips each with their photo, and the photo on top switches to the
   colour chosen. The choice of Search or Pictures is kept per phone and is in the address (`pick`), so Back undoes it.

## Consequences

**Better:**
- Shops that sell by look (clothes, bedding) can sell from photos, and a buyer sees the right colour.
- No existing read changes shape: `photo_id` and `item_photo_id` are still the one photo every list shows, and an item with
  no photos reads as before.
- No new storage, bucket, secret or image host: every photo is a `core.documents` upload as in ADR-053.

**Worse:**
- `photo_document_id` and the list's first row are two places for one fact, kept in step by the one service that writes
  either; a write that bypassed it would make them disagree (the list wins on the item page, the column on the lists).
- Each card on the picture grid is one request for its small copy (cached by the browser, then revalidated); a shop with
  hundreds of items scrolls through them 24 at a time.

**Watch for:**
- The cap of 8 is per item including its colour photos; an item with many colours may need a higher cap, which is one
  constant (`PhotoListService.MAX_PHOTOS`) and one line in the PWA.
- Photos on the WhatsApp share and on receipts (issue #1199) must still come from our own origin or be sent as files, never as
  a link to the bucket.
