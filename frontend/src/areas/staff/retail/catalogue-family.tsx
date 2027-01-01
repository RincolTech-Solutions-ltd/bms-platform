import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChangedMeanwhile, inWords, isStale, useEditForm } from '../../../app/ui/edit-form';
import { retail, type Family, type Product } from '../../../api/retail';
import { planVariants, splitOptions, variantKey, variantLabel } from '../../../api/retail-variants';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { PriceForm } from './catalogue-products';
import { OptionBoxes, VariantPreview, linesOf, previewProblem, usePreview } from './catalogue-variants';
import { ItemPhoto, PhotoEditor, shownPhoto } from './item-photo';
import { ItemPhotoHero, PhotoGallery } from './item-gallery';
import { showQty } from './maths';
import { qtyWords } from './units-state';
import { BranchLink, ScreenLink } from './screen-link';
import { CategoryPicker } from './category-picker';
import { ScreenToast } from './toast';
import { ClosedNotCounted, Gate, Problem, money, useCostAccess, useProfitAccess, useToast, reloadIfStale } from './ui';
import { WORDS } from '../../../app/glossary';
import { Hint } from '../../../app/ui/Hint';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';

// The page of an item with sizes and colours (issue #384, FR-RET-51, FR-RET-52): every size and colour with its code, price and
// stock, the item's stock per shop and store and in all (every variant together, over the branches the person may see), more
// sizes or colours, a new name or category for all of them at once, and the price and details of one size. The links lead to the
// screens that work on each size as an item of its own: sell, restock, move stock, count stock.

const route = getRouteApi('/staff/retail/catalogue/products/sizes/$familyId');

const CATALOGUE = 'retail.catalogue.manage';
const PRICE = 'retail.price.edit';

export function FamilyPage() {
  const { familyId } = route.useParams();
  return <FamilyScreen familyId={familyId} />;
}

type Editing = { kind: 'price' | 'variant'; product: Product } | null;

export function FamilyScreen({ familyId }: { familyId: string }) {
  const { me } = useStaff();
  const canCost = useCostAccess();
  const { show, toast } = useToast();
  const [editing, setEditing] = useState<Editing>(null);
  const family = useQuery({ queryKey: ['retail', 'family', familyId], queryFn: () => retail.getFamily(familyId) });
  useCrumbLabel(family.data?.name);
  const canManage = (me.permissions ?? []).includes(CATALOGUE);
  const canPrice = (me.permissions ?? []).includes(PRICE);
  const said = (text: string) => show(text, 'success');
  const done = (text: string) => { said(text); setEditing(null); };
  const f = family.data;
  return (
    <Gate screen="products" title={f?.name ?? 'Sizes and colours'}>
      <p className="cluster" data-tour="family-links">
        <Link className="btn-sm" to={'/staff/retail/catalogue/products' as never}>Items</Link>
        <ScreenLink screen="sale" to="/staff/retail/sale">Sell</ScreenLink>
        <ScreenLink screen="restock" to="/staff/retail/restock">{WORDS.buyStock}</ScreenLink>
        <ScreenLink screen="transfer" to="/staff/retail/transfer">Move stock</ScreenLink>
        <ScreenLink screen="stock" to="/staff/retail/stock">My stock</ScreenLink>
        <ScreenLink screen="salesHistory" to="/staff/retail/sales">All sales</ScreenLink>
      </p>
      <p className="hint">Each size and colour is an item of its own when you sell, buy, move or count stock: look for its name with the size and colour, such as {f?.variants?.[0]?.description ?? 'Baby romper (0-3m, Blue)'}.</p>
      {family.isPending && <Loading />}
      <Problem error={family.error} />
      {f && <p>{f.category}. Single unit: {f.unit}. {f.variants?.length ?? 0} sizes and colours.</p>}
      {editing?.kind === 'price' && <PriceForm product={editing.product} onSaved={done} onCancel={() => setEditing(null)} />}
      {editing?.kind === 'variant' && <VariantForm product={editing.product} onSaved={done} onCancel={() => setEditing(null)} />}
      {!editing && (
        <>
          {/* Issue #1196 (ADR-184): the photos like a marketplace listing: the main photo large, a colour chip shows that colour's
              photo, a tap opens it full screen; up to 8 photos, each of the whole item or of one colour. */}
          <section data-tour="family-photo" aria-label="Photos of this item">
            <h2>Photos</h2>
            {f && <ItemPhotoHero owner="family" id={f.id ?? ''} label={f.name ?? ''} colours={f.colours ?? []} />}
            {f && <PhotoGallery owner="family" id={f.id ?? ''} label={f.name ?? ''} colours={f.colours ?? []} canManage={canManage} onSaved={said} />}
            <Hint full>A size shows its own photo, else its colour's, else the main photo.</Hint>
          </section>
          <section data-tour="family-stock" aria-label="Stock of this item">
            <h2>Stock</h2>
            {f && <StockOf family={f} />}
          </section>
          <section data-tour="family-variants" aria-label="Sizes and colours">
            <h2>Sizes and colours</h2>
            {f && (
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {(f.variants ?? []).map((v) => (
                  <li key={v.id} className="rt-card">
                    <ItemPhoto photoId={shownPhoto(v)} label={v.description ?? ''} />
                    <p>
                      <strong>{variantLabel(v.variant?.size, v.variant?.colour)}</strong>{' '}
                      {v.active === false && <span className="badge badge-warning">Inactive</span>}
                    </p>
                    <p className="hint">{v.code}</p>
                    <p>
                      Sells at <strong><Amounts>{money(v.sell_minor ?? 0)}</Amounts></strong>
                      {canCost && v.cost_minor !== undefined && <>, bought at <Amounts>{money(v.cost_minor)}</Amounts></>}
                      . In stock: <strong>{showQty(v.stock_on_hand ?? '0')}</strong>
                    </p>
                    <p className="cluster">
                      {canPrice && <button type="button" className="btn-sm" onClick={() => setEditing({ kind: 'price', product: v })} aria-label={`Change the price of ${v.description}`}>Change price</button>}
                      {canManage && <button type="button" className="btn-sm" onClick={() => setEditing({ kind: 'variant', product: v })} aria-label={`Change ${v.description}`}>Change</button>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {canManage && (
            <section data-tour="family-add" aria-label="Add more sizes or colours">
              <h2>Add more sizes or colours</h2>
              {f && <AddVariants family={f} onDone={said} />}
            </section>
          )}
          {canManage && f && <ScreenToast.Provider value={show}><RenameFamily family={f} onDone={said} /></ScreenToast.Provider>}
        </>
      )}
      {toast}
    </Gate>
  );
}

/** The item's stock: every variant together, per shop or store the person may see, and in all. */
export function StockOf({ family }: { family: Family }) {
  const { me } = useStaff();
  const nameOf = (id: string | undefined) => me.branches?.find((b) => b.id === id)?.name ?? 'Branch';
  const rows = family.stock_by_branch ?? [];
  return (
    <>
      <p>In all: <strong>{qtyWords(family.stock_on_hand ?? '0', family.unit)}</strong></p>
      <ClosedNotCounted count={family.closed_branches} />
      {rows.length === 0 ? (
        <p className="empty-state">{family.closed_branches ? 'No open shop has stock of this item.' : 'No stock of this item yet. Buy stock of it, and each size and colour shows its own count.'}</p>
      ) : (
        <ul>
          {rows.map((b) => <li key={b.branch_id}><BranchLink branchId={b.branch_id}>{nameOf(b.branch_id)}</BranchLink>: {showQty(b.qty ?? '0')}</li>)}
        </ul>
      )}
    </>
  );
}

/** More sizes or colours: a combination the item has is left out, the new ones start at the price of its first size. */
function AddVariants({ family, onDone }: { family: Family; onDone: (text: string) => void }) {
  const profit = useProfitAccess();
  const queryClient = useQueryClient();
  const [sizes, setSizes] = useState('');
  const [colours, setColours] = useState('');
  const variants = family.variants ?? [];
  const first = variants[0];
  const existing = new Set(variants.map((v) => variantKey(v.variant?.size, v.variant?.colour)));
  const next = Math.max(-1, ...variants.map((v) => v.variant?.position ?? 0)) + 1;
  // A new colour goes with every size the item has, and a new size with every colour, unless the person names others.
  const plan = planVariants({
    baseCode: family.base_code ?? '',
    sizes: splitOptions(sizes).length > 0 ? [...(family.sizes ?? []), ...splitOptions(sizes)] : (family.sizes ?? []),
    colours: splitOptions(colours).length > 0 ? [...(family.colours ?? []), ...splitOptions(colours)] : (family.colours ?? []),
    costMinor: first?.cost_minor ?? 0, sellMinor: first?.sell_minor ?? 0, existing, nextPosition: next,
  });
  const preview = usePreview(plan);
  const problem = previewProblem(preview.rows);
  const save = useMutation({
    meta: { what: `The new sizes and colours of ${family.name ?? 'the item'}` },
    mutationFn: () => retail.addVariants(family.id ?? '', { sizes: splitOptions(sizes), colours: splitOptions(colours), variants: linesOf(preview.rows, profit) }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      setSizes('');
      setColours('');
      preview.reset();
      onDone(`Added ${(saved.variants?.length ?? 0) - variants.length} to ${saved.name}.`);
    },
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (problem === null && !save.isPending) save.mutate(); }}>
      <OptionBoxes prefix="family-add" sizes={sizes} colours={colours} onSizes={setSizes} onColours={setColours} />
      <VariantPreview rows={preview.rows} profit={profit} onEdit={preview.edit} />
      {problem && preview.rows.length > 0 && <p role="note" className="alert alert-warning">{problem}</p>}
      <Problem error={save.error} />
      <BusyButton busy={save.isPending} type="submit" disabled={problem !== null}>{preview.rows.length > 0 ? `Add these ${preview.rows.length}` : 'Add'}</BusyButton>
    </form>
  );
}

/** A new name for the item renames every size and colour; a new category moves them all. */
function RenameFamily({ family, onDone }: { family: Family; onDone: (text: string) => void }) {
  const queryClient = useQueryClient();
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  const edit = useEditForm<Family>();
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const { from, round } = edit;
  // The form starts from the item each time it opens, and again from the newest one after a refused save.
  const [filled, setFilled] = useState(0);
  if (from && filled !== round) {
    setFilled(round);
    setName(from.name ?? '');
    setCategoryId(from.category_id ?? '');
  }
  const body = !from ? {} : {
    ...(name.trim() !== from.name ? { name: name.trim() } : {}),
    ...(categoryId !== from.category_id ? { category_id: categoryId } : {}),
  };
  const save = useMutation({
    meta: { what: `The change to ${family.name ?? 'the item'}` },
    mutationFn: () => edit.save({
      send: (version) => retail.updateFamily(family.id ?? '', version, body), read: () => retail.getFamily(family.id ?? ''), fields: (f) => [f.name, f.category_id],
    }, inWords(body.name !== undefined && `name ${body.name}`, body.category_id !== undefined && `category ${(categories.data ?? []).find((c) => c.id === body.category_id)?.name ?? ''}`)),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      edit.close();
      onDone(`Every size and colour is now called ${saved.name} and is in ${saved.category}.`);
    },
    onError: (error) => reloadIfStale(error, queryClient),
  });
  if (!from) return <p><button type="button" onClick={() => { save.reset(); edit.open(family); }} data-tour="family-rename">Change the name or category</button></p>;
  const changed = name.trim() !== '' && Object.keys(body).length > 0;
  return (
    <section className="rt-card" aria-label="Change the name or category">
      <ChangedMeanwhile name={from.name ?? 'the item'} refused={edit.refused} />
      <label htmlFor="family-name">Name</label>
      <input id="family-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      <CategoryPicker id="family-category" categories={(categories.data ?? []).filter((c) => c.active !== false || c.id === from.category_id || c.id === categoryId)} value={categoryId} onChange={setCategoryId} />
      <Hint full>Every size and colour takes the new name and category. Past sales stay as they were.</Hint>
      <Problem error={isStale(save.error) ? null : save.error} />
      <BusyButton busy={save.isPending} type="button" className="rt-primary" disabled={!changed} onClick={() => save.mutate()}>Save</BusyButton>
      <button type="button" className="btn-ghost" onClick={edit.close}>Cancel</button>
    </section>
  );
}

/** One size and colour: its size, colour, code and whether it is on sale. Its name, category and unit come from the item. */
function VariantForm({ product, onSaved, onCancel }: { product: Product; onSaved: (text: string) => void; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [size, setSize] = useState(product.variant?.size ?? '');
  const [colour, setColour] = useState(product.variant?.colour ?? '');
  const [code, setCode] = useState(product.code ?? '');
  const [active, setActive] = useState(product.active !== false);
  const save = useMutation({
    meta: { what: `The change to ${product.description ?? 'the item'}` },
    mutationFn: () => retail.updateProduct(product.id ?? '', product.version ?? 1, { code: code.trim(), active, variant_size: size.trim(), variant_colour: colour.trim() }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved(`Saved the changes to "${saved.description}".`);
    },
  });
  const ready = code.trim() !== '' && (size.trim() !== '' || colour.trim() !== '') && !save.isPending;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate(); }}>
      <h2>Change {product.description}</h2>
      <label htmlFor="variant-size">Size</label>
      <input id="variant-size" value={size} maxLength={30} onChange={(e) => setSize(e.target.value)} autoComplete="off" />
      <label htmlFor="variant-colour">Colour or print</label>
      <input id="variant-colour" value={colour} maxLength={30} onChange={(e) => setColour(e.target.value)} autoComplete="off" />
      <label htmlFor="variant-code">Code</label>
      <input id="variant-code" value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
      <label htmlFor="variant-inactive">
        <input id="variant-inactive" type="checkbox" checked={!active} onChange={(e) => setActive(!e.target.checked)} /> Inactive
      </label>
      <Hint full>An inactive size is not offered when selling, buying or moving stock. It is never deleted: its history stays.</Hint>
      <PhotoEditor
        inputId={product.id ?? 'size'}
        photoId={product.photo_id}
        shownId={shownPhoto(product)}
        label={product.description ?? ''}
        onUpload={(file) => retail.setProductPhoto(product.id ?? '', file)}
        onClear={() => retail.clearProductPhoto(product.id ?? '')}
      />
      <Hint>A photo here is for this size alone. Without one, it shows the item's photo.</Hint>
      <Problem error={save.error} />
      <ActionBar>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={!ready}>Save changes</BusyButton>
      </ActionBar>
    </form>
  );
}

export const FamilyRoute = createLazyRoute('/staff/retail/catalogue/products/sizes/$familyId')({ component: FamilyPage });
