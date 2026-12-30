import { createRoot } from 'react-dom/client';
import { CustomerFound } from '../src/areas/staff/retail/customer-picker';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page customer-found.layout.test.ts lays out in a real browser (issue #1756): the question about a customer the server had with
// another phone, under the fields of a credit sale. ?font= scales the root font size. Nothing is fetched; names and numbers are invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="app-shell"><div className="app-content"><main>
    <form className="sale-form">
      <fieldset>
        <legend>Customer from the list</legend>
        <label htmlFor="n">Customer name</label>
        <input id="n" defaultValue="Test Customer 09" />
        <label htmlFor="p">Phone (optional)</label>
        <input id="p" defaultValue="0701 000 222" />
        <CustomerFound customer={{ id: 'b9', name: 'Test Customer 09', contact: '0772 000 111' }} typed="0701 000 222" onUse={() => undefined} onAnother={() => undefined} />
      </fieldset>
    </form>
  </main></div></div>,
);
