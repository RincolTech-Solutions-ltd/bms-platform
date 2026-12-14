package com.rincoltech.bms.core.documents.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.documents.DemoFiles;
import com.rincoltech.bms.kernel.TenantContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * FR-DEMO-01 (issue #1106, review of #1109): the reset deletes every object of the demo business, and only of the demo
 * business; any other business is refused and keeps every file.
 */
class DemoFilesIT extends IntegrationTest {

    @Autowired
    DemoFiles files;

    @Autowired
    ObjectStorage storage;

    @Test
    void frDemo01_theDemoBusinessLosesEveryFileAndNoOtherBusinessLosesAny() {
        TestDatabase.Fixture demo = TestDatabase.tenant("demo-files", false);
        TestDatabase.owner()
                .sql("UPDATE tenants SET is_demo = true WHERE id = ?")
                .param(demo.tenantId())
                .update();
        TestDatabase.Fixture other = TestDatabase.tenant("files-kept", false);
        String demoUpload = "tenants/" + demo.tenantId() + "/upload/a.jpg";
        String demoPdf = "tenants/" + demo.tenantId() + "/documents/b.pdf";
        String otherUpload = "tenants/" + other.tenantId() + "/upload/c.jpg";
        for (String key : new String[] {demoUpload, demoPdf, otherUpload}) {
            storage.put(key, new byte[] {1, 2, 3}, "application/octet-stream");
        }

        assertThatThrownBy(() -> TenantContext.callAs(other.tenantId(), files::deleteAll))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("only the demo business");
        assertThat(storage.exists(otherUpload)).isTrue();

        assertThat(TenantContext.callAs(demo.tenantId(), files::deleteAll)).isEqualTo(2);
        assertThat(storage.exists(demoUpload)).isFalse();
        assertThat(storage.exists(demoPdf)).isFalse();
        assertThat(storage.exists(otherUpload)).isTrue();
    }

    @Autowired
    com.rincoltech.bms.retail.demo.internal.DemoShopSeeder seeder;

    @Test
    void frDemo01_theResetItselfDeletesTheDemosFiles() {
        TestDatabase.Fixture demo = TestDatabase.tenant("demo-reset-files", false, true);
        TestDatabase.owner()
                .sql("UPDATE tenants SET is_demo = true WHERE id = ?")
                .param(demo.tenantId())
                .update();
        String receipt = "tenants/" + demo.tenantId() + "/documents/receipt.pdf";
        storage.put(receipt, new byte[] {1}, "application/pdf");

        assertThat(seeder.reset(demo.slug()).filesDeleted()).isEqualTo(1);
        assertThat(storage.exists(receipt)).isFalse();
    }
}
