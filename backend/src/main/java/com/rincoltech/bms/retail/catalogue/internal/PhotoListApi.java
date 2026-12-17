package com.rincoltech.bms.retail.catalogue.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/** Request and response bodies of the photo lists of items (issue #1196, ADR-184; chapter 7 section 7.11.20). */
final class PhotoListApi {

    private PhotoListApi() {}

    @Schema(name = "RetailItemPhoto", description = "Issue #1196: one photo of an item's list, in its place")
    record Photo(
            @Schema(description = "Show it with GET /retail/photos/{photo_id}")
            UUID photoId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "The colour of the item's sizes this photo shows; absent for a photo of the whole item")
            String colour,

            @Schema(description = "True for the main photo, always the first")
            boolean main) {}

    @Schema(
            name = "RetailItemPhotoList",
            description = "Issue #1196 (ADR-184): an item's photos in their order; the first is the main photo")
    record PhotoList(
            List<Photo> photos,

            @Schema(description = "The most photos an item may have")
            int limit) {}

    @Schema(
            name = "RetailItemPhotoOrder",
            description = "Every photo of the list once, in the new order; the first is main")
    record OrderRequest(@NotNull @Size(min = 1, max = 64) List<@NotNull UUID> photoIds) {}

    @Schema(name = "RetailItemPhotoMain", description = "The photo to make the main photo; it moves first")
    record MainRequest(@NotNull UUID photoId) {}
}
