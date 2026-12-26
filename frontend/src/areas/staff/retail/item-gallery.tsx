import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { retail, type ItemPhotoEntry, type ItemPhotoList, type PhotoOwner } from '../../../api/retail';
import { useBackCloses } from '../../../app/back';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { icons } from '../../../components/icons';
import { PHOTO_TYPES, photoProblem, usePhotoUrl } from './item-photo';
import { shrinkPhoto } from './photo-shrink';

// Item photos like a marketplace listing (issue #1196, ADR-184, FR-RET-129): an item keeps up to 8 photos in order, the first is
// the main photo (the one every list and Sell show), and a photo of an item with sizes and colours may be of one colour. This
// file holds the list of photos on the item's page (add, make main, move, take off), the full-screen viewer (tap a photo,
// swipe, pinch or double tap to zoom, one tap on Close), and the colour switch that shows the chosen colour's photo.

/** The query key of an item's photo list; under ['retail'], so every catalogue change reads it again. */
export const photoListKey = (owner: PhotoOwner, id: string) => ['retail', 'photos', owner, id] as const;

/** The photo list of an item, read once per visit; `enabled` false for an item not saved yet. */
export function usePhotoList(owner: PhotoOwner, id: string | undefined) {
  return useQuery({
    queryKey: photoListKey(owner, id ?? ''),
    queryFn: ({ signal }) => retail.listPhotos(owner, id ?? '', signal),
    enabled: !!id,
    retry: 1,
  });
}

/** The first photo of `colour` in the list, else the main photo; the photo a colour chip or Sell's chooser shows. */
export function colourPhoto(photos: ItemPhotoEntry[], colour: string | null | undefined): string | undefined {
  const own = colour ? photos.find((p) => p.colour !== undefined && p.colour.toLowerCase() === colour.toLowerCase()) : undefined;
  return (own ?? photos[0])?.photo_id;
}

/**
 * The group a photo stands in on the item's page: the item's colour it names (case ignored, in the item's spelling), else the
 * whole item, so a photo whose colour no size has any longer is still shown and can be taken off (review of #1196).
 */
export function groupOf(photo: ItemPhotoEntry, colours: string[]): string | null {
  const named = photo.colour?.toLowerCase();
  return named ? (colours.find((c) => c.toLowerCase() === named) ?? null) : null;
}

/** A photo's place after moving it one step within its own group (a colour, or the whole item), the others keeping theirs. */
export function moved(order: ItemPhotoEntry[], photoId: string, by: -1 | 1, colours: string[] = []): string[] {
  const ids = order.map((p) => p.photo_id ?? '');
  const at = ids.indexOf(photoId);
  const here = order[at];
  if (at < 0 || !here) return ids;
  const group = colours.length > 0 ? groupOf(here, colours) : (here.colour ?? null);
  const of = (p: ItemPhotoEntry | undefined) => (p ? (colours.length > 0 ? groupOf(p, colours) : (p.colour ?? null)) : undefined);
  let to = at + by;
  while (to >= 0 && to < order.length && of(order[to]) !== group) to += by;
  if (to < 0 || to >= order.length) return ids;
  const next = [...ids];
  next[at] = ids[to] ?? '';
  next[to] = photoId;
  return next;
}

/** One photo the viewer shows: its id and what it is of, for the words a screen reader says. */
export type Shown = { id: string; label: string };

/**
 * The full-screen viewer: the photo on a plain dark layer (no blur, no glass), Close at the top in one tap, the phone's Back
 * closes it too (useBackCloses, ADR-159 decision 5), a swipe or the arrow buttons go between photos, a pinch or a double tap
 * zooms (1 to 4 times) and a finger pans a zoomed photo. The slide is a short ease-out of transform only, none under reduced
 * motion (the motion tokens are 0 there).
 */
export function PhotoViewer({ open, photos, start = 0, onClose }: { open: boolean; photos: Shown[]; start?: number; onClose: () => void }) {
  useBackCloses(open, onClose);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => next || onClose()}>
      <Dialog.Portal>
        {open && photos.length > 0 && <ViewerBody photos={photos} start={Math.min(Math.max(start, 0), photos.length - 1)} />}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Below this many px a finger lifted after moving sideways is a tap, above it a swipe to the next or previous photo. */
const SWIPE = 48;
const MAX_ZOOM = 4;

function ViewerBody({ photos, start }: { photos: Shown[]; start: number }) {
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; panX: number; panY: number; pinch: number; zoom: number } | null>(null);
  const shown = photos[index] ?? photos[0];
  const url = usePhotoUrl(shown?.id, false);
  const go = (to: number) => {
    if (to < 0 || to >= photos.length) return;
    setIndex(to);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };
  const distance = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gesture.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y, pinch: distance(), zoom };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size >= 2 && g.pinch > 0) {
      setZoom(Math.min(MAX_ZOOM, Math.max(1, (g.zoom * distance()) / g.pinch)));
    } else if (zoom > 1) {
      setPan({ x: g.panX + e.clientX - g.x, y: g.panY + e.clientY - g.y });
    } else {
      setDrag(e.clientX - g.x);
    }
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (g && zoom === 1) {
        const dx = e.clientX - g.x;
        if (dx <= -SWIPE) go(index + 1);
        else if (dx >= SWIPE) go(index - 1);
      }
      setDrag(0);
      if (zoom <= 1.05) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    } else {
      // One finger of a pinch lifted: the other carries on from where it is.
      const [rest] = [...pointers.current.values()];
      if (rest) gesture.current = { x: rest.x, y: rest.y, panX: pan.x, panY: pan.y, pinch: 0, zoom };
    }
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') go(index + 1);
    if (e.key === 'ArrowLeft') go(index - 1);
  };
  const toggleZoom = () => {
    setZoom((z) => (z > 1 ? 1 : 2));
    setPan({ x: 0, y: 0 });
  };
  return (
    <div className="photo-viewer-layer">
      <Dialog.Overlay className="photo-viewer-scrim" />
      <Dialog.Content className="photo-viewer" aria-describedby={undefined} onKeyDown={keys} data-testid="photo-viewer">
        <header className="photo-viewer-head">
          <Dialog.Title className="photo-viewer-title">{shown?.label ?? ''}</Dialog.Title>
          {photos.length > 1 && <span className="photo-viewer-count" aria-live="polite">{`${index + 1} of ${photos.length}`}</span>}
          <Dialog.Close className="photo-viewer-close" aria-label="Close">{icons.close}</Dialog.Close>
        </header>
        <div
          className="photo-viewer-stage"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onDoubleClick={toggleZoom}
          data-testid="photo-viewer-stage"
        >
          {url ? (
            <img
              className={drag === 0 && pointers.current.size === 0 ? 'photo-viewer-img photo-viewer-settle' : 'photo-viewer-img'}
              src={url}
              alt={`Photo ${index + 1} of ${shown?.label ?? ''}`}
              draggable={false}
              style={{ transform: `translate(${pan.x + drag}px, ${pan.y}px) scale(${zoom})` }}
              data-zoom={zoom}
            />
          ) : (
            <p className="photo-viewer-wait">Loading the photo</p>
          )}
        </div>
        {photos.length > 1 && (
          <p className="photo-viewer-nav">
            <button type="button" className="photo-viewer-step" aria-label="Previous photo" disabled={index === 0} onClick={() => go(index - 1)}>
              <span className="photo-viewer-back" aria-hidden="true">{icons.chevron}</span>
            </button>
            <button type="button" className="photo-viewer-step" aria-label="Next photo" disabled={index === photos.length - 1} onClick={() => go(index + 1)}>
              <span aria-hidden="true">{icons.chevron}</span>
            </button>
          </p>
        )}
      </Dialog.Content>
    </div>
  );
}

/** A small photo that opens the viewer at its place when tapped. */
function Thumb({ id, label, size, onOpen }: { id: string; label: string; size: number; onOpen: () => void }) {
  const url = usePhotoUrl(id, true);
  return (
    <button type="button" className="photo-thumb" onClick={onOpen} aria-label={`Open ${label} full screen`} style={{ width: size, height: size }}>
      {url ? <img src={url} alt="" width={size} height={size} loading="lazy" /> : <span className="photo-thumb-wait" aria-hidden="true" />}
    </button>
  );
}

/**
 * The big photo of an item on its page, with the colour chips of an item with sizes and colours: choosing a colour shows that
 * colour's first photo (ADR-184 decision 4), else the main photo. Tapping the photo opens the viewer on every photo, at it.
 */
export function ItemPhotoHero({ owner, id, label, colours = [] }: { owner: PhotoOwner; id: string; label: string; colours?: string[] }) {
  const list = usePhotoList(owner, id);
  const [colour, setColour] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const photos = list.data?.photos ?? [];
  const shownId = colourPhoto(photos, colour);
  const url = usePhotoUrl(shownId, false);
  if (photos.length === 0) return null;
  const at = Math.max(0, photos.findIndex((p) => p.photo_id === shownId));
  return (
    <div className="photo-hero" data-testid="photo-hero">
      <button type="button" className="photo-hero-open" onClick={() => setViewing(at)} aria-label={`Open the photo of ${label}${colour ? `, ${colour}` : ''} full screen`}>
        {url ? <img src={url} alt="" data-photo={shownId} /> : <span className="photo-thumb-wait" aria-hidden="true" />}
      </button>
      {colours.length > 0 && (
        <div className="chip-row" role="group" aria-label="Colour">
          {colours.map((c) => (
            <button key={c} type="button" className="chip" aria-pressed={colour === c} onClick={() => setColour(colour === c ? null : c)}>{c}</button>
          ))}
        </div>
      )}
      <PhotoViewer open={viewing !== null} start={viewing ?? 0} onClose={() => setViewing(null)}
        photos={photos.map((p) => ({ id: p.photo_id ?? '', label: p.colour ? `${label}, ${p.colour}` : label }))} />
    </div>
  );
}

/**
 * An item's photos to manage (FR-RET-129): each photo small, in order, the first marked Main; Make main, Earlier, Later and
 * Take off on each; Add a photo (the camera or the gallery on a phone) at the end, shrunk on the phone first. For an item with
 * sizes and colours, each colour has its own group and Add a photo of that colour. Without `canManage` the photos only open.
 */
export function PhotoGallery({ owner, id, label, colours = [], canManage, onSaved }: {
  owner: PhotoOwner;
  id: string;
  label: string;
  colours?: string[];
  canManage: boolean;
  onSaved?: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const list = usePhotoList(owner, id);
  const [problem, setProblem] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const photos = list.data?.photos ?? [];
  const limit = list.data?.limit ?? 8;
  const full = photos.length >= limit;
  const addWords = ({ colour }: { colour?: string }) => (colour ? `Added a photo of ${label}, ${colour}.` : `Added a photo of ${label}.`);
  const changeWords = ({ kind }: { kind: 'main' | 'off' | 'order' }) =>
    kind === 'main' ? `That photo is now the main photo of ${label}.` : kind === 'off' ? `Took a photo of ${label} off.` : `Moved a photo of ${label}.`;
  const settle = (answer: ItemPhotoList, text: string) => {
    queryClient.setQueryData(photoListKey(owner, id), answer);
    void queryClient.invalidateQueries({ queryKey: ['retail'] });
    setProblem(null);
    onSaved?.(text);
  };
  const add = useMutation({
    mutationFn: async ({ file, colour }: { file: File; colour?: string }) => {
      const ready = await shrinkPhoto(file);
      const why = photoProblem(ready);
      if (why) throw new Error(why);
      return retail.addPhoto(owner, id, ready, colour);
    },
    onSuccess: (answer, sent) => settle(answer, addWords(sent)),
    meta: { success: (_answer: ItemPhotoList, sent: { colour?: string }) => (onSaved ? null : addWords(sent)), what: 'The photo of the item' },
  });
  const change = useMutation({
    mutationFn: async (step: { kind: 'main' | 'off' | 'order'; photoId: string; by?: -1 | 1; order?: string[] }) =>
      step.kind === 'main' ? retail.setMainPhoto(owner, id, step.photoId)
        : step.kind === 'off' ? retail.removePhoto(owner, id, step.photoId)
          : retail.reorderPhotos(owner, id, step.order ?? []),
    onSuccess: (answer, step) => settle(answer, changeWords(step)),
    meta: { success: (_answer: ItemPhotoList, step: { kind: 'main' | 'off' | 'order' }) => (onSaved ? null : changeWords(step)), what: 'The change to the photos of the item' },
  });
  const pick = (colour?: string) => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // The type is checked before the phone shrinks it; the size after, since a big camera photo leaves small.
    const why = photoProblem({ size: 0, type: file.type });
    if (why) return setProblem(why);
    setProblem(null);
    add.mutate({ file, colour });
  };
  const groups: { colour?: string; title: string }[] = [{ title: colours.length > 0 ? 'Photos of the whole item' : 'Photos' }, ...colours.map((c) => ({ colour: c, title: `Photos of ${c}` }))];
  const busy = add.isPending || change.isPending;
  /** The press whose change is on its way, so only its own button shows busy. */
  const doing = (kind: 'main' | 'off' | 'order', p: ItemPhotoEntry, by?: -1 | 1) => change.isPending && change.variables?.kind === kind && change.variables.photoId === p.photo_id && change.variables.by === by;
  const canMove = (p: ItemPhotoEntry, by: -1 | 1) => moved(photos, p.photo_id ?? '', by, colours).join() !== photos.map((x) => x.photo_id).join();
  const error = add.error ?? change.error;
  return (
    <div className="photo-gallery" role="group" aria-label={`Photos of ${label}`} data-testid="photo-gallery">
      <Hint full>{`${photos.length} of ${limit} photos. The first is the main photo: it shows in the item list and on Sell.`}</Hint>
      {groups.map((g) => {
        const mine = photos.filter((p) => groupOf(p, colours) === (g.colour ?? null));
        const key = g.colour ?? 'all';
        return (
          <div key={key} className="photo-group" data-testid={`photo-group-${key}`}>
            {colours.length > 0 && <p className="photo-group-title">{g.title}</p>}
            {mine.length > 0 && (
              <ul className="photo-list">
                {mine.map((p) => {
                  const at = photos.indexOf(p);
                  const name = `photo ${at + 1}${p.colour ? `, ${p.colour}` : ''}`;
                  return (
                    <li key={p.photo_id} className="photo-item" data-testid="photo-item" data-photo={p.photo_id}>
                      <Thumb id={p.photo_id ?? ''} label={`${label}, ${name}`} size={96} onOpen={() => setViewing(at)} />
                      {p.main && <span className="badge">Main</span>}
                      {canManage && (
                        <span className="photo-actions">
                          {!p.main && <BusyButton type="button" className="btn-sm" busy={doing('main', p)} disabled={busy && !doing('main', p)} onClick={() => change.mutate({ kind: 'main', photoId: p.photo_id ?? '' })} aria-label={`Make ${name} the main photo`}>Make main</BusyButton>}
                          {canMove(p, -1) && <BusyButton type="button" className="btn-sm" busy={doing('order', p, -1)} disabled={busy && !doing('order', p, -1)} onClick={() => change.mutate({ kind: 'order', photoId: p.photo_id ?? '', by: -1, order: moved(photos, p.photo_id ?? '', -1, colours) })} aria-label={`Move ${name} earlier`}>Earlier</BusyButton>}
                          {canMove(p, 1) && <BusyButton type="button" className="btn-sm" busy={doing('order', p, 1)} disabled={busy && !doing('order', p, 1)} onClick={() => change.mutate({ kind: 'order', photoId: p.photo_id ?? '', by: 1, order: moved(photos, p.photo_id ?? '', 1, colours) })} aria-label={`Move ${name} later`}>Later</BusyButton>}
                          <BusyButton type="button" className="btn-sm btn-ghost" busy={doing('off', p)} disabled={busy && !doing('off', p)} onClick={() => change.mutate({ kind: 'off', photoId: p.photo_id ?? '' })} aria-label={`Take ${name} off`}>Take off</BusyButton>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {canManage && (
              <p className="cluster">
                <label className="btn" htmlFor={`photo-add-${id}-${key}`}>
                  <input id={`photo-add-${id}-${key}`} type="file" accept={PHOTO_TYPES} className="visually-hidden" disabled={full || busy} onChange={pick(g.colour)} />
                  {g.colour ? `Add a photo of ${g.colour}` : 'Add a photo'}
                </label>
                <label className="btn" htmlFor={`photo-camera-${id}-${key}`}>
                  <input id={`photo-camera-${id}-${key}`} type="file" accept={PHOTO_TYPES} capture="environment" className="visually-hidden" disabled={full || busy} onChange={pick(g.colour)} />
                  {g.colour ? `Take a picture of ${g.colour}` : 'Take a picture'}
                </label>
              </p>
            )}
          </div>
        );
      })}
      {canManage && full && <Hint full>{`An item has at most ${limit} photos. Take one off to add another.`}</Hint>}
      {add.isPending && <p className="loading">Sending the photo</p>}
      {problem && <p role="alert" className="rt-flag">{problem}</p>}
      {error && <p role="alert" className="rt-flag">{(error as Error).message}</p>}
      {!canManage && photos.length === 0 && list.isSuccess && <p className="empty-state">No photo yet.</p>}
      <PhotoViewer open={viewing !== null} start={viewing ?? 0} onClose={() => setViewing(null)}
        photos={photos.map((p) => ({ id: p.photo_id ?? '', label: p.colour ? `${label}, ${p.colour}` : label }))} />
    </div>
  );
}
