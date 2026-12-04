'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { canMoveLineItem, dropIndexFromPointerY } from '@/lib/line-item-order';

/** Marks each editor line card so the drag handle can find the cards and measure them. */
const LINE_ORDER_CARD_ATTR = 'data-line-order-index';

type DragState = { from: number; over: number; pointerId: number };

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = el?.parentElement ?? null;
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

function lineCards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${LINE_ORDER_CARD_ATTR}]`)).sort(
    (a, b) => Number(a.getAttribute(LINE_ORDER_CARD_ATTR)) - Number(b.getAttribute(LINE_ORDER_CARD_ATTR))
  );
}

const EDGE_PX = 72;
const EDGE_STEP_PX = 14;

/**
 * Drag handle + move up / move down buttons for one editor line.
 *
 * The handle uses Pointer Events, so the same code works for a mouse on desktop and a finger
 * in the iOS / Android app WebViews. `touch-action: none` is set on the handle only, so the
 * rest of the card still scrolls normally. The arrow buttons are the reliable fallback on
 * phones (and work with keyboard / screen readers).
 */
export function LineItemOrderControls({
  index,
  count,
  onMove,
  onAnnounce,
}: {
  index: number;
  count: number;
  /** Move the line at `from` to position `to`. */
  onMove: (from: number, to: number) => void;
  onAnnounce?: (message: string) => void;
}) {
  const [drag, setDrag] = React.useState<DragState | null>(null);
  const dragRef = React.useRef<DragState | null>(null);
  const pointerYRef = React.useRef(0);
  const rafRef = React.useRef<number | null>(null);
  const scrollParentRef = React.useRef<HTMLElement | null>(null);
  const handleRef = React.useRef<HTMLButtonElement | null>(null);

  const setDragBoth = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const updateOver = React.useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    const rects = lineCards().map((c) => {
      const r = c.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const over = dropIndexFromPointerY(pointerYRef.current, rects);
    if (over !== d.over) setDragBoth({ ...d, over });
  }, []);

  const autoScrollTickRef = React.useRef<() => void>(() => {});
  const autoScrollTick = React.useCallback(() => {
    rafRef.current = null;
    const d = dragRef.current;
    if (!d) return;
    const scroller = scrollParentRef.current;
    if (scroller) {
      const isDoc = scroller === document.scrollingElement;
      const box = isDoc
        ? { top: 0, bottom: window.innerHeight }
        : (() => {
            const r = scroller.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom };
          })();
      const y = pointerYRef.current;
      let delta = 0;
      if (y < box.top + EDGE_PX) delta = -EDGE_STEP_PX * Math.min(1, (box.top + EDGE_PX - y) / EDGE_PX);
      else if (y > box.bottom - EDGE_PX) delta = EDGE_STEP_PX * Math.min(1, (y - (box.bottom - EDGE_PX)) / EDGE_PX);
      if (delta !== 0) {
        scroller.scrollTop += delta;
        updateOver();
      }
    }
    rafRef.current = window.requestAnimationFrame(() => autoScrollTickRef.current());
  }, [updateOver]);
  React.useEffect(() => {
    autoScrollTickRef.current = autoScrollTick;
  }, [autoScrollTick]);

  const stopAutoScroll = () => {
    if (rafRef.current != null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  React.useEffect(() => stopAutoScroll, []);

  const clearCardStyles = () => {
    for (const c of lineCards()) {
      c.classList.remove('line-order-dragging', 'line-order-drop-before', 'line-order-drop-after');
    }
  };

  // Highlight the dragged card and the slot it would land in.
  React.useEffect(() => {
    clearCardStyles();
    if (!drag) return;
    const cards = lineCards();
    cards[drag.from]?.classList.add('line-order-dragging');
    if (drag.over !== drag.from) {
      cards[drag.over]?.classList.add(drag.over < drag.from ? 'line-order-drop-before' : 'line-order-drop-after');
    }
    return clearCardStyles;
  }, [drag]);

  const finish = (commit: boolean) => {
    const d = dragRef.current;
    stopAutoScroll();
    setDragBoth(null);
    if (!d || !commit || d.over === d.from) return;
    onMove(d.from, d.over);
    onAnnounce?.(`Line ${d.from + 1} moved to position ${d.over + 1}.`);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (count < 2) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture unsupported: pointer events still arrive while over the handle */
    }
    pointerYRef.current = e.clientY;
    scrollParentRef.current = findScrollParent(e.currentTarget);
    setDragBoth({ from: index, over: index, pointerId: e.pointerId });
    if (rafRef.current == null) rafRef.current = window.requestAnimationFrame(() => autoScrollTickRef.current());
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    pointerYRef.current = e.clientY;
    updateOver();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    pointerYRef.current = e.clientY;
    updateOver();
    finish(true);
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    finish(false);
  };

  // Safety net: if capture is lost without a pointerup (e.g. the OS interrupts the gesture),
  // stop the drag without moving anything.
  const onLostPointerCapture = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    finish(false);
  };

  const step = (dir: -1 | 1) => {
    if (!canMoveLineItem(index, dir, count)) return;
    onMove(index, index + dir);
    onAnnounce?.(`Line ${index + 1} moved ${dir === -1 ? 'up' : 'down'} to position ${index + dir + 1}.`);
  };

  const onHandleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'Escape' && dragRef.current) {
      e.preventDefault();
      finish(false);
    }
  };

  const btn =
    'h-8 w-8 inline-flex items-center justify-center rounded-md border border-white/30 bg-white/10 text-white hover:bg-white/20 disabled:opacity-30 disabled:cursor-not-allowed';

  return (
    <div className="flex items-center gap-1 shrink-0" data-testid="line-order-controls">
      <button
        ref={handleRef}
        type="button"
        data-testid="line-order-handle"
        aria-label={`Drag to move line ${index + 1}. Or use the arrow keys, or the move up and move down buttons.`}
        title="Drag to move this line"
        disabled={count < 2}
        className={`${btn} cursor-grab active:cursor-grabbing select-none ${drag ? 'bg-emerald-500/40' : ''}`}
        style={{ touchAction: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onLostPointerCapture}
        onKeyDown={onHandleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        <GripVertical className="h-4 w-4" aria-hidden />
      </button>
      <button
        type="button"
        data-testid="line-order-up"
        aria-label={`Move line ${index + 1} up`}
        title="Move line up"
        disabled={!canMoveLineItem(index, -1, count)}
        className={btn}
        onClick={() => step(-1)}
      >
        <ArrowUp className="h-4 w-4" aria-hidden />
      </button>
      <button
        type="button"
        data-testid="line-order-down"
        aria-label={`Move line ${index + 1} down`}
        title="Move line down"
        disabled={!canMoveLineItem(index, 1, count)}
        className={btn}
        onClick={() => step(1)}
      >
        <ArrowDown className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

/** Screen-reader live region for reorder announcements. */
export function LineOrderAnnouncer({ message }: { message: string }) {
  return (
    <div className="sr-only" role="status" aria-live="polite" data-testid="line-order-announcer">
      {message}
    </div>
  );
}
