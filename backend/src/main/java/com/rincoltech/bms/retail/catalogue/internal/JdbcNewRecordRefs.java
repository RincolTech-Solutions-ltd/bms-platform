package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** {@link NewRecordRefs} on {@code retail_new_record_refs} (V161, issue #1055, ADR-153). */
@Service
class JdbcNewRecordRefs implements NewRecordRefs {

    private final JdbcClient jdbc;

    JdbcNewRecordRefs(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<UUID> lock(Kind kind, UUID clientRef) {
        jdbc.sql(
                        "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant_id') || ':retail.new_record_ref:'"
                                + " || ?::text, 0))")
                .param(clientRef.toString())
                .query(rs -> {});
        if (!records(kind, List.of(clientRef)).isEmpty()) {
            throw taken();
        }
        Optional<Row> row = jdbc.sql("SELECT kind, record_id FROM retail_new_record_refs WHERE client_ref = :ref")
                .param("ref", clientRef)
                .query((rs, n) -> new Row(rs.getString(1), rs.getObject(2, UUID.class)))
                .optional();
        if (row.isPresent() && !row.get().kind().equals(kind.code())) {
            throw taken();
        }
        return row.map(Row::recordId);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void keep(Kind kind, UUID clientRef, UUID recordId) {
        jdbc.sql("""
                        INSERT INTO retail_new_record_refs (tenant_id, client_ref, kind, record_id, created_by)
                        VALUES (current_setting('app.tenant_id')::uuid, :ref, :kind, :recordId, :by)
                        """)
                .param("ref", clientRef)
                .param("kind", kind.code())
                .param("recordId", recordId)
                .param("by", CurrentPrincipal.require().userId())
                .update();
    }

    @Override
    public Map<UUID, UUID> resolve(Kind kind, Collection<UUID> ids) {
        Set<UUID> asked = new HashSet<>(ids);
        asked.remove(null);
        if (asked.isEmpty()) {
            return Map.of();
        }
        Map<UUID, UUID> out = new HashMap<>();
        jdbc.sql(
                        "SELECT client_ref, record_id FROM retail_new_record_refs WHERE kind = :kind AND client_ref = ANY(:ids)")
                .param("kind", kind.code())
                .param("ids", asked.toArray(UUID[]::new))
                .query(rs -> {
                    out.put(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class));
                });
        if (!out.isEmpty()) {
            out.keySet().removeAll(records(kind, out.keySet()));
        }
        return out;
    }

    /** The ids among {@code ids} that are records of {@code kind} in this business. */
    private Set<UUID> records(Kind kind, Collection<UUID> ids) {
        // The table is the kind's own constant, never a value from a request.
        return new HashSet<>(jdbc.sql("SELECT id FROM " + kind.table() + " WHERE id = ANY(:ids)")
                .param("ids", ids.toArray(UUID[]::new))
                .query(UUID.class)
                .list());
    }

    private static ApiException taken() {
        return ApiException.validation(List.of(new FieldProblem(
                "client_ref",
                CLIENT_REF_TAKEN,
                "This temporary id is already used by another record. Send a new one.")));
    }

    private record Row(String kind, UUID recordId) {}
}
