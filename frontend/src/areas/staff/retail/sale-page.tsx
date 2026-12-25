import { createLazyRoute, getRouteApi, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { OpenSale, keepAllSalesForNext, openedFromAllSales, useSaleTitle } from './sales';
import { Gate } from './ui';

// One sale at its own address, /staff/retail/sales/<id> (issue #336): what a sale number on another screen opens (`SaleLink`).
// It draws the same view All sales opens in place: the lines, payments, documents, returns and the actions on the sale. Its
// crumb is All sales and then the sale's number, which is the title too (issue #1509). Back goes to the list; a person who came by a link
// has See all sales at the end of the page.

/** The page for a sale id. The page tour test draws it before the sale arrives, so its anchors are on the wrapper and the way back. */
export function SalePageView({ saleId, onClose, fromList = false }: { saleId: string; onClose: () => void; /** All sales opened it, so Back finds the list as it was; else a row at the end goes there. */ fromList?: boolean }) {
  const { title, tag } = useSaleTitle(saleId);
  return (
    <Gate screen="salesHistory" title={title ?? 'Sale'} tag={tag}>
      <section aria-label="The sale" data-tour="sale-page-record">
        <OpenSale id={saleId} onClose={onClose} page leave={fromList ? undefined : 'See all sales'} />
      </section>
    </Gate>
  );
}

const route = getRouteApi('/staff/retail/sales/$saleId');

/**
 * The sale page's way back (issue #933): Back, when this is the very entry All sales opened and the list is the entry before
 * it, so the list is found as it was left. Otherwise All sales is opened, with what it kept when that is still today's.
 */
export function useCloseSale(saleId: string) {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    if (openedFromAllSales(saleId, router.state.location.state)) return router.history.back();
    keepAllSalesForNext();
    void navigate({ to: '/staff/retail/sales' });
  };
}

function SalePage() {
  const { saleId } = route.useParams();
  const fromList = useRouterState({ select: (s) => openedFromAllSales(saleId, s.location.state) });
  return <SalePageView saleId={saleId} onClose={useCloseSale(saleId)} fromList={fromList} />;
}

export const Route = createLazyRoute('/staff/retail/sales/$saleId')({ component: SalePage });
