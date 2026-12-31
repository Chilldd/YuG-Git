import { computed, signal, keymap, cleanup, type ScrollRef, type ViewRef } from "nsh";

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
    const totalCount = count();
    // 小列表不启用虚拟化时直接短路，不订阅 scrollTop/viewportHeight，避免滚动每帧触发 JS 重算。
    const next =
      totalCount <= 0
        ? { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 }
        : totalCount <= VIRTUALIZE_MIN_ITEMS
          ? { start: 0, end: totalCount, topSpacer: 0, bottomSpacer: 0 }
          : computeVirtualWindow(totalCount, rowStep(), scrollTop(), viewportHeight());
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
      const height = Math.round(e.bounds.size.height);
      if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
    },
    onScroll(e: { offset: { y: number }; size: { height: number } }) {
      const y = Math.round(Math.max(0, e.offset.y));
      if (y !== scrollTop()) scrollTop.set(y);
      const height = Math.round(e.size.height);
      if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
    },
  };
}

export type RowNavigation = {
  focus: () => void;
  controlRef: (node: ViewRef | null) => void;
  onFocus: () => void;
  onBlur: () => void;
};

// 行节点支持按槽位复用或按稳定业务 key 渲染。先将目标逻辑行滚入窗口，重新布局后再用新窗口起点定位对应行。
export function createRowNavigation(
  viewport: ReturnType<typeof createVirtualViewport>,
  window: () => VirtualWindow,
  count: () => number,
  step: () => number,
  inset = () => 0,
) {
  type RegisteredRow = {
    slot: () => number;
    getNode: () => ViewRef | null;
  };
  const rows = new Set<RegisteredRow>();
  let scroll: ScrollRef | null = null;
  let request = 0;

  function findBySlot(targetSlot: number): ViewRef | null {
    for (const entry of rows) {
      if (entry.slot() === targetSlot) {
        const node = entry.getNode();
        if (node) return node;
      }
    }
    return null;
  }

  function focusIndex(targetIndex: number) {
    const total = count();
    if (total <= 0) return;
    const next = Math.max(0, Math.min(total - 1, targetIndex));
    const height = viewport.viewportHeight();
    const top = inset() + step() * next;
    const y = Math.max(0, Math.min(top, Math.max(viewport.scrollTop(), top + step() - height)));
    if (scroll && height > 0 && y !== viewport.scrollTop()) {
      viewport.scrollTop.set(y);
      scroll.scrollTo({ y, animated: false });
    }
    const token = ++request;
    queueMicrotask(() => {
      if (token !== request || next >= count()) return;
      const target = findBySlot(next - window().start);
      target?.focus();
      target?.reveal({ vertical: "nearest", animated: false });
    });
  }

  function bind(slot: () => number): RowNavigation {
    let current: ViewRef | null = null;
    let unbind: (() => void) | undefined;
    const entry: RegisteredRow = {
      slot,
      getNode: () => current,
    };
    function onBlur() {
      unbind?.();
      unbind = undefined;
    }
    cleanup(() => {
      onBlur();
      rows.delete(entry);
    });
    return {
      focus: () => current?.focus(),
      controlRef(node) {
        current = node;
        if (node) rows.add(entry);
        else rows.delete(entry);
      },
      onBlur,
      onFocus() {
        onBlur();
        unbind = keymap.bind({
          ArrowDown: move, ArrowUp: move, Home: move, End: move, PageDown: move, PageUp: move,
        }, { forFocus: true, repeat: true });
      },
    };

    function move({ keystroke }: { keystroke: string }) {
      const height = viewport.viewportHeight();
      const page = Math.max(1, Math.floor(height / step()));
      const from = window().start + slot();
      let next: number;
      switch (keystroke) {
        case "ArrowDown": next = from + 1; break;
        case "ArrowUp": next = from - 1; break;
        case "Home": next = 0; break;
        case "End": next = count() - 1; break;
        case "PageDown": next = from + page; break;
        case "PageUp": next = from - page; break;
        default: return;
      }
      focusIndex(next);
    }
  }
  return { bind, focusIndex, attach: (ref: ScrollRef | null) => { scroll = ref; } };
}
