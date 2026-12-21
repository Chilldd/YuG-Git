import { computed, signal } from "nsh";

export const VIRTUALIZE_MIN_ITEMS = 50;
export const VIRTUALIZE_OVERSCAN = 10;
export const DEFAULT_VIEWPORT_HEIGHT = 900;

export type VirtualWindow = {
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
};

export function computeVirtualWindow(
  totalCount: number,
  rowStep: number,
  scrollTop: number,
  viewportHeight: number,
): VirtualWindow {
  if (totalCount <= 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  }
  if (totalCount <= VIRTUALIZE_MIN_ITEMS || rowStep <= 0) {
    return { start: 0, end: totalCount, topSpacer: 0, bottomSpacer: 0 };
  }
  const viewH = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const totalHeight = totalCount * rowStep;
  const clampedScroll = Math.min(Math.max(0, scrollTop), Math.max(0, totalHeight - viewH));
  const firstVisible = Math.floor(clampedScroll / rowStep);
  const visibleCount = Math.ceil(viewH / rowStep) + 1;
  const start = Math.max(0, firstVisible - VIRTUALIZE_OVERSCAN);
  const end = Math.min(totalCount, firstVisible + visibleCount + VIRTUALIZE_OVERSCAN);
  return {
    start,
    end,
    topSpacer: start * rowStep,
    bottomSpacer: Math.max(0, totalCount - end) * rowStep,
  };
}

export function createVirtualWindow(
  count: () => number,
  rowStep: () => number,
  scrollTop: () => number,
  viewportHeight: () => number,
) {
  let prev: VirtualWindow | undefined;
  return computed(() => {
    const next = computeVirtualWindow(count(), rowStep(), scrollTop(), viewportHeight());
    if (
      prev &&
      prev.start === next.start &&
      prev.end === next.end &&
      prev.topSpacer === next.topSpacer &&
      prev.bottomSpacer === next.bottomSpacer
    ) {
      return prev;
    }
    prev = next;
    return next;
  });
}

export function createVirtualViewport() {
  const scrollTop = signal(0);
  const viewportHeight = signal(0);
  return {
    scrollTop,
    viewportHeight,
    onLayout(e: { bounds: { size: { height: number } } }) {
      const height = e.bounds.size.height;
      if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
    },
    onScroll(e: { offset: { y: number }; size: { height: number } }) {
      const y = Math.max(0, e.offset.y);
      if (y !== scrollTop()) scrollTop.set(y);
      const height = e.size.height;
      if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
    },
  };
}
