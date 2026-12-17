package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Family;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Product;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListApi.MainRequest;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListApi.OrderRequest;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListApi.PhotoList;
import com.rincoltech.bms.retail.catalogue.internal.PhotoListRepository.Owner;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * {@code /api/v1/retail} photo routes of items (issue #384 slice 2, ADR-053; chapter 7 section 7.11.20). The photo is read
 * from the same origin through {@code GET /retail/photos/{photo_id}} with the id the product or item carries as
 * {@code photo_id} (the content security policy allows images from the app's own origin only).
 */
@RestController
@RequestMapping(path = "/api/v1/retail", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-catalogue")
class PhotoController {

    private final PhotoService service;
    private final PhotoListService lists;

    PhotoController(PhotoService service, PhotoListService lists) {
        this.service = service;
        this.lists = lists;
    }

    @GetMapping(path = "/photos/{photo_id}", produces = MediaType.ALL_VALUE)
    @RequiresPermission(PhotoAccess.READ)
    @Operation(
            summary =
                    "The image of an item photo, from the same origin; size=small is the 240 px copy for the item cards and"
                            + " pickers (issue #384)",
            operationId = "getRetailPhoto")
    ResponseEntity<byte[]> photo(
            @PathVariable("photo_id") UUID id, @RequestParam(name = "size", required = false) String size) {
        if (size != null && !size.equals("small")) {
            throw ApiException.validation(List.of(new ApiException.FieldProblem(
                    "size", "invalid", "size is small, or left out for the full photo.")));
        }
        Documents.Image image = service.photo(id, size != null);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(image.contentType()))
                // Access is checked on every read, and a shared till keeps its cache after a sign-out:
                // a short life, then the browser asks again with the ETag (a 304 still passes the
                // permission check), and the cache is keyed by who asks.
                .cacheControl(CacheControl.maxAge(Duration.ofMinutes(5))
                        .cachePrivate()
                        .mustRevalidate())
                .varyBy("Cookie", "Authorization")
                .eTag(image.sha256())
                .header("X-Content-Type-Options", "nosniff")
                .body(image.bytes());
    }

    @PostMapping(path = "/products/{product_id}/photo", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Set an item's photo: PNG, JPEG or WebP, 5 MB, re-encoded without metadata (issue #384)",
            operationId = "setRetailProductPhoto")
    ResponseEntity<Product> setProductPhoto(
            @PathVariable("product_id") UUID id, @RequestPart("file") MultipartFile file) {
        Product p = service.setProductPhoto(id, bytes(file));
        return ResponseEntity.ok().eTag(String.valueOf(p.version())).body(p);
    }

    @DeleteMapping("/products/{product_id}/photo")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Take an item's own photo off; a size then shows its item's photo (issue #384)",
            operationId = "clearRetailProductPhoto")
    ResponseEntity<Product> clearProductPhoto(@PathVariable("product_id") UUID id) {
        Product p = service.clearProductPhoto(id);
        return ResponseEntity.ok().eTag(String.valueOf(p.version())).body(p);
    }

    @PostMapping(path = "/product-families/{family_id}/photo", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary =
                    "Set the photo of an item with sizes and colours, shown for every size without its own (issue #384)",
            operationId = "setRetailProductFamilyPhoto")
    ResponseEntity<Family> setFamilyPhoto(@PathVariable("family_id") UUID id, @RequestPart("file") MultipartFile file) {
        Family f = service.setFamilyPhoto(id, bytes(file));
        return ResponseEntity.ok().eTag(String.valueOf(f.version())).body(f);
    }

    @DeleteMapping("/product-families/{family_id}/photo")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Take the photo of an item with sizes and colours off (issue #384)",
            operationId = "clearRetailProductFamilyPhoto")
    ResponseEntity<Family> clearFamilyPhoto(@PathVariable("family_id") UUID id) {
        Family f = service.clearFamilyPhoto(id);
        return ResponseEntity.ok().eTag(String.valueOf(f.version())).body(f);
    }

    // ---- Several photos per item (issue #1196, ADR-184, FR-RET-129) -------------------------------------------------

    @GetMapping("/products/{product_id}/photos")
    @RequiresPermission(PhotoAccess.READ)
    @Operation(
            summary = "An item's photos in their order, the first the main photo (issue #1196)",
            operationId = "listRetailProductPhotos")
    PhotoList productPhotos(@PathVariable("product_id") UUID id) {
        return lists.list(Owner.PRODUCT, id);
    }

    @PostMapping(path = "/products/{product_id}/photos", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @ResponseStatus(HttpStatus.CREATED)
    @Operation(
            summary = "Add a photo at the end of an item's photos, up to 8: PNG, JPEG or WebP, 5 MB, re-encoded without"
                    + " metadata (issue #1196)",
            operationId = "addRetailProductPhoto")
    PhotoList addProductPhoto(@PathVariable("product_id") UUID id, @RequestPart("file") MultipartFile file) {
        return lists.add(Owner.PRODUCT, id, bytes(file), null);
    }

    @DeleteMapping("/products/{product_id}/photos/{photo_id}")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Take one photo off an item; the next becomes main when it was the main photo (issue #1196)",
            operationId = "removeRetailProductPhoto")
    PhotoList removeProductPhoto(@PathVariable("product_id") UUID id, @PathVariable("photo_id") UUID photoId) {
        return lists.remove(Owner.PRODUCT, id, photoId);
    }

    @PutMapping(path = "/products/{product_id}/photos/order", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Put an item's photos in a new order; the first becomes the main photo (issue #1196)",
            operationId = "reorderRetailProductPhotos")
    PhotoList reorderProductPhotos(@PathVariable("product_id") UUID id, @Valid @RequestBody OrderRequest body) {
        return lists.reorder(Owner.PRODUCT, id, body.photoIds());
    }

    @PutMapping(path = "/products/{product_id}/photos/main", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Make one of an item's photos the main photo; it moves first (issue #1196)",
            operationId = "setRetailProductMainPhoto")
    PhotoList mainProductPhoto(@PathVariable("product_id") UUID id, @Valid @RequestBody MainRequest body) {
        return lists.makeMain(Owner.PRODUCT, id, body.photoId());
    }

    @GetMapping("/product-families/{family_id}/photos")
    @RequiresPermission(PhotoAccess.READ)
    @Operation(
            summary =
                    "The photos of an item with sizes and colours in their order, each with the colour it shows if any"
                            + " (issue #1196)",
            operationId = "listRetailProductFamilyPhotos")
    PhotoList familyPhotos(@PathVariable("family_id") UUID id) {
        return lists.list(Owner.FAMILY, id);
    }

    @PostMapping(path = "/product-families/{family_id}/photos", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @ResponseStatus(HttpStatus.CREATED)
    @Operation(
            summary = "Add a photo to an item with sizes and colours, up to 8; colour names one of its colours, whose"
                    + " sizes then show it (issue #1196)",
            operationId = "addRetailProductFamilyPhoto")
    PhotoList addFamilyPhoto(
            @PathVariable("family_id") UUID id,
            @RequestPart("file") MultipartFile file,
            @RequestParam(name = "colour", required = false) String colour) {
        return lists.add(Owner.FAMILY, id, bytes(file), colour);
    }

    @DeleteMapping("/product-families/{family_id}/photos/{photo_id}")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Take one photo off an item with sizes and colours (issue #1196)",
            operationId = "removeRetailProductFamilyPhoto")
    PhotoList removeFamilyPhoto(@PathVariable("family_id") UUID id, @PathVariable("photo_id") UUID photoId) {
        return lists.remove(Owner.FAMILY, id, photoId);
    }

    @PutMapping(path = "/product-families/{family_id}/photos/order", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Put the photos of an item with sizes and colours in a new order (issue #1196)",
            operationId = "reorderRetailProductFamilyPhotos")
    PhotoList reorderFamilyPhotos(@PathVariable("family_id") UUID id, @Valid @RequestBody OrderRequest body) {
        return lists.reorder(Owner.FAMILY, id, body.photoIds());
    }

    @PutMapping(path = "/product-families/{family_id}/photos/main", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Make one photo of an item with sizes and colours the main photo (issue #1196)",
            operationId = "setRetailProductFamilyMainPhoto")
    PhotoList mainFamilyPhoto(@PathVariable("family_id") UUID id, @Valid @RequestBody MainRequest body) {
        return lists.makeMain(Owner.FAMILY, id, body.photoId());
    }

    private static byte[] bytes(MultipartFile file) {
        try {
            return file.getBytes();
        } catch (IOException e) {
            throw new ApiException(
                    HttpStatus.BAD_REQUEST, "malformed_request", "Malformed request", "The upload could not be read.");
        }
    }
}
