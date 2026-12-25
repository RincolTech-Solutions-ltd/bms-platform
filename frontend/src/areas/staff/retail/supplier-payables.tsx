import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { retail, type SupplierPayables, type SupplierPayablesRow } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { useAddressRecord } from '../../../app/back';
import { ActionBar } from '../../../app/ui/ActionBar';
import { Figures } from '../../../app/ui/Figures';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { usePlace } from './cash-records';
import { DrillTrail, useMissingChoice } from './drill-ui';
import { AddButton, ScreenLink } from './screen-link';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { SkeletonList } from '../../../components/states';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { canUse, capabilityOn } from './permissions';
import { AGEING_COLUMNS } from './payables-state';
import { Gate, Problem, Money, money, useIsPhone } from './ui';
import { Hint } from '../../../app/ui/Hint';
import { ExportButton } from '../../../app/ui/ExportButton';

// What I owe suppliers (ADR-033, issue #198; under the Money tab without any capability since issue #557, ADR-084): one balance per
// supplier, from what was bought on credit in Buy stock (and, with the purchasing capability, supplier invoices) less what was
// paid, with the total. Each supplier is one row that opens with Pay and Statement (issue #1513). With the purchasing capability the page also splits what is owed by
// how late it is (not yet due, 1 to 30, 31 to 60, 61 to 90 and over 90 days past the due date) and shows the goods received and
// not yet invoiced beside it.

const NOT_INVOICED_HINT = 'Goods you have received and not yet been billed for (in accounts, goods received not invoiced).';

function PayLink({ row }: { row: SupplierPayablesRow }) {
  return (
    <Link to="/staff/retail/supplier-payments/new" search={{ supplier: row.supplier_id } as never} aria-label={`Pay ${row.supplier_name}`}>
      {row.supplier_name}
    </Link>
  );
}

/** One supplier owed something, opened from its row: what is owed and how late it is, Pay in the bar, then the statement and the supplier. */
function OneSupplier({ row, purchasing, details, onClose }: { row: SupplierPayablesRow; purchasing: boolean; /** The person may open the supplier's own page. */ details: boolean; onClose: () => void }) {
  const id = row.supplier_id ?? '';
  return (
    <>
      <DrillTrail crumbs={[{ key: id, label: row.supplier_name ?? 'Supplier' }]} onRoot={onClose} onJump={() => undefined} backButton={false} />
      <section aria-label={row.supplier_name} className="sale-detail" data-testid={`payable-${id}`}>
        <KeyFigure label={`You owe ${row.supplier_name ?? 'this supplier'}`} covers="one record" value={money(row.owed_minor ?? 0)} />
        {purchasing && <HowLate row={row} />}
        <Card>
          <RowList label={`More about ${row.supplier_name ?? 'this supplier'}`}>
            <ListRow title="Statement" meta="Everything bought and paid" to={`/staff/retail/suppliers/${id}/statement`} />
            {details && <ListRow title="Phone and details" to={`/staff/retail/catalogue/suppliers/${id}`} />}
          </RowList>
        </Card>
        <ActionBar><Link className="btn rt-primary" to="/staff/retail/supplier-payments/new" search={{ supplier: id } as never} aria-label={`Pay ${row.supplier_name}`}>Pay</Link></ActionBar>
      </section>
    </>
  );
}

/** What is owed by how late it is, and the goods received that no invoice has come for. */
function HowLate({ row }: { row: Omit<SupplierPayablesRow, 'supplier_id' | 'supplier_name'> }) {
  return (
    <>
      <Figures label="How late it is" rows={[...AGEING_COLUMNS.map((c) => ({ label: c.label, value: money(row[c.key] ?? 0) })), { label: 'Received, not invoiced', value: money(row.unbilled_receipts_minor ?? 0) }]} />
      <p className="hint">{NOT_INVOICED_HINT}</p>
    </>
  );
}

const lateMinor = (r: SupplierPayablesRow) => (r.days1_to30_minor ?? 0) + (r.days31_to60_minor ?? 0) + (r.days61_to90_minor ?? 0) + (r.over90_minor ?? 0);

/** Every supplier as one row, the most owed first; a row opens the supplier here. */
function SupplierRows({ rows, purchasing, onWho }: { rows: SupplierPayablesRow[]; purchasing: boolean; onWho?: (id: string) => void }) {
  return (
    <Card>
      <RowList label="Suppliers you owe">
        {[...rows].sort((a, b) => (b.owed_minor ?? 0) - (a.owed_minor ?? 0)).map((row) => {
          const late = purchasing ? lateMinor(row) : 0;
          const waiting = purchasing ? row.unbilled_receipts_minor ?? 0 : 0;
          return (
            <ListRow
              key={row.supplier_id} title={row.supplier_name} amount={money(row.owed_minor ?? 0)}
              meta={waiting > 0 ? `${money(waiting)} received, not invoiced` : undefined} tag={late > 0 ? `${money(late)} late` : undefined} tone={late > 0 ? 'warning' : undefined}
              onClick={onWho && (() => onWho(row.supplier_id ?? ''))}
            />
          );
        })}
      </RowList>
    </Card>
  );
}

interface Opened { who?: string | null; details?: boolean; onWho?: (id: string) => void; onClose?: () => void }

/** What every supplier is owed, first on the page: the sum, the shops it covers and the day. */
function OwedInAll({ report }: { report: SupplierPayables }) {
  return (
    <div data-testid="payables-total">
      <KeyFigure label="You owe suppliers" covers={<Covers of={report.covers} days={asOf(report.as_of)} />} value={money(report.totals?.owed_minor ?? 0)} />
    </div>
  );
}

/** Without the purchasing capability: the total first, then each supplier owed something as one row, which opens with Pay and Statement. */
export function OwedList({ report, who = null, details = false, onWho, onClose = () => undefined }: { report: SupplierPayables } & Opened) {
  const suppliers = (report.suppliers ?? []).filter((r) => (r.owed_minor ?? 0) > 0);
  const one = who === null ? undefined : (report.suppliers ?? []).find((r) => r.supplier_id === who);
  if (one) return <OneSupplier row={one} purchasing={false} details={details} onClose={onClose} />;
  return (
    <section aria-label={WORDS.whatIOweSuppliers} data-testid="payables-report" data-tour="payables-report">
      <OwedInAll report={report} />
      {suppliers.length === 0 ? (
        <p className="empty-state">You owe no supplier anything. Stock bought {WORDS.onCredit.toLowerCase()} in {WORDS.buyStock} shows here.</p>
      ) : (
        <SupplierRows rows={suppliers} purchasing={false} onWho={onWho} />
      )}
    </section>
  );
}

/** The report: a table on a wide screen, a row for each supplier on a phone. */
export function PayablesReport({ report, phone = false, who = null, details = false, onWho, onClose = () => undefined }: { report: SupplierPayables; phone?: boolean } & Opened) {
  const suppliers = report.suppliers ?? [];
  const totals = report.totals ?? {};
  const one = phone && who !== null ? suppliers.find((r) => r.supplier_id === who) : undefined;
  if (one) return <OneSupplier row={one} purchasing details={details} onClose={onClose} />;
  return (
    <section aria-label="What you owe suppliers" data-testid="payables-report" data-tour="payables-report">
      <OwedInAll report={report} />
      {!phone && <p className="hint">Tap a supplier&apos;s name to pay them.</p>}
      {suppliers.length === 0 && <p className="empty-state">You owe no supplier anything, and no goods are waiting for an invoice.</p>}
      {suppliers.length > 0 && phone && (
        <>
          <SupplierRows rows={suppliers} purchasing onWho={onWho} />
          <div data-testid="payables-totals"><h2>All suppliers, by how late it is</h2><HowLate row={totals} /></div>
        </>
      )}
      {suppliers.length > 0 && !phone && (
        <div className="table-wrap" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>Supplier</th>
                {AGEING_COLUMNS.map((c) => <th key={c.key} className="num">{c.label}</th>)}
                <th className="num">Owed in all</th>
                <th className="num">Received, not invoiced</th>
              </tr>
            </thead>
            <tbody>
              {suppliers.map((row) => (
                <tr key={row.supplier_id} data-testid={`payable-${row.supplier_id}`}>
                  <td><PayLink row={row} /> <Link to="/staff/retail/suppliers/$supplierId/statement" params={{ supplierId: row.supplier_id ?? '' }} aria-label={`Statement of ${row.supplier_name}`}>Statement</Link></td>
                  {AGEING_COLUMNS.map((c) => <td key={c.key} className="num"><Money minor={row[c.key] ?? 0} /></td>)}
                  <td className="num"><strong><Money minor={row.owed_minor ?? 0} /></strong></td>
                  <td className="num"><Money minor={row.unbilled_receipts_minor ?? 0} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr data-testid="payables-totals">
                <td><strong>All suppliers</strong></td>
                {AGEING_COLUMNS.map((c) => <td key={c.key} className="num"><strong><Money minor={totals[c.key] ?? 0} /></strong></td>)}
                <td className="num"><strong><Money minor={totals.owed_minor ?? 0} /></strong></td>
                <td className="num"><strong><Money minor={totals.unbilled_receipts_minor ?? 0} /></strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {suppliers.length > 0 && !phone && <p className="hint">Received, not invoiced: {NOT_INVOICED_HINT}</p>}
    </section>
  );
}

export function SupplierPayablesPage() {
  const { me } = useStaff();
  const phone = useIsPhone();
  const purchasing = capabilityOn(me, 'retail', 'purchasing');
  const report = useQuery({ queryKey: ['retail', 'supplier-payables'], queryFn: () => retail.supplierPayables(), enabled: canUse(me, 'supplierPayables') });
  useSaysCovers(report.data?.covers);
  const [who, openWho, closeWho] = useAddressRecord('who');
  const inOne = who !== null && (phone || !purchasing) && (report.data?.suppliers ?? []).some((r) => r.supplier_id === who);
  useMissingChoice(who !== null && !inOne, { settled: report.data !== undefined && !report.isFetching, fetchNextPage: () => undefined }, closeWho);
  const place = usePlace(who ?? '');
  const opened = { who, details: canUse(me, 'suppliers'), onWho: (id: string) => { place.leave(); openWho(id); }, onClose: closeWho };
  return (
    <Gate screen="supplierPayables" title={WORDS.whatIOweSuppliers}>
      <ExportButton exportKey="retail.export.supplier_payables" what="what you owe each supplier" params={{}} />
      {report.isPending && <SkeletonList label="Loading what you owe" />}
      <Problem error={report.error} />
      {report.data && (purchasing ? <PayablesReport report={report.data} phone={phone} {...opened} /> : <OwedList report={report.data} {...opened} />)}
      {!inOne && (
        <>
          <div data-tour="payables-links">
            <ScreenLink screen="supplierPayments" to="/staff/retail/supplier-payments">Supplier payments</ScreenLink>
            {purchasing && <ScreenLink screen="supplierBills" to="/staff/retail/supplier-bills">Supplier invoices</ScreenLink>}
          </div>
          <Hint tour="payables-help">
            {purchasing
              ? `Everything you owe suppliers, by how late it is. It counts supplier invoices and stock bought ${WORDS.onCredit.toLowerCase()} in ${WORDS.buyStock}.`
              : `What each supplier is owed for stock bought ${WORDS.onCredit.toLowerCase()} in ${WORDS.buyStock}, less what you paid them.`}
          </Hint>
          <AddButton screen="supplierPayments" to="/staff/retail/supplier-payments/new" label={WORDS.payASupplier} />
        </>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/supplier-payables')({ component: SupplierPayablesPage });
