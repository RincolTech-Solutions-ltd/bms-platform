package com.rincoltech.bms.core.documents.internal;

import com.rincoltech.bms.core.documents.DemoFiles;
import com.rincoltech.bms.kernel.TenantContext;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/** {@link DemoFiles}: lists the demo business's prefix and deletes it in batches, as the orphan sweep does. */
@Service
class DemoFilesService implements DemoFiles {

    static final int BATCH = 500;

    private final ObjectStorage storage;
    private final JdbcClient jdbc;
    private final TransactionTemplate transactions;

    DemoFilesService(ObjectStorage storage, JdbcClient jdbc, PlatformTransactionManager transactionManager) {
        this.storage = storage;
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setReadOnly(true);
    }

    @Override
    public int deleteAll() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("the demo files are deleted outside any transaction");
        }
        UUID tenant = TenantContext.current().orElseThrow(() -> new IllegalStateException("no business is bound"));
        // Row-level security shows the bound business's own row only.
        boolean demo = Boolean.TRUE.equals(transactions.execute(s -> jdbc.sql("SELECT is_demo FROM tenants")
                .query(Boolean.class)
                .optional()
                .orElse(false)));
        if (!demo) {
            throw new IllegalStateException("only the demo business's files are deleted");
        }
        String prefix = "tenants/" + tenant + "/";
        // Listed first, then deleted: the demo's prefix is small (uploads are refused there) and no listing stays open.
        List<String> keys;
        try (var listed = storage.list(prefix)) {
            keys = listed.map(ObjectStorage.Listed::key).toList();
        }
        int deleted = 0;
        for (int from = 0; from < keys.size(); from += BATCH) {
            List<String> batch = keys.subList(from, Math.min(keys.size(), from + BATCH));
            deleted += batch.size() - storage.deleteAll(List.copyOf(batch)).size();
        }
        return deleted;
    }
}
