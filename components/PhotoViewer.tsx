'use client';

/* eslint-disable @next/next/no-img-element -- short-lived signed Supabase URLs, not optimizable */
import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  VIEWER_DOUBLE_TAP_MS,
  VIEWER_IDENTITY,
  clampIndex,
  clampPan,
  clampScale,
  stepIndex,
  swipeDirection,
  toggleDoubleTapZoom,
  viewerCounter,
  zoomAround,
  type ViewerTransform,
} from '@/lib/photo-viewer-math';

export type ViewerPhoto = {
  url: string;
  alt: string;
  /** Short line under the photo (e.g. which estimate line it belongs to). */
  caption?: string;
  /** Extra notice under the caption (e.g. the AI concept-rendering disclaimer). */
  note?: string;
};

type Props = {
  photos: ViewerPhoto[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Called when the shown image fails to load (expired signed URL) so the page can refresh. */
  onImageError?: () => void;
};

type Pt = { x: number; y: number };

/**
 * Full-screen customer photo viewer: swipe / arrow keys / arrow buttons between photos,
 * "2/5" counter, pinch + double-tap + wheel zoom, drag to pan when zoomed, clear close button.
 * Rendered in a portal so clicks never reach a surrounding <label> (optional-line checkboxes).
 * No dependencies: plain pointer events.
 */
export function PhotoViewer({ photos, index, onIndexChange, onClose, onImageError }: Props) {
  const total = photos.length;
  const current = clampIndex(index, total);
  const photo = photos[current];
  const stageRef = React.useRef<HTMLDivElement>(null);
  const imgRef = React.useRef<HTMLImageElement>(null);
  const closeRef = React.useRef<HTMLButtonElement>(null);

  const [view, setViewState] = React.useState<ViewerTransform>(VIEWER_IDENTITY);
  const viewRef = React.useRef<ViewerTransform>(VIEWER_IDENTITY);
  const [animate, setAnimate] = React.useState(false);
  const setView = React.useCallback((v: ViewerTransform, withTransition = false) => {
    viewRef.current = v;
    setAnimate(withTransition);
    setViewState(v);
  }, []);

  const pointers = React.useRef(new Map<number, Pt>());
  const gesture = React.useRef<{
    mode: 'none' | 'single' | 'pinch';
    start: Pt;
    startView: ViewerTransform;
    startDist: number;
    startMid: Pt;
    startTime: number;
    moved: boolean;
  }>({
    mode: 'none',
    start: { x: 0, y: 0 },
    startView: VIEWER_IDENTITY,
    startDist: 1,
    startMid: { x: 0, y: 0 },
    startTime: 0,
    moved: false,
  });
  const lastTap = React.useRef<{ time: number; x: number; y: number } | null>(null);

  const go = React.useCallback(
    (dir: -1 | 1) => {
      const next = stepIndex(current, dir, total);
      if (next !== current) onIndexChange(next);
    },
    [current, total, onIndexChange]
  );

  // New photo → start un-zoomed (state reset while rendering; refs reset in the effect).
  const [shownIndex, setShownIndex] = React.useState(current);
  if (shownIndex !== current) {
    setShownIndex(current);
    setViewState(VIEWER_IDENTITY);
    setAnimate(false);
  }
  React.useEffect(() => {
    viewRef.current = VIEWER_IDENTITY;
    pointers.current.clear();
    gesture.current.mode = 'none';
    lastTap.current = null;
  }, [current]);

  const boxes = () => {
    const stage = stageRef.current;
    const img = imgRef.current;
    return {
      stage: { width: stage?.clientWidth || 0, height: stage?.clientHeight || 0 },
      image: { width: img?.offsetWidth || 0, height: img?.offsetHeight || 0 },
    };
  };
  const clampBox = (t: ViewerTransform) => {
    const b = boxes();
    return clampPan(t, b.stage, b.image);
  };

  // Lock page scroll, focus the close button, keyboard controls.
  React.useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === '+' || e.key === '=') {
        setView(zoomAround(viewRef.current, viewRef.current.scale * 1.5, { x: 0, y: 0 }), true);
      } else if (e.key === '-' || e.key === '_') {
        setView(clampBox(zoomAround(viewRef.current, viewRef.current.scale / 1.5, { x: 0, y: 0 })), true);
      } else if (e.key === '0') setView(VIEWER_IDENTITY, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // clampBox only reads refs; it is re-created each render on purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [go, onClose, setView]);

  /** Pointer position relative to the stage centre (the zoom origin). */
  const centred = (clientX: number, clientY: number): Pt => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
  };

  const beginSingle = (p: Pt) => {
    gesture.current = {
      ...gesture.current,
      mode: 'single',
      start: p,
      startView: viewRef.current,
      startTime: Date.now(),
      moved: false,
    };
  };

  const beginPinch = () => {
    const [a, b] = Array.from(pointers.current.values());
    gesture.current = {
      ...gesture.current,
      mode: 'pinch',
      startDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      startMid: centred((a.x + b.x) / 2, (a.y + b.y) / 2),
      startView: viewRef.current,
      moved: true,
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stageRef.current?.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setAnimate(false);
    if (pointers.current.size === 2) beginPinch();
    else if (pointers.current.size === 1) beginSingle({ x: e.clientX, y: e.clientY });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g.mode === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = Array.from(pointers.current.values());
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = centred((a.x + b.x) / 2, (a.y + b.y) / 2);
      // Scale around the gesture start, then follow the midpoint as it moves.
      const zoomed = zoomAround(g.startView, g.startView.scale * (dist / g.startDist), g.startMid);
      setView({ scale: zoomed.scale, x: zoomed.x + (mid.x - g.startMid.x), y: zoomed.y + (mid.y - g.startMid.y) });
    } else if (g.mode === 'single') {
      const dx = e.clientX - g.start.x;
      const dy = e.clientY - g.start.y;
      if (Math.hypot(dx, dy) > 8) g.moved = true;
      if (!g.moved) return;
      if (g.startView.scale > 1.05) {
        setView(clampBox({ scale: g.startView.scale, x: g.startView.x + dx, y: g.startView.y + dy }));
      } else if (total > 1) {
        // Follow the finger sideways while swiping between photos.
        setView({ scale: 1, x: dx, y: 0 });
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const wasPinch = gesture.current.mode === 'pinch';
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    stageRef.current?.releasePointerCapture?.(e.pointerId);

    if (wasPinch) {
      const v = viewRef.current;
      if (v.scale < 1.05) setView(VIEWER_IDENTITY, true);
      else setView(clampBox({ ...v, scale: clampScale(v.scale) }), true);
      if (pointers.current.size === 1) {
        const [rest] = Array.from(pointers.current.values());
        beginSingle(rest);
        gesture.current.moved = true; // a pinch finger lifting is never a tap
      } else {
        gesture.current.mode = 'none';
      }
      return;
    }
    if (g.mode !== 'single') return;
    g.mode = 'none';

    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    if (g.moved) {
      const dir = swipeDirection(dx, dy, g.startView.scale);
      if (dir !== 0 && total > 1) {
        const next = stepIndex(current, dir, total);
        if (next !== current) {
          onIndexChange(next);
          return;
        }
      }
      if (g.startView.scale <= 1.05) setView(VIEWER_IDENTITY, true); // snap back
      return;
    }

    // A tap.
    const now = Date.now();
    const prev = lastTap.current;
    const img = imgRef.current?.getBoundingClientRect();
    const onImage =
      !!img && e.clientX >= img.left && e.clientX <= img.right && e.clientY >= img.top && e.clientY <= img.bottom;
    if (prev && now - prev.time < VIEWER_DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 30) {
      lastTap.current = null;
      if (onImage) setView(clampBox(toggleDoubleTapZoom(viewRef.current, centred(e.clientX, e.clientY))), true);
      return;
    }
    lastTap.current = { time: now, x: e.clientX, y: e.clientY };
    // A single tap on the dark area around an un-zoomed photo closes the viewer.
    if (!onImage && viewRef.current.scale <= 1.05) onClose();
  };

  const onPointerCancel = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    gesture.current.mode = 'none';
    if (viewRef.current.scale < 1.05) setView(VIEWER_IDENTITY, true);
  };

  const onWheel = (e: React.WheelEvent) => {
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const next = zoomAround(viewRef.current, viewRef.current.scale * factor, centred(e.clientX, e.clientY));
    setView(clampBox(next));
  };

  if (!photo || typeof document === 'undefined') return null;

  const counter = viewerCounter(current, total);
  const zoomed = view.scale > 1.05;
  const btn =
    'flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-2xl leading-none text-white backdrop-blur hover:bg-white/30 focus:outline-none focus:ring-2 focus:ring-white';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={photo.alt}
      data-testid="photo-viewer"
      className="fixed inset-0 z-[100] bg-black/[0.97] text-white select-none"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        ref={stageRef}
        data-testid="photo-viewer-stage"
        className="absolute inset-0 flex items-center justify-center overflow-hidden"
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onWheel={onWheel}
      >
        <img
          key={photo.url}
          ref={imgRef}
          src={photo.url}
          alt={photo.alt}
          draggable={false}
          referrerPolicy="no-referrer"
          onError={onImageError}
          className="max-h-[78vh] max-w-[96vw] rounded-lg object-contain"
          style={{
            transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
            transition: animate ? 'transform 180ms ease-out' : 'none',
            willChange: 'transform',
          }}
        />
      </div>

      {/* Top bar: counter + close. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <span
          className="pointer-events-none rounded-full bg-white/15 px-3 py-1.5 text-sm font-semibold tabular-nums"
          aria-live="polite"
          data-testid="photo-viewer-counter"
        >
          {counter}
        </span>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close photo viewer"
          data-testid="photo-viewer-close"
          className="pointer-events-auto flex h-11 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-bold text-slate-900 shadow hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-400"
        >
          <span aria-hidden="true" className="text-lg leading-none">
            ✕
          </span>
          Close
        </button>
      </div>

      {total > 1 && (
        <>
          <button
            type="button"
            onClick={() => go(-1)}
            disabled={current === 0}
            aria-label="Previous photo"
            data-testid="photo-viewer-prev"
            className={`${btn} absolute left-2 top-1/2 -translate-y-1/2 disabled:opacity-0`}
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => go(1)}
            disabled={current === total - 1}
            aria-label="Next photo"
            data-testid="photo-viewer-next"
            className={`${btn} absolute right-2 top-1/2 -translate-y-1/2 disabled:opacity-0`}
          >
            ›
          </button>
        </>
      )}

      {/* Caption + hint. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 space-y-1 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center">
        {photo.caption ? <p className="text-sm font-medium text-white">{photo.caption}</p> : null}
        {photo.note ? <p className="text-xs text-amber-200">{photo.note}</p> : null}
        <p className="text-xs text-white/70">
          {zoomed
            ? 'Drag to move · double-tap to zoom out'
            : total > 1
              ? 'Swipe for more · pinch or double-tap to zoom'
              : 'Pinch or double-tap to zoom'}
        </p>
      </div>
    </div>,
    document.body
  );
}
