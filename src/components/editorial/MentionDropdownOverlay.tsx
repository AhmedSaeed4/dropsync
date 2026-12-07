'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';

/**
 * MentionDropdownOverlay — the floating #drop / @member picker list for every editorial host.
 *
 * The list portals to document.body and paints `position: fixed`, so no scrolling or
 * overflow-hidden ancestor (the modal body, the chat messages list, the phone sheet) can clip
 * it. It is positioned from the live getBoundingClientRect() of an ANCHOR element (each host's
 * former positioned ancestor) and re-measures on open, on every scroll anywhere in the
 * document, on window / visualViewport resize, and whenever the anchor or the list resizes.
 *
 * Height: capped at 240px AND to the space actually on screen, so the list keeps its own
 * internal scroll (the host className carries overflow-y-auto) and every row stays reachable.
 * Side: above the anchor by default (today's direction); it flips below only when the space
 * above cannot show the list and the space below is larger. Above placement is drawn with
 * translateY(-100%), so the rendered content height never matters for the bottom edge.
 *
 * The host's existing dropdownRef/userDropdownRef attaches to the rendered list node, which
 * keeps the hook's blur guard (relatedTarget containment) and its highlight scrollIntoView
 * working unchanged through the portal.
 */

const VIEWPORT_MARGIN = 8;        // px kept free at every viewport edge
const ANCHOR_GAP = 4;             // px between the anchor and the list (the old mb-1)
const MAX_LIST_HEIGHT = 240;      // px, the old max-h-[240px]
const MIN_LIST_HEIGHT = 24;       // below this there is nowhere usable to draw
// Above every surface the six hosts can float over: editorial modal z-50, mobile sticker
// sheet z-[211], ETM fullscreen wrapper z-[999], TextRenderSurface menus z-[1101].
const OVERLAY_Z_INDEX = 1200;
// An anchor taller than half the viewport (ETM fullscreen: the editor area fills the screen)
// is a container, not a line to hang a list off — use the caret line instead when we have one.
const OVERSIZED_ANCHOR_RATIO = 0.5;

// Layout measurement on the client, plain effect during SSR (the overlay only mounts after
// an interaction, but Next still renders client components on the server).
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export type OverlayAlign = 'stretch' | 'start' | 'end';

export interface MentionDropdownOverlayProps {
  /** Host element the list is positioned against (each site's old positioned ancestor). */
  anchorRef: RefObject<HTMLElement | null>;
  /** Host's dropdownRef/userDropdownRef — attached to the real list node. */
  listRef: RefObject<HTMLDivElement | null>;
  /** Horizontal alignment against the anchor: stretch = anchor width, start = left, end = right. */
  align?: OverlayAlign;
  /** Fixed width in px (site 3 keeps w-[260px]); defaults to the anchor width. */
  width?: number;
  /** Host classes for the list (border/background/rounded/shadow/overflow-y-auto/…). */
  className?: string;
  /** Host inline style (e.g. touchAction: 'pan-y'). */
  style?: CSSProperties;
  children: ReactNode;
}

interface Placement {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  above: boolean;
}

function samePlacement(a: Placement | null, b: Placement | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.left === b.left && a.width === b.width &&
    a.maxHeight === b.maxHeight && a.above === b.above;
}

function measurePlacement(
  anchor: HTMLElement,
  list: HTMLDivElement | null,
  align: OverlayAlign,
  fixedWidth: number | undefined,
): Placement | null {
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null; // detached / display:none

  // visualViewport tracks the phone keyboard; fall back to the layout viewport.
  const vv = window.visualViewport;
  const viewLeft = vv?.offsetLeft ?? 0;
  const viewTop = vv?.offsetTop ?? 0;
  const viewRight = viewLeft + (vv?.width ?? window.innerWidth);
  const viewBottom = viewTop + (vv?.height ?? window.innerHeight);
  const viewHeight = viewBottom - viewTop;

  // Vertical reference line. Normally the anchor's own box (today's above-the-editor
  // direction). An oversized anchor collapses to the caret line so the list stays next to
  // the typing position instead of hugging a screen edge (ETM fullscreen).
  let refTop = rect.top;
  let refBottom = rect.bottom;
  if (rect.height > viewHeight * OVERSIZED_ANCHOR_RATIO) {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const caret = selection.getRangeAt(0).getBoundingClientRect();
      // Only a caret that really lives inside the anchor is a better line than its box.
      if (caret.height > 0 && caret.top >= rect.top - 1 && caret.bottom <= rect.bottom + 1) {
        refTop = caret.top;
        refBottom = caret.bottom;
      }
    }
  }

  const spaceAbove = Math.max(0, refTop - ANCHOR_GAP - viewTop - VIEWPORT_MARGIN);
  const spaceBelow = Math.max(0, viewBottom - refBottom - ANCHOR_GAP - VIEWPORT_MARGIN);
  const contentHeight = list?.scrollHeight ?? 0;
  const wanted = Math.min(MAX_LIST_HEIGHT, Math.max(contentHeight, MIN_LIST_HEIGHT));
  // Keep today's direction when it can show the list; otherwise flip only to the larger side.
  const above = spaceAbove >= wanted || spaceAbove >= spaceBelow;
  const available = above ? spaceAbove : spaceBelow;
  const maxHeight = Math.min(MAX_LIST_HEIGHT, available);
  if (maxHeight < MIN_LIST_HEIGHT) return null; // nothing usable on either side: hide, never misposition

  const maxWidth = Math.max(0, viewRight - viewLeft - VIEWPORT_MARGIN * 2);
  const width = Math.max(0, Math.min(fixedWidth ?? rect.width, maxWidth));
  const preferredLeft = align === 'end' ? rect.right - width : rect.left;
  const left = Math.min(
    Math.max(preferredLeft, viewLeft + VIEWPORT_MARGIN),
    viewRight - VIEWPORT_MARGIN - width,
  );

  return {
    top: above ? refTop - ANCHOR_GAP : refBottom + ANCHOR_GAP,
    left,
    width,
    maxHeight,
    above,
  };
}

export function MentionDropdownOverlay({
  anchorRef,
  listRef,
  align = 'stretch',
  width,
  className,
  style,
  children,
}: MentionDropdownOverlayProps) {
  const [placement, setPlacement] = useState<Placement | null>(null);
  const placementRef = useRef<Placement | null>(null);

  // No dependency array on purpose: the hosts re-render on every keystroke, and a re-measure
  // per render keeps the overlay honest when the query changes the row count without a size
  // change. setPlacement only fires when a value actually changed, so this cannot loop.
  useIsomorphicLayoutEffect(() => {
    const measure = () => {
      const anchor = anchorRef.current;
      const next = anchor && anchor.isConnected
        ? measurePlacement(anchor, listRef.current, align, width)
        : null;
      if (samePlacement(placementRef.current, next)) return;
      placementRef.current = next;
      setPlacement(next);
    };

    measure();
    window.addEventListener('resize', measure);
    // Capture phase: the modal body / messages list / sheet scroll under the fixed overlay.
    document.addEventListener('scroll', measure, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', measure);
    vv?.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (listRef.current) observer?.observe(listRef.current);

    return () => {
      window.removeEventListener('resize', measure);
      document.removeEventListener('scroll', measure, true);
      vv?.removeEventListener('resize', measure);
      vv?.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  });

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={listRef}
      className={className}
      style={{
        position: 'fixed',
        zIndex: OVERLAY_Z_INDEX,
        top: placement?.top ?? 0,
        left: placement?.left ?? 0,
        width: placement?.width,
        maxHeight: placement?.maxHeight,
        transform: placement?.above ? 'translateY(-100%)' : undefined,
        // First paint before the layout effect measures: invisible, never mispositioned.
        visibility: placement ? undefined : 'hidden',
        ...style,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
