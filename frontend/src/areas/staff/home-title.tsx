import { useIsPhone } from '../../components/side-menu';

/**
 * The title of a start page (Home, Retail). On a phone the tab at the bottom names it, so it is only for a screen reader and what
 * needs the person today starts right under the one-row bar (ADR-216).
 */
export function HomeTitle({ title, tour }: { title: string; tour: string }) {
  if (useIsPhone()) return <h1 className="visually-hidden">{title}</h1>;
  return (
    <div className="page-header" data-tour={tour}>
      <h1>{title}</h1>
    </div>
  );
}
