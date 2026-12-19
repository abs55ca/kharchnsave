"use client";

import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, ZoomInIcon, ZoomOutIcon } from "@/components/icons";
import { largestLoadedCopy, loadedDirectly } from "@/lib/catalog/loaded-photo";
import type { ProductImage } from "@/lib/catalog/types";
import { sharpPhone } from "@/lib/image-sizes";

/*
 * The product photos: a row of photos that scrolls sideways (swipe on phones,
 * the arrows, the thumbnails or the arrow keys), snapping one photo at a time.
 * A tap on a photo, or the zoom button, opens them full screen, where a
 * photo can be zoomed (double-tap, pinch, a click or the zoom button) and
 * dragged around.
 *
 * The scroll position is the one source of truth: the buttons only scroll the
 * row, and the shown photo's number is read back from where it lands.
 */

const noSubscription = () => () => {};

/**
 * A copy of `src` this page already downloaded (the catalogue card's, or a
 * thumbnail's), shown behind the photo until it loads. Read while rendering:
 * after a tap on a catalogue card, the first render already has it. Null on
 * the server and for the first photo of a page loaded directly.
 */
function useLoadedCopy(src: string, first: boolean) {
  return useSyncExternalStore(
    noSubscription,
    () => {
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (first && loadedDirectly(location.pathname, navigation?.name, location.origin)) return null;
      return largestLoadedCopy(src, performance.getEntriesByType("resource") as PerformanceResourceTiming[], location.origin);
    },
    () => null,
  );
}

/** Which photo a scrolling row is showing, updated as it scrolls. */
function useShownIndex(track: RefObject<HTMLElement | null>, count: number, initial = 0) {
  const [index, setIndex] = useState(initial);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (el.clientWidth) setIndex(Math.min(count - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth))));
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [track, count]);
  return index;
}

function scrollToPhoto(track: HTMLElement | null, i: number, smooth = true) {
  if (!track) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  track.scrollTo({ left: i * track.clientWidth, behavior: smooth && !reduced ? "smooth" : "instant" });
}

/** Arrow keys move one photo. */
function onArrowKey(e: React.KeyboardEvent, index: number, count: number, go: (i: number) => void) {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  const next = index + (e.key === "ArrowRight" ? 1 : -1);
  if (next >= 0 && next < count) go(next);
}

/** Keeps the shown photo's thumbnail scrolled into its strip (only the strip moves, never the page). */
function useThumbInView(strip: RefObject<HTMLElement | null>, index: number) {
  useEffect(() => {
    const el = strip.current;
    const thumb = el?.children[index] as HTMLElement | undefined;
    if (!el || !thumb) return;
    const left = thumb.offsetLeft - el.offsetLeft;
    if (left < el.scrollLeft) el.scrollTo({ left: left - 8, behavior: "smooth" });
    else if (left + thumb.offsetWidth > el.scrollLeft + el.clientWidth)
      el.scrollTo({ left: left + thumb.offsetWidth - el.clientWidth + 8, behavior: "smooth" });
  }, [strip, index]);
}

const ROW_BASE =
  "flex snap-x snap-mandatory overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
const ROW = `${ROW_BASE} overflow-x-auto`;

function Photo({
  image,
  first,
  near,
  sizes,
  contain,
}: {
  image: ProductImage;
  first: boolean;
  near: boolean;
  sizes: string;
  contain?: boolean;
}) {
  const loadedCopy = useLoadedCopy(image.src, first);
  const fit = contain ? "object-contain" : "object-cover";
  const position = image.focus && !contain ? { objectPosition: image.focus } : undefined;
  return (
    <>
      {loadedCopy ? (
        // A plain <img> on purpose: this exact URL is already in the
        // browser's cache; next/image would ask for a different size.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={loadedCopy}
          src={loadedCopy}
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="sync"
          className={`absolute inset-0 size-full ${fit}`}
          style={position}
        />
      ) : null}
      <Image
        src={image.src}
        alt={image.alt}
        fill
        draggable={false}
        {...(first ? { preload: true } : { loading: near ? "eager" : "lazy" })}
        sizes={sizes}
        className={fit}
        style={position}
      />
    </>
  );
}

function ArrowButton({
  side,
  onClick,
  disabled,
  dark,
}: {
  side: "prev" | "next";
  onClick: () => void;
  disabled: boolean;
  dark?: boolean;
}) {
  const Icon = side === "prev" ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={side === "prev" ? "Previous photo" : "Next photo"}
      className={`absolute top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full shadow-md transition disabled:invisible md:size-11 ${
        side === "prev" ? "left-2 md:left-3" : "right-2 md:right-3"
      } ${dark ? "bg-black/55 text-white ring-1 ring-white/25 hover:bg-black/75" : "bg-white/90 text-ink hover:bg-white"}`}
    >
      <Icon width={22} height={22} strokeWidth={2} />
    </button>
  );
}

function Thumbnails({
  images,
  index,
  onPick,
  name,
  dark,
}: {
  images: ProductImage[];
  index: number;
  onPick: (i: number) => void;
  name: string;
  dark?: boolean;
}) {
  const strip = useRef<HTMLUListElement>(null);
  useThumbInView(strip, index);
  return (
    <ul
      ref={strip}
      className="-mx-1 flex min-w-0 gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      aria-label={`${name} photos`}
    >
      {images.map((image, i) => (
        <li key={image.src} className="shrink-0">
          <button
            type="button"
            onClick={() => onPick(i)}
            aria-label={`Show photo ${i + 1} of ${images.length}`}
            aria-current={i === index ? "true" : undefined}
            className={`relative block size-16 overflow-hidden rounded-md bg-cream transition sm:size-20 ${
              dark ? "ring-offset-0" : "ring-offset-2"
            } ${
              i === index
                ? dark
                  ? "ring-2 ring-lime"
                  : "ring-2 ring-forest"
                : dark
                  ? "opacity-60 ring-1 ring-white/20 hover:opacity-100"
                  : "ring-1 ring-line hover:ring-forest"
            }`}
          >
            <Image
              src={image.src}
              alt=""
              fill
              sizes="80px"
              className="object-cover"
              style={image.focus ? { objectPosition: image.focus } : undefined}
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ProductGallery({ images, name }: { images: ProductImage[]; name: string }) {
  const track = useRef<HTMLUListElement>(null);
  const index = useShownIndex(track, images.length);
  const [viewerFrom, setViewerFrom] = useState<number | null>(null);
  const many = images.length > 1;
  const go = (i: number) => scrollToPhoto(track.current, i);

  return (
    // min-w-0: a long thumbnail strip scrolls instead of widening the page's grid column (and the photo with it).
    <div className="flex min-w-0 flex-col gap-3">
      <div className="relative" role="region" aria-roledescription="carousel" aria-label={`${name} photos`}>
        <ul
          ref={track}
          tabIndex={many ? 0 : undefined}
          onKeyDown={(e) => onArrowKey(e, index, images.length, go)}
          aria-label={many ? "Swipe or use the arrow keys for more photos" : undefined}
          className={`${ROW} aspect-square rounded-lg bg-cream`}
        >
          {images.map((image, i) => (
            <li
              key={image.src}
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${images.length}`}
              onClick={() => setViewerFrom(i)}
              className="relative h-full w-full shrink-0 cursor-zoom-in snap-center snap-always"
            >
              <Photo
                image={image}
                first={i === 0}
                near={Math.abs(i - index) <= 1}
                // Full width minus the page's gutters (.container-page) below the
                // two-column layout: on a 390 px phone the photo is 358 px wide.
                sizes={`(min-width: 1320px) 680px, (min-width: 1024px) 52vw, (min-width: 768px) calc(100vw - 48px), ${sharpPhone("100vw - 32px")}, calc(100vw - 32px)`}
              />
            </li>
          ))}
        </ul>

        {many ? (
          <>
            <ArrowButton side="prev" onClick={() => go(index - 1)} disabled={index === 0} />
            <ArrowButton side="next" onClick={() => go(index + 1)} disabled={index === images.length - 1} />
            <p
              className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-ink/70 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-white"
              aria-live="polite"
            >
              <span className="sr-only">Photo </span>
              {index + 1} / {images.length}
            </p>
          </>
        ) : null}
        <button
          type="button"
          onClick={() => setViewerFrom(index)}
          aria-label="Zoom photo"
          className="absolute right-2 top-2 z-10 inline-flex size-10 items-center justify-center rounded-full bg-white/90 text-ink shadow-md transition hover:bg-white md:right-3 md:top-3"
        >
          <ZoomInIcon width={20} height={20} strokeWidth={2} />
        </button>
      </div>

      {many ? <Thumbnails images={images} index={index} onPick={go} name={name} /> : null}

      {viewerFrom !== null ? (
        <PhotoViewer
          images={images}
          name={name}
          start={viewerFrom}
          onClose={(last) => {
            setViewerFrom(null);
            // Come back to the photo they were looking at.
            scrollToPhoto(track.current, last, false);
          }}
        />
      ) : null}
    </div>
  );
}

type Point = { x: number; y: number };
/** A zoomed photo: scaled from its slide's top-left corner, then moved by x, y (px). */
type Zoom = { scale: number; x: number; y: number; animate: boolean };

const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0, animate: true };
/** A double-tap, a click or the zoom button zooms to this. */
const TAP_ZOOM = 2.5;
/** Pinching goes up to this. */
const MAX_ZOOM = 4;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** `zoom` changed to `scale`, keeping the spot under `at` in place. */
function zoomAt(zoom: Zoom, scale: number, at: Point, animate: boolean): Zoom {
  const k = scale / zoom.scale;
  return { scale, x: at.x - (at.x - zoom.x) * k, y: at.y - (at.y - zoom.y) * k, animate };
}

/**
 * Keeps a zoomed photo on screen: it can't be dragged past its edges, and a
 * side that's still narrower than the screen stays centred. The photo is
 * shown whole (object-contain) in a w × h slide.
 */
function settle(zoom: Zoom, box: { w: number; h: number }, image: { width: number; height: number }): Zoom {
  const scale = Math.min(MAX_ZOOM, Math.max(1, zoom.scale));
  if (scale < 1.02) return { ...NO_ZOOM, animate: zoom.animate };
  const width = image.width || box.w;
  const height = image.height || box.h;
  const fit = Math.min(box.w / width, box.h / height);
  const axis = (position: number, slide: number, photo: number) => {
    const shown = photo * fit * scale; // the photo's length on screen
    const before = ((slide - photo * fit) / 2) * scale; // the empty band before it
    if (shown <= slide) return (slide - slide * scale) / 2;
    return Math.min(-before, Math.max(slide - before - shown, position));
  };
  return { scale, x: axis(zoom.x, box.w, width), y: axis(zoom.y, box.h, height), animate: zoom.animate };
}

type Gesture =
  | { kind: "drag"; start: Point; from: Zoom; moved: boolean }
  | { kind: "pinch"; startDistance: number; startMiddle: Point; from: Zoom; moved: true };

/**
 * One photo in the full-screen viewer. Not zoomed, a swipe scrolls to the
 * next photo as usual. Zoomed in, the row is held still and a drag moves
 * the photo instead. Double-tap (touch) or click (mouse) zooms in at that
 * spot and back out; pinching zooms in or out.
 */
function ZoomableSlide({
  image,
  position,
  count,
  near,
  current,
  zoom,
  onZoom,
}: {
  image: ProductImage;
  position: number;
  count: number;
  near: boolean;
  current: boolean;
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
}) {
  const slide = useRef<HTMLLIElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ at: number; point: Point } | null>(null);
  const zoomed = current && zoom.scale > 1;

  const pointOf = (e: React.PointerEvent): Point => {
    const box = slide.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const show = (next: Zoom) => onZoom(settle(next, { w: slide.current!.clientWidth, h: slide.current!.clientHeight }, image));
  const toggleAt = (point: Point) => show(zoom.scale > 1 ? NO_ZOOM : zoomAt(NO_ZOOM, TAP_ZOOM, point, true));

  /** A new drag or pinch from the fingers now down, starting at the current zoom. */
  const restart = (moved: boolean) => {
    const [a, b] = [...pointers.current.values()];
    gesture.current = b
      ? { kind: "pinch", startDistance: Math.max(1, distance(a, b)), startMiddle: middle(a, b), from: zoom, moved: true }
      : a
        ? { kind: "drag", start: a, from: zoom, moved }
        : null;
  };

  return (
    <li
      ref={slide}
      aria-roledescription="slide"
      aria-label={`${position + 1} of ${count}`}
      onPointerDown={(e) => {
        if (!current || (e.pointerType === "mouse" && e.button !== 0)) return;
        pointers.current.set(e.pointerId, pointOf(e));
        // Not zoomed, one finger is left to the browser: it may be a swipe to the next photo.
        if (zoomed || pointers.current.size > 1 || e.pointerType === "mouse") e.currentTarget.setPointerCapture(e.pointerId);
        restart(false);
      }}
      onPointerMove={(e) => {
        if (!pointers.current.has(e.pointerId)) return;
        const point = pointOf(e);
        pointers.current.set(e.pointerId, point);
        const g = gesture.current;
        if (g?.kind === "pinch") {
          const [a, b] = [...pointers.current.values()];
          if (!b) return;
          const scale = Math.min(MAX_ZOOM, Math.max(1, (g.from.scale * distance(a, b)) / g.startDistance));
          // The spot that was under the fingers stays under them.
          const spot = { x: (g.startMiddle.x - g.from.x) / g.from.scale, y: (g.startMiddle.y - g.from.y) / g.from.scale };
          const now = middle(a, b);
          show({ scale, x: now.x - spot.x * scale, y: now.y - spot.y * scale, animate: false });
        } else if (g) {
          const dx = point.x - g.start.x;
          const dy = point.y - g.start.y;
          if (Math.hypot(dx, dy) > 6) g.moved = true;
          if (g.from.scale > 1) show({ ...g.from, x: g.from.x + dx, y: g.from.y + dy, animate: false });
        }
      }}
      onPointerUp={(e) => {
        if (!pointers.current.delete(e.pointerId)) return;
        const g = gesture.current;
        if (pointers.current.size > 0) return restart(true); // one finger of a pinch lifted: carry on dragging
        gesture.current = null;
        if (!g || g.moved) return;
        const point = pointOf(e);
        if (e.pointerType === "mouse") return toggleAt(point);
        const last = lastTap.current;
        if (last && e.timeStamp - last.at < 350 && distance(last.point, point) < 40) {
          lastTap.current = null;
          toggleAt(point);
        } else {
          lastTap.current = { at: e.timeStamp, point };
        }
      }}
      onPointerCancel={(e) => {
        // The browser took over (a swipe to the next photo).
        pointers.current.delete(e.pointerId);
        gesture.current = null;
        lastTap.current = null;
      }}
      className={`relative h-full w-full shrink-0 select-none overflow-hidden snap-center snap-always ${
        current ? (zoomed ? "cursor-zoom-out" : "cursor-zoom-in") : ""
      }`}
      style={{ touchAction: zoomed ? "none" : "pan-x" }}
    >
      <div
        className={`absolute inset-0 origin-top-left ${
          zoom.animate ? "transition-transform duration-200 ease-out motion-reduce:transition-none" : ""
        }`}
        style={zoomed ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } : undefined}
      >
        {/* Zoomed in, the browser picks a larger copy (up to the stored 2,000 px). */}
        <Photo image={image} first={false} near={near} sizes={zoomed ? "300vw" : "100vw"} contain />
      </div>
    </li>
  );
}

/** The photos full screen: swipe, arrows, arrow keys, thumbnails, zoom; Esc or × closes. */
function PhotoViewer({
  images,
  name,
  start,
  onClose,
}: {
  images: ProductImage[];
  name: string;
  start: number;
  onClose: (last: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const track = useRef<HTMLUListElement>(null);
  const index = useShownIndex(track, images.length, start);
  // The zoom belongs to one photo; any other photo is shown whole.
  const [zoomState, setZoomState] = useState({ at: start, zoom: NO_ZOOM });
  const zoom = zoomState.at === index ? zoomState.zoom : NO_ZOOM;
  const zoomed = zoom.scale > 1;
  const setZoom = (next: Zoom) => setZoomState({ at: index, zoom: next });
  const many = images.length > 1;
  const go = (i: number) => {
    setZoom(NO_ZOOM);
    scrollToPhoto(track.current, i);
  };
  const zoomButton = () => {
    const el = track.current;
    if (!el) return;
    const box = { w: el.clientWidth, h: el.clientHeight };
    setZoom(zoomed ? NO_ZOOM : settle(zoomAt(NO_ZOOM, TAP_ZOOM, { x: box.w / 2, y: box.h / 2 }, true), box, images[index]));
  };

  // Open on the photo that was tapped, before the first paint.
  useLayoutEffect(() => {
    dialog.current?.showModal();
    scrollToPhoto(track.current, start, false);
    // The page behind stays still while this is open.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
    };
  }, [start]);

  return (
    <dialog
      ref={dialog}
      aria-label={`${name} photos`}
      onClose={() => onClose(index)}
      onKeyDown={(e) => onArrowKey(e, index, images.length, go)}
      className="surface-dark m-0 h-dvh max-h-none w-full max-w-none bg-ink p-0 text-white backdrop:bg-ink"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 px-4 py-2">
          <p className="w-12 shrink-0 text-sm font-semibold tabular-nums" aria-live="polite">
            {many ? `${index + 1} / ${images.length}` : null}
          </p>
          <p className="min-w-0 flex-1 truncate text-center text-xs text-white/70">
            <span className="pointer-fine:hidden">{zoomed ? "Drag to look around" : "Double-tap or pinch to zoom"}</span>
            <span className="hidden pointer-fine:inline">{zoomed ? "Drag to look around · click to zoom out" : "Click the photo to zoom"}</span>
          </p>
          <button
            type="button"
            onClick={zoomButton}
            aria-label={zoomed ? "Zoom out" : "Zoom in"}
            aria-pressed={zoomed}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10"
          >
            {zoomed ? <ZoomOutIcon width={24} height={24} strokeWidth={2} /> : <ZoomInIcon width={24} height={24} strokeWidth={2} />}
          </button>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            aria-label="Close"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10"
          >
            <CloseIcon width={24} height={24} strokeWidth={2} />
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          {/* Zoomed in, the row stays put so a drag moves the photo, not to the next one. */}
          <ul ref={track} className={`${ROW_BASE} ${zoomed ? "overflow-x-hidden" : "overflow-x-auto"} h-full`}>
            {images.map((image, i) => (
              <ZoomableSlide
                key={image.src}
                image={image}
                position={i}
                count={images.length}
                near={Math.abs(i - index) <= 1}
                current={i === index}
                zoom={i === index ? zoom : NO_ZOOM}
                onZoom={setZoom}
              />
            ))}
          </ul>
          {many ? (
            <>
              <ArrowButton side="prev" onClick={() => go(index - 1)} disabled={index === 0} dark />
              <ArrowButton side="next" onClick={() => go(index + 1)} disabled={index === images.length - 1} dark />
            </>
          ) : null}
        </div>
        {many ? (
          <div className="flex justify-center px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
            <Thumbnails images={images} index={index} onPick={go} name={name} dark />
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
