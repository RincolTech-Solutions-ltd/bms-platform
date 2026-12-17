package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import tools.jackson.databind.JsonNode;

/**
 * Several photos per item (issue #1196 slice 1, ADR-184, FR-RET-129): an ordered list of up to eight photos, the first
 * the main photo kept in step with {@code photo_id}; add, take off, reorder and make main; a photo per colour of an
 * item with sizes, which that colour's sizes show; another business finds none of it; only the catalogue manager
 * changes it. Every image is drawn here in code, every name is made up.
 */
class RetailItemPhotoListIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-photo-list", false, true);
        api = new RetailTestSupport(http, t);
    }

    /** A plain picture of its own size and shade, so every upload is a different file. */
    static byte[] png(int n) throws IOException {
        BufferedImage image = new BufferedImage(100 + n, 100, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(new Color(20 * n % 255, 40, 90));
        g.fillRect(0, 0, 100 + n, 100);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    ResponseEntity<JsonNode> add(RetailTestSupport as, String path, byte[] bytes, String colour, String permissions) {
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("file", new ByteArrayResource(bytes) {
            @Override
            public String getFilename() {
                return "photo.png";
            }
        });
        if (colour != null) {
            form.add("colour", colour);
        }
        HttpHeaders h = as.headers(permissions, "*", Map.of());
        h.setContentType(MediaType.MULTIPART_FORM_DATA);
        return http.exchange(
                RetailTestSupport.BASE + path + "/photos", HttpMethod.POST, new HttpEntity<>(form, h), JsonNode.class);
    }

    String added(String path, int n) throws IOException {
        ResponseEntity<JsonNode> r = add(api, path, png(n), null, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode photos = r.getBody().get("photos");
        return photos.get(photos.size() - 1).get("photo_id").asString();
    }

    static List<String> ids(JsonNode list) {
        List<String> out = new ArrayList<>();
        for (JsonNode p : list.get("photos")) {
            out.add(p.get("photo_id").asString());
        }
        return out;
    }

    ResponseEntity<JsonNode> put(RetailTestSupport as, String path, Object body, String permissions) {
        return as.call(HttpMethod.PUT, path, body, permissions, "*", Map.of());
    }

    @Test
    void frRet129AnItemKeepsItsPhotosInOrderAndTheFirstIsTheMainPhotoItShows() throws IOException {
        UUID item = api.product("LIST-1", 1_000, 2_000);
        String path = "/products/" + item;
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).isEmpty();
        String a = added(path, 1);
        String b = added(path, 2);
        String c = added(path, 3);

        JsonNode list = api.get(path + "/photos", SALES).getBody();
        assertThat(ids(list)).containsExactly(a, b, c);
        assertThat(list.get("limit").asInt()).isEqualTo(8);
        assertThat(list.get("photos").get(0).get("main").asBoolean()).isTrue();
        assertThat(list.get("photos").get(1).get("main").asBoolean()).isFalse();
        // The main photo is what every list and picker shows, as before.
        assertThat(api.get(path, ADMIN).getBody().get("photo_id").asString()).isEqualTo(a);

        ResponseEntity<JsonNode> reordered =
                put(api, path + "/photos/order", Map.of("photo_ids", List.of(c, a, b)), ADMIN);
        assertThat(reordered.getStatusCode()).as("%s", reordered.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(ids(reordered.getBody())).containsExactly(c, a, b);
        assertThat(api.get(path, ADMIN).getBody().get("photo_id").asString()).isEqualTo(c);

        ResponseEntity<JsonNode> main = put(api, path + "/photos/main", Map.of("photo_id", b), ADMIN);
        assertThat(ids(main.getBody())).containsExactly(b, c, a);
        assertThat(api.get(path, ADMIN).getBody().get("photo_id").asString()).isEqualTo(b);

        ResponseEntity<JsonNode> removed =
                api.call(HttpMethod.DELETE, path + "/photos/" + b, null, ADMIN, "*", Map.of());
        assertThat(removed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ids(removed.getBody())).containsExactly(c, a);
        assertThat(api.get(path, ADMIN).getBody().get("photo_id").asString()).isEqualTo(c);
        // A photo taken off is still a file the business keeps, as every document is, but no longer on the list.
        assertThat(api.call(HttpMethod.DELETE, path + "/photos/" + b, null, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        // An order that leaves a photo out, names one twice or names another is refused, and nothing moves.
        ResponseEntity<JsonNode> short_ = put(api, path + "/photos/order", Map.of("photo_ids", List.of(a)), ADMIN);
        assertThat(short_.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(short_.getBody().get("code").asString()).isEqualTo("photo_order_mismatch");
        assertThat(put(api, path + "/photos/order", Map.of("photo_ids", List.of(a, a)), ADMIN)
                        .getBody()
                        .get("code")
                        .asString())
                .isEqualTo("photo_order_mismatch");
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).containsExactly(c, a);

        // Every photo taken off: the item shows none and reads as an item without a photo.
        api.call(HttpMethod.DELETE, path + "/photos/" + c, null, ADMIN, "*", Map.of());
        api.call(HttpMethod.DELETE, path + "/photos/" + a, null, ADMIN, "*", Map.of());
        assertThat(api.get(path, ADMIN).getBody().has("photo_id")).isFalse();
    }

    @Test
    void frRet129AnItemHasAtMostEightPhotos() throws IOException {
        UUID item = api.product("LIST-2", 1_000, 2_000);
        String path = "/products/" + item;
        for (int i = 0; i < 8; i++) {
            added(path, i);
        }
        ResponseEntity<JsonNode> ninth = add(api, path, png(9), null, ADMIN);
        assertThat(ninth.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(ninth.getBody().get("code").asString()).isEqualTo("photo_limit_reached");
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).hasSize(8);
        // The single photo route of ADR-053 replaces the main photo, so a full list stays at eight.
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("file", new ByteArrayResource(png(10)) {
            @Override
            public String getFilename() {
                return "photo.png";
            }
        });
        HttpHeaders h = api.headers(ADMIN, "*", Map.of());
        h.setContentType(MediaType.MULTIPART_FORM_DATA);
        ResponseEntity<JsonNode> replaced = http.exchange(
                RetailTestSupport.BASE + path + "/photo", HttpMethod.POST, new HttpEntity<>(form, h), JsonNode.class);
        assertThat(replaced.getStatusCode()).as("%s", replaced.getBody()).isEqualTo(HttpStatus.OK);
        List<String> after = ids(api.get(path + "/photos", ADMIN).getBody());
        assertThat(after)
                .hasSize(8)
                .first()
                .isEqualTo(replaced.getBody().get("photo_id").asString());
        // Taking the main photo off by that route makes the next one main.
        ResponseEntity<JsonNode> cleared = api.call(HttpMethod.DELETE, path + "/photo", null, ADMIN, "*", Map.of());
        assertThat(cleared.getBody().get("photo_id").asString()).isEqualTo(after.get(1));
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).hasSize(7);
    }

    /** A made-up bed sheet in Single and Double, Red and Blue: four sizes and colours. */
    JsonNode bedSheet() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", "Test Bed Sheet");
        body.put("category_id", api.category("Test Bedding"));
        body.put("unit_id", api.unit("test-piece"));
        body.put("cost_minor", 10_000);
        body.put("sell_minor", 25_000);
        body.put("sizes", List.of("Single", "Double"));
        body.put("colours", List.of("Red", "Blue"));
        ResponseEntity<JsonNode> made = api.post("/product-families", body, ADMIN);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        return made.getBody();
    }

    ResponseEntity<JsonNode> recolour(String productId, String colour) {
        String etag = api.get("/products/" + productId, ADMIN).getHeaders().getETag();
        return api.call(
                HttpMethod.PATCH,
                "/products/" + productId,
                Map.of("variant_colour", colour),
                ADMIN,
                "*",
                Map.of("If-Match", etag));
    }

    @Test
    void frRet129AColourPhotoIsShownByThatColoursSizesAndAnUnknownColourIsRefused() throws IOException {
        String family = bedSheet().get("id").asString();
        String path = "/product-families/" + family;
        String whole = added(path, 1);
        ResponseEntity<JsonNode> red = add(api, path, png(2), "red", ADMIN);
        assertThat(red.getStatusCode()).as("%s", red.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode redPhoto = red.getBody().get("photos").get(1);
        String redId = redPhoto.get("photo_id").asString();
        // Kept in the spelling the item's sizes use.
        assertThat(redPhoto.get("colour").asString()).isEqualTo("Red");
        assertThat(red.getBody().get("photos").get(0).has("colour")).isFalse();

        for (JsonNode v : api.get(path, ADMIN).getBody().get("variants")) {
            String colour = v.get("variant").get("colour").asString();
            String shown = v.get("item_photo_id").asString();
            assertThat(shown).as(colour).isEqualTo(colour.equals("Red") ? redId : whole);
        }
        assertThat(api.get(path, ADMIN).getBody().get("photo_id").asString()).isEqualTo(whole);

        ResponseEntity<JsonNode> green = add(api, path, png(3), "Green", ADMIN);
        assertThat(green.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(green.getBody().toString()).contains("unknown_colour");
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).containsExactly(whole, redId);
    }

    @Test
    void frRet129AColourRenamedOnItsLastSizeTakesItsPhotosWithIt() throws IOException {
        JsonNode sheet = bedSheet();
        String path = "/product-families/" + sheet.get("id").asString();
        String whole = added(path, 1);
        String red = add(api, path, png(2), "Red", ADMIN)
                .getBody()
                .get("photos")
                .get(1)
                .get("photo_id")
                .asString();
        List<String> reds = new ArrayList<>();
        for (JsonNode v : sheet.get("variants")) {
            if (v.get("variant").get("colour").asString().equals("Red")) {
                reds.add(v.get("id").asString());
            }
        }
        assertThat(reds).hasSize(2);

        // One Red size renamed: the other is still Red, so the photo stays Red and the renamed size shows the main
        // photo.
        ResponseEntity<JsonNode> first = recolour(reds.get(0), "Crimson");
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(first.getBody().get("item_photo_id").asString()).isEqualTo(whole);
        assertThat(api.get(path + "/photos", ADMIN)
                        .getBody()
                        .get("photos")
                        .get(1)
                        .get("colour")
                        .asString())
                .isEqualTo("Red");

        // The last Red size renamed: the photo follows, and both sizes of the new colour show it (case ignored).
        assertThat(recolour(reds.get(1), "crimson").getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode list = api.get(path + "/photos", ADMIN).getBody();
        assertThat(ids(list)).containsExactly(whole, red);
        assertThat(list.get("photos").get(1).get("colour").asString()).isEqualTo("crimson");
        for (String id : reds) {
            assertThat(api.get("/products/" + id, ADMIN)
                            .getBody()
                            .get("item_photo_id")
                            .asString())
                    .isEqualTo(red);
        }
    }

    @Test
    void frRet129AnItemOrAnItemWithSizesDeletedTakesItsPhotoRowsAndKeepsTheDocuments() {
        UUID tenant = t.tenantId();
        UUID category = api.category("Test Cascade");
        UUID unit = api.unit("test-cascade-piece");
        UUID product = UUID.randomUUID();
        UUID family = UUID.randomUUID();
        var owner = TestDatabase.owner();
        owner.sql("""
                        INSERT INTO retail_products (id, tenant_id, code, description, category_id, unit_id, cost_minor,
                                                     sell_minor, currency)
                        VALUES (?, ?, 'CASCADE-1', 'Test Cascade Pillow', ?, ?, 1, 2, 'UGX')
                        """).params(product, tenant, category, unit).update();
        owner.sql("""
                        INSERT INTO retail_product_families (id, tenant_id, name, base_code, category_id, unit_id)
                        VALUES (?, ?, 'Test Cascade Sheet', 'CASCADE-S', ?, ?)
                        """).params(family, tenant, category, unit).update();
        List<UUID> documents = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            UUID document = UUID.randomUUID();
            documents.add(document);
            owner.sql("""
                            INSERT INTO documents (id, tenant_id, doc_type, subject_type, subject_id, object_key,
                                                   content_type, size_bytes, sha256)
                            VALUES (?, ?, 'upload', 'retail.item_photo', ?, ?, 'image/png', 5, repeat('3', 64))
                            """)
                    .params(
                            document,
                            tenant,
                            i < 2 ? product : family,
                            "tenants/" + tenant + "/upload/cascade/" + document + ".png")
                    .update();
            owner.sql("INSERT INTO retail_item_photos (id, tenant_id, " + (i < 2 ? "product_id" : "family_id")
                            + ", document_id, position) VALUES (?, ?, ?, ?, ?)")
                    .params(UUID.randomUUID(), tenant, i < 2 ? product : family, document, i % 2)
                    .update();
        }

        owner.sql("DELETE FROM retail_products WHERE id = ?").param(product).update();
        assertThat(owner.sql("SELECT count(*) FROM retail_item_photos WHERE product_id = ?")
                        .param(product)
                        .query(Long.class)
                        .single())
                .isZero();
        assertThat(owner.sql("SELECT count(*) FROM retail_item_photos WHERE family_id = ?")
                        .param(family)
                        .query(Long.class)
                        .single())
                .isEqualTo(2L);

        owner.sql("DELETE FROM retail_product_families WHERE id = ?")
                .param(family)
                .update();
        assertThat(owner.sql("SELECT count(*) FROM retail_item_photos WHERE family_id = ?")
                        .param(family)
                        .query(Long.class)
                        .single())
                .isZero();
        // The files are documents of the business and stay until the business itself is removed.
        for (UUID document : documents) {
            assertThat(owner.sql("SELECT count(*) FROM documents WHERE id = ?")
                            .param(document)
                            .query(Long.class)
                            .single())
                    .isEqualTo(1L);
        }
    }

    @Test
    void nfrIso05AnotherBusinessFindsNoneOfAnItemsPhotosAndOnlyTheCatalogueManagerChangesThem() throws IOException {
        UUID item = api.product("LIST-3", 1_000, 2_000);
        String path = "/products/" + item;
        String a = added(path, 1);
        String b = added(path, 2);

        TestDatabase.Fixture other = TestDatabase.tenant("retail-photo-list-b", false, true);
        RetailTestSupport stranger = new RetailTestSupport(http, other);
        assertThat(stranger.get(path + "/photos", ADMIN).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(add(stranger, path, png(3), null, ADMIN).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(stranger.call(HttpMethod.DELETE, path + "/photos/" + a, null, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(put(stranger, path + "/photos/order", Map.of("photo_ids", List.of(b, a)), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(put(stranger, path + "/photos/main", Map.of("photo_id", b), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        // The other business's own item cannot take this business's photo either.
        UUID theirs = stranger.product("LIST-3B", 1_000, 2_000);
        assertThat(put(stranger, "/products/" + theirs + "/photos/main", Map.of("photo_id", a), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(ids(api.get(path + "/photos", ADMIN).getBody())).containsExactly(a, b);

        // A seller sees the list; only retail.catalogue.manage changes it; without retail.stock.read there is no list.
        assertThat(api.get(path + "/photos", SALES).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(add(api, path, png(4), null, SALES).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.call(HttpMethod.DELETE, path + "/photos/" + a, null, SALES, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(put(api, path + "/photos/order", Map.of("photo_ids", List.of(b, a)), SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(put(api, path + "/photos/main", Map.of("photo_id", b), SALES).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.get(path + "/photos", "retail.sale.read").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.get("/products/" + UUID.randomUUID() + "/photos", ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }
}
