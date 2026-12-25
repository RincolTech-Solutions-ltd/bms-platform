import { Covers } from '../covers';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { ActionBar } from '../../../app/ui/ActionBar';
import { CountChips } from '../../../app/ui/CountChips';
import { EmptyState, NoAccess } from '../../../app/ui/EmptyState';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { Hint } from '../../../app/ui/Hint';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { PickOne } from '../../../app/ui/PickOne';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { Segmented } from '../../../app/ui/Segmented';
import { Sheet } from '../../../app/ui/Sheet';
import { Skeleton } from '../../../app/ui/Skeleton';
import { Stepper } from '../../../app/ui/Stepper';
import { SuccessScreen } from '../../../app/ui/SuccessScreen';
import { formatMinor } from '../../../components/money';
import { useStaff } from '../context';

// The component kit page (#520): every control of src/app/ui/kit.css on one staff page, with made-up figures, so a change to the
// kit is reviewed on a phone in one place before phase 3 moves the screens onto it. Administrators only, and not in the menu:
// it is reached by typing /staff/kit. It calls no API.

function Example({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <section className="kit-example" aria-labelledby={`kit-${title}`}>
      <h2 id={`kit-${title}`}>{title}</h2>
      <p className="hint">{about}</p>
      {children}
    </section>
  );
}

const SHOW = [
  { value: 'all', label: 'All items' },
  { value: 'out', label: 'Out of stock' },
  { value: 'low', label: 'Low stock' },
] as const;

const ugx = (minor: number) => formatMinor(minor, 'UGX');

/** A pretend load of `ms`, started again by each new `round`, so the skeleton can be seen on the page. */
function usePretendLoad(ms: number, round: number): boolean {
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (round === 0) return;
    const timer = window.setTimeout(() => setDone(round), ms);
    return () => window.clearTimeout(timer);
  }, [ms, round]);
  return round > done;
}

function SkeletonExample() {
  const [round, setRound] = useState(0);
  const [fresh, setFresh] = useState(0);
  const loading = usePretendLoad(2500, round);
  return (
    <>
      <div className="cluster">
        <button type="button" onClick={() => { setFresh((n) => n + 1); setRound((n) => n + 1); }}>
          Load a new list
        </button>
        <button type="button" disabled={round === 0} onClick={() => setRound((n) => n + 1)}>
          Reload this list
        </button>
      </div>
      <Card>
        <Skeleton key={fresh} loading={loading} rows={3}>
          {round > 0 ? (
            <RowList label="Loaded sales">
              <ListRow title="Sale S-000103" meta="12:10, walk-in buyer" amount={ugx(7000)} />
              <ListRow title="Sale S-000104" meta="12:31, walk-in buyer" amount={ugx(45500)} />
            </RowList>
          ) : (
            <EmptyState text="Press Load a new list. It takes 2.5 seconds." />
          )}
        </Skeleton>
      </Card>
    </>
  );
}

export function KitPage() {
  const { me } = useStaff();
  const [show, setShow] = useState<string>('all');
  const [qty, setQty] = useState('2');
  const [phone, setPhone] = useState('');
  const [buyer, setBuyer] = useState('');
  const [sent, setSent] = useState(false);
  const [paid, setPaid] = useState<number | null>(null);
  const [days, setDays] = useState({ from: '2026-10-01', to: '2026-10-24' });
  const [picking, setPicking] = useState(false);
  const [method, setMethod] = useState('Cash');
  const [done, setDone] = useState(0);
  const [unit, setUnit] = useState('piece');
  const [list, setList] = useState('normal');
  const [part, setPart] = useState('all');
  if (!(me.roles ?? []).some((r) => r.role_key === 'tenant_admin')) {
    return (
      <main>
        <PageTitle title="Component kit" />
        <p className="lead">This page is for administrators.</p>
      </main>
    );
  }
  return (
    <main className="kit-page">
      <PageTitle title="Component kit" />
      <p className="lead">The shared controls every screen will use. The figures are made up.</p>

      <Example title="Segmented" about="Pick one of 2 to 5. Replaces rows of separate buttons.">
        <Segmented label="Show" options={SHOW} value={show} onChange={setShow} />
      </Example>

      <Example title="Segmented with a second line" about="A choice between things that have a price: the unit, then what it costs in this sale.">
        <Segmented label="Sell by" value={unit} onChange={setUnit} options={[
          { value: 'piece', label: 'By the piece', note: ugx(1000) },
          { value: 'carton', label: 'By the carton (24 pieces)', note: ugx(22000) },
        ]} />
      </Example>

      <Example title="PickOne" about="One of a list the shop makes itself. Up to three are in sight; more open a sheet.">
        <PickOne label="Prices for this sale" value={list} onChange={setList} options={[
          { value: 'normal', label: 'Retail' }, { value: 'a', label: 'Sample list A' }, { value: 'b', label: 'Sample list B' }, { value: 'c', label: 'Sample list C' },
        ]} />
      </Example>

      <Example title="CountChips" about="The parts of a list, each with how many it holds.">
        <CountChips label="How it was paid" value={part} onChange={setPart} chips={[
          { value: 'all', label: 'All', count: 20 }, { value: 'cash', label: 'Cash', count: 13 }, { value: 'credit', label: 'Credit', count: 7 },
        ]} />
      </Example>

      <Example title="FoldedRow" about="What a form does not need every time. A tap opens it in place; folded, the row shows what is set.">
        <FoldedRows label="More about this order">
          <FoldedRow label="Buyer" value={buyer.trim() || 'None'}>
            <Field label="Name of the buyer" value={buyer} onChange={(e) => setBuyer(e.target.value)} error={null} />
          </FoldedRow>
          <FoldedRow label="Note" value="None"><p>The fields of this row stand here.</p></FoldedRow>
          <ListRow title="Clear this order" tone="danger" chevron={false} onClick={() => setBuyer('')} />
        </FoldedRows>
      </Example>

      <Example title="Stepper" about="A quantity, from 1 to 99. Tap minus or plus, type a number, or use the arrow keys.">
        <Stepper id="kit-qty" label="Quantity (piece)" name="Sample soap" value={qty} onChange={setQty} min={1} max={99} />
      </Example>

      <Example title="Field" about="The label above, a hint under it, and the error only once you leave the field. Save stays on and takes you to what is missing.">
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setSent(true);
            focusFirstMissing(e.currentTarget);
          }}
        >
          <FieldsNeededNote />
          <Field label="Buyer's name" required autoComplete="name" value={buyer} onChange={(e) => setBuyer(e.target.value)} error={buyer.trim() ? null : "Type the buyer's name."} showError={sent} />
          <Field
            label="Buyer's phone number"
            required
            hint="The receipt is sent here."
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            error={/^0\d{9}$/.test(phone) ? null : 'Type the 10 digits of the number, starting with 0.'}
            showError={sent}
          />
          <button type="submit" className="btn-primary">
            Save the buyer
          </button>
        </form>
      </Example>

      <Example title="MoneyInput" about="Whole shillings on the number keypad, with the commas drawn as you type.">
        <MoneyInput label="Amount paid" hint="What the buyer handed over." valueMinor={paid} onChange={setPaid} error={paid === null ? 'Type the amount paid.' : null} />
      </Example>

      <Example title="ListRow and Card" about="One row style for items, sales and people. The whole row is the target.">
        <Card title="Today's sales">
          <RowList label="Today's sales">
            <ListRow title="Sale S-000101" meta="10:42, walk-in buyer" amount={ugx(12500)} to="/staff/kit" />
            <ListRow title="Sale S-000102" meta="11:05, Sample Buyer" amount={ugx(184000)} tag="Credit" to="/staff/kit" />
            <ListRow title="Sale S-000100" meta="Sample Buyer, due 1 Oct" amount={ugx(96000)} tag="12 days late" tone="warning" to="/staff/kit" />
            <ListRow title="Sample soap" meta="12 left in Main shop" amount={ugx(3000)} />
            <ListRow title="Sample Person" meta="Seller, Main shop" onClick={() => undefined} />
          </RowList>
        </Card>
      </Example>

      <Example title="Sheet" about="A bottom sheet on a phone, a dialog on a wider screen. Swipe it down, press Escape or tap outside to close.">
        <p>
          Paid by <strong>{method}</strong>
        </p>
        <button type="button" onClick={() => setPicking(true)}>
          Change how the buyer paid
        </button>
        <Sheet
          open={picking}
          onClose={() => setPicking(false)}
          title="How did the buyer pay?"
          actions={
            <button type="button" onClick={() => setPicking(false)}>
              Cancel
            </button>
          }
        >
          <RowList label="Ways to pay">
            {['Cash', 'Mobile money', 'Bank'].map((m) => (
              <ListRow key={m} title={m} chevron={false} onClick={() => { setMethod(m); setPicking(false); }} />
            ))}
          </RowList>
        </Sheet>
      </Example>

      <Example title="EmptyState" about="One line and one action, where the list would be.">
        <Card>
          <EmptyState text="No sales today yet." action={{ label: 'Sell', to: '/staff/retail/sale' }} />
        </Card>
      </Example>

      <Example title="NoAccess" about="A page you may not open: who can give access, and a way Home.">
        <Card>
          <NoAccess />
        </Card>
      </Example>

      <Example title="KeyFigure" about="The one key amount of a screen, large, with its label above and its parts under it.">
        <KeyFigure label="Takings today" covers={<Covers place="Test Shop One" days="today" />} value={ugx(232500)} note="14 sales">
          <KeyFigureRow label="Cash" value={ugx(150000)} />
          <KeyFigureRow label="Mobile money" value={ugx(82500)} />
        </KeyFigure>
      </Example>

      <Example title="PeriodButton" about="The days, said in words. A tap opens the usual choices, and More choices has the two dates.">
        <PeriodButton from={days.from} to={days.to} onChange={setDays} />
      </Example>

      <Example title="Hint" about="A help text on one line. The info button shows the rest when it does not fit.">
        <Hint>Every purchase is kept. If you entered one wrongly, open Correct this purchase, then enter it again with the right quantity.</Hint>
      </Example>

      <Example title="ActionBar" about="The main action: brand filled, and on a phone stuck full width to the bottom of the form.">
        <ActionBar>
          <button type="button" className="rt-primary">Save expense</button>
        </ActionBar>
      </Example>

      <Example title="Skeleton" about="Nothing for the first second, then grey rows. A reload keeps the list on the screen.">
        <SkeletonExample />
      </Example>

      <Example title="SuccessScreen" about="After a sale or a payment: the check, the amount, then what to do next.">
        <button type="button" onClick={() => setDone((n) => n + 1)}>
          Draw the check again
        </button>
        <Card>
          <SuccessScreen
            key={done}
            focus={done > 0}
            level={2}
            title="Sale recorded"
            amount={ugx(57500)}
            detail="Paid by mobile money. Receipt S-000105."
            actions={[
              { label: 'New sale', onClick: () => setDone((n) => n + 1) },
              { label: 'Send the receipt', onClick: () => setDone((n) => n + 1) },
            ]}
          />
        </Card>
      </Example>
    </main>
  );
}

export const Route = createLazyRoute('/staff/kit')({ component: KitPage });
