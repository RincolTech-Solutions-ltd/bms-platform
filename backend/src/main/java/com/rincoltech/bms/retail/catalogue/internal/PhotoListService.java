package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.core.documents.Documents.StoredDocument;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListApi.Photo;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListApi.PhotoList;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListRepository.Owner;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListRepository.Row;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Several photos per item (issue #1196 slice 1, ADR-184, FR-RET-129): an ordered list of up to {@link #MAX_PHOTOS}
 * photos of a product or of an item with sizes and colours, the first being the main photo. The main photo also stays
 * in the item's {@code photo_document_id} (V71), kept in step here in the same transaction, so every list, picker and
 * the offline copy that shows {@code photo_id} and {@code item_photo_id} reads as before. Each photo goes through the
 * checks of ADR-053 unchanged; a photo of an item with sizes may name one of its colours, and that colour's sizes then
 * show it. Every write holds the item's row lock, so two phones adding at once never pass the limit together.
 */
@Service
class PhotoListService {

    /**
     * The most photos an item, or an item with sizes and colours with its colour photos, may have (ADR-184 decision 3).
     */
    static final int MAX_PHOTOS = 8;

    private final PhotoListRepository photos;
    private final CatalogueRepository repo;
    private final Documents documents;
    private final AuditLog audit;
    private final TransactionTemplate transactions;
    private final TransactionTemplate reads;

    PhotoListService(
            PhotoListRepository photos,
            CatalogueRepository repo,
            Documents documents,
            AuditLog audit,
            PlatformTransactionManager transactionManager) {
        this.photos = photos;
        this.repo = repo;
        this.documents = documents;
        this.audit = audit;
        this.transactions = new TransactionTemplate(transactionManager);
        this.reads = new TransactionTemplate(transactionManager);
        this.reads.setReadOnly(true);
    }

    /** The list in its order, or 404 when the item is not one of this business's. */
    PhotoList list(Owner owner, UUID ownerId) {
        return reads.execute(s -> {
            exists(owner, ownerId);
            return answer(photos.list(owner, ownerId));
        });
    }

    /** A photo added at the end of the list (first, and so main, when the list is empty). */
    PhotoList add(Owner owner, UUID ownerId, byte[] bytes, String colour) {
        // The item first, in a short read: nobody makes the server decode an image for an item that is not there, nor
        // for a
        // colour it does not have, nor past the limit.
        String named = reads.execute(s -> {
            exists(owner, ownerId);
            String c = colourOf(owner, ownerId, colour);
            full(photos.list(owner, ownerId));
            return c;
        });
        PhotoService.Prepared prepared = PhotoService.prepare(documents, bytes);
        return transactions.execute(s -> {
            lock(owner, ownerId);
            List<Row> before = photos.list(owner, ownerId);
            full(before);
            StoredDocument stored = PhotoService.store(documents, prepared, ownerId);
            photos.insert(
                    owner,
                    ownerId,
                    stored.id(),
                    before.size(),
                    named,
                    CurrentPrincipal.require().userId());
            List<Row> after = photos.list(owner, ownerId);
            sync(owner, ownerId, after);
            record(owner, ownerId, "added", before, after);
            return answer(after);
        });
    }

    /** A photo taken off the list; when it was the main photo the next one becomes main. The file is kept. */
    PhotoList remove(Owner owner, UUID ownerId, UUID photoId) {
        return transactions.execute(s -> {
            lock(owner, ownerId);
            List<Row> before = photos.list(owner, ownerId);
            if (!photos.delete(owner, ownerId, photoId)) {
                throw ApiException.notFound();
            }
            List<Row> after = renumber(owner, ownerId, photos.list(owner, ownerId));
            sync(owner, ownerId, after);
            record(owner, ownerId, "removed", before, after);
            return answer(after);
        });
    }

    /** The list in a new order: every photo of it once. The first becomes the main photo. */
    PhotoList reorder(Owner owner, UUID ownerId, List<UUID> order) {
        return transactions.execute(s -> {
            lock(owner, ownerId);
            List<Row> before = photos.list(owner, ownerId);
            List<UUID> have = before.stream().map(Row::documentId).toList();
            if (order.size() != have.size() || !new HashSet<>(order).equals(new HashSet<>(have))) {
                throw ApiException.rule(
                        "photo_order_mismatch",
                        "Send every photo of the item once, in the new order."
                                + " The list may have changed: open it again.");
            }
            for (int i = 0; i < order.size(); i++) {
                photos.setPosition(owner, ownerId, order.get(i), i);
            }
            List<Row> after = photos.list(owner, ownerId);
            sync(owner, ownerId, after);
            record(owner, ownerId, "reordered", before, after);
            return answer(after);
        });
    }

    /** A photo made the main photo: it moves first, the others keep their order. */
    PhotoList makeMain(Owner owner, UUID ownerId, UUID photoId) {
        return transactions.execute(s -> {
            lock(owner, ownerId);
            List<Row> before = photos.list(owner, ownerId);
            if (before.stream().noneMatch(r -> r.documentId().equals(photoId))) {
                throw ApiException.notFound();
            }
            List<UUID> order = new ArrayList<>();
            order.add(photoId);
            before.stream()
                    .map(Row::documentId)
                    .filter(id -> !id.equals(photoId))
                    .forEach(order::add);
            for (int i = 0; i < order.size(); i++) {
                photos.setPosition(owner, ownerId, order.get(i), i);
            }
            List<Row> after = photos.list(owner, ownerId);
            sync(owner, ownerId, after);
            record(owner, ownerId, "main_changed", before, after);
            return answer(after);
        });
    }

    /**
     * The single photo routes of ADR-053 in the caller's transaction, under the item's lock: the stored photo takes the
     * main photo's place, and the old main photo leaves the list (it was replaced). A list already full keeps its size.
     */
    void replaceMain(Owner owner, UUID ownerId, UUID documentId) {
        List<Row> before = photos.list(owner, ownerId);
        if (!before.isEmpty()) {
            photos.delete(owner, ownerId, before.get(0).documentId());
        }
        photos.insert(
                owner, ownerId, documentId, 0, null, CurrentPrincipal.require().userId());
        List<UUID> order = new ArrayList<>();
        order.add(documentId);
        before.stream().skip(1).map(Row::documentId).forEach(order::add);
        for (int i = 0; i < order.size(); i++) {
            photos.setPosition(owner, ownerId, order.get(i), i);
        }
        sync(owner, ownerId, photos.list(owner, ownerId));
    }

    /**
     * The main photo taken off in the caller's transaction; the next becomes main. Answers the new main photo, or null.
     */
    UUID removeMain(Owner owner, UUID ownerId) {
        List<Row> before = photos.list(owner, ownerId);
        if (!before.isEmpty()) {
            photos.delete(owner, ownerId, before.get(0).documentId());
        }
        List<Row> after = renumber(owner, ownerId, photos.list(owner, ownerId));
        // A main photo the list never held (none since V173 copied each one in) is still taken off.
        sync(owner, ownerId, after);
        return after.isEmpty() ? null : after.get(0).documentId();
    }

    private void exists(Owner owner, UUID ownerId) {
        boolean found = owner == Owner.PRODUCT
                ? repo.find(ownerId).isPresent()
                : repo.family(ownerId).isPresent();
        if (!found) {
            throw ApiException.notFound();
        }
    }

    private void lock(Owner owner, UUID ownerId) {
        boolean found = owner == Owner.PRODUCT
                ? repo.lock(ownerId).isPresent()
                : repo.lockFamily(ownerId).isPresent();
        if (!found) {
            throw ApiException.notFound();
        }
    }

    private static void full(List<Row> rows) {
        if (rows.size() >= MAX_PHOTOS) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "photo_limit_reached",
                    "Too many photos",
                    "An item has at most " + MAX_PHOTOS + " photos. Take one off to add another.");
        }
    }

    /**
     * The colour as the item's sizes spell it, null for none; 422 for a colour the item has not, or on a plain item.
     */
    private String colourOf(Owner owner, UUID ownerId, String colour) {
        if (colour == null || colour.isBlank()) {
            return null;
        }
        String wanted = colour.trim();
        if (owner == Owner.FAMILY) {
            for (String c : photos.familyColours(ownerId)) {
                if (c.equalsIgnoreCase(wanted)) {
                    return c;
                }
            }
        }
        throw ApiException.validation(List.of(new ApiException.FieldProblem(
                "colour",
                "unknown_colour",
                owner == Owner.FAMILY
                        ? "This item has no size in that colour. Choose one of its colours."
                        : "Only an item with sizes and colours has a photo per colour.")));
    }

    /** Positions 0, 1, 2 and on in the list's order, after a photo left it. */
    private List<Row> renumber(Owner owner, UUID ownerId, List<Row> rows) {
        List<Row> out = new ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            Row r = rows.get(i);
            if (r.position() != i) {
                photos.setPosition(owner, ownerId, r.documentId(), i);
            }
            out.add(new Row(r.documentId(), r.colour(), i));
        }
        return out;
    }

    /**
     * The item's main photo column follows the list's first photo; its version moves only when the main photo changed.
     */
    private void sync(Owner owner, UUID ownerId, List<Row> after) {
        UUID now = after.isEmpty() ? null : after.get(0).documentId();
        if (!Objects.equals(column(owner, ownerId), now)) {
            setMain(owner, ownerId, now);
        }
    }

    private UUID column(Owner owner, UUID ownerId) {
        return owner == Owner.PRODUCT
                ? repo.ownPhoto(ownerId).orElse(null)
                : repo.family(ownerId)
                        .map(CatalogueRepository.FamilyRow::photoId)
                        .orElse(null);
    }

    private void setMain(Owner owner, UUID ownerId, UUID documentId) {
        if (owner == Owner.PRODUCT) {
            repo.setProductPhoto(ownerId, documentId);
        } else {
            repo.setFamilyPhoto(ownerId, documentId);
        }
    }

    private static PhotoList answer(List<Row> rows) {
        List<Photo> out = new ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            out.add(new Photo(rows.get(i).documentId(), rows.get(i).colour(), i == 0));
        }
        return new PhotoList(out, MAX_PHOTOS);
    }

    private void record(Owner owner, UUID ownerId, String change, List<Row> before, List<Row> after) {
        String entityType = owner == Owner.PRODUCT ? CatalogueService.PRODUCT : FamilyService.FAMILY;
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        was.put(
                "main_photo_document_id",
                before.isEmpty() ? null : before.get(0).documentId());
        was.put("photos", before.size());
        now.put("change", change);
        now.put("main_photo_document_id", after.isEmpty() ? null : after.get(0).documentId());
        now.put("photos", after.size());
        audit.record(new AuditLog.Entry(entityType + ".photos_changed", entityType, ownerId, null, was, now));
    }
}
