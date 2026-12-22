import { computed, cleanup, effect, keymap, signal, type ScrollRef, type ViewRef } from "nsh";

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

type VirtualListNavigationOptions = {
  count: () => number;
  rowStep: () => number;
  viewport: ReturnType<typeof createVirtualViewport>;
  virtualWindow: () => VirtualWindow;
  scrollRef: () => ScrollRef | undefined;
  containerRef: () => ViewRef | undefined;
  viewportHeight?: () => number;
  offset?: () => number;
  selectedIndex?: () => number;
  onIndex?: (index: number) => void;
  resetKey?: () => unknown;
};

export function createVirtualListNavigation(opts: VirtualListNavigationOptions) {
  const rowRefs = new Map<number, { node?: ViewRef }>();
  const focusRequest = signal(0);
  let cursor = -1;
  let rowFocused = false;
  let containerFocused = false;
  let focusedScrollTop = 0;
  let pendingFocus: number | undefined;
  let unbindKeys: (() => void) | undefined;
  let unbindScheduled = false;

  const total = () => opts.count();
  const step = () => Math.max(1, opts.rowStep());
  const viewHeight = () => {
    const measured = opts.viewport.viewportHeight();
    return measured > 0 ? measured : opts.viewportHeight?.() ?? DEFAULT_VIEWPORT_HEIGHT;
  };
  const offset = () => Math.max(0, opts.offset?.() ?? 0);
  const resolveIndex = () => {
    const n = total();
    if (n <= 0) return -1;
    if (cursor >= 0 && cursor < n) return cursor;
    const selected = opts.selectedIndex?.() ?? -1;
    return selected >= 0 && selected < n ? selected : 0;
  };

  function ensureVisible(index: number) {
    const n = total();
    if (n <= 0) return;
    const s = step();
    const height = Math.max(s, viewHeight());
    const current = Math.max(0, opts.viewport.scrollTop() - offset());
    const top = index * s;
    const bottom = top + s;
    let next = current;
    if (top < current) next = top;
    else if (bottom > current + height) next = bottom - height;
    const maxScroll = Math.max(0, n * s - height);
    next = Math.min(Math.max(0, next), maxScroll);
    if (Math.abs(next - current) < 0.5) return;
    const absolute = Math.round(offset() + next);
    if (absolute !== opts.viewport.scrollTop()) opts.viewport.scrollTop.set(absolute);
    opts.scrollRef()?.scrollTo({ y: absolute, animated: false });
  }

  function focusIndex(index: number) {
    const n = total();
    if (n <= 0) return;
    const target = Math.max(0, Math.min(n - 1, index));
    cursor = target;
    opts.onIndex?.(target);
    ensureVisible(target);
    pendingFocus = target;
    focusRequest.update((value) => value + 1);
  }

  function handleKey(key: string) {
    const n = total();
    if (n <= 0) return;
    const base = resolveIndex();
    if (base < 0) return;
    const page = Math.max(1, Math.floor(viewHeight() / step()) - 1);
    let next: number;
    switch (key) {
      case "ArrowDown":
      case "Down":
        next = base + 1;
        break;
      case "ArrowUp":
      case "Up":
        next = base - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = n - 1;
        break;
      case "PageDown":
        next = base + page;
        break;
      case "PageUp":
        next = base - page;
        break;
      default:
        return;
    }
    const clamped = Math.max(0, Math.min(n - 1, next));
    if (clamped === base && cursor === clamped && rowFocused) return;
    focusIndex(clamped);
  }

  function bindKeys() {
    if (unbindKeys) return;
    unbindKeys = keymap.bind(
      {
        up: () => handleKey("ArrowUp"),
        down: () => handleKey("ArrowDown"),
        home: () => handleKey("Home"),
        end: () => handleKey("End"),
        pageup: () => handleKey("PageUp"),
        pagedown: () => handleKey("PageDown"),
      },
      { when: "notEditing", forFocus: true },
    );
  }

  function unbindKeysNow() {
    unbindKeys?.();
    unbindKeys = undefined;
  }

  function scheduleUnbind() {
    if (unbindScheduled) return;
    unbindScheduled = true;
    queueMicrotask(() => {
      unbindScheduled = false;
      if (!rowFocused && !containerFocused) unbindKeysNow();
    });
  }

  cleanup(unbindKeysNow);

  effect(() => {
    const win = opts.virtualWindow();
    focusRequest();
    for (const [index, entry] of rowRefs) {
      if (!entry.node || index < win.start || index >= win.end) rowRefs.delete(index);
    }
    const target = pendingFocus;
    if (target == null) return;
    if (target < 0 || target >= total()) {
      pendingFocus = undefined;
      return;
    }
    const node = rowRefs.get(target)?.node;
    if (node) {
      pendingFocus = undefined;
      rowFocused = true;
      focusedScrollTop = opts.viewport.scrollTop();
      bindKeys();
      node.focus();
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (!active || pendingFocus !== target) return;
      const retry = rowRefs.get(target)?.node;
      if (!retry) return;
      pendingFocus = undefined;
      rowFocused = true;
      focusedScrollTop = opts.viewport.scrollTop();
      bindKeys();
      retry.focus();
    });
    cleanup(() => {
      active = false;
    });
  });

  effect(() => {
    const win = opts.virtualWindow();
    if (!rowFocused || cursor < 0) return;
    if (cursor >= win.start && cursor < win.end) return;
    rowFocused = false;
    const container = opts.containerRef();
    if (container) {
      // 焦点行被滚出虚拟窗口后不再挂载，主动把键盘导航交给列表容器。
      containerFocused = true;
      bindKeys();
      container.focus();
    }
  });

  if (opts.resetKey) {
    const readResetKey = opts.resetKey;
    effect(() => {
      readResetKey();
      const wasRowFocused = rowFocused;
      cursor = -1;
      pendingFocus = undefined;
      rowRefs.clear();
      if (wasRowFocused) {
        rowFocused = false;
        const container = opts.containerRef();
        if (container) {
          containerFocused = true;
          bindKeys();
          container.focus();
        }
      }
    });
  }

  return {
    rowRef(index: number) {
      const entry: { node?: ViewRef } = {};
      return (node?: ViewRef) => {
        if (node) {
          entry.node = node;
          rowRefs.set(index, entry);
          if (pendingFocus === index) {
            queueMicrotask(() => {
              if (pendingFocus !== index || !entry.node) return;
              pendingFocus = undefined;
              rowFocused = true;
              focusedScrollTop = opts.viewport.scrollTop();
              bindKeys();
              entry.node.focus();
            });
          }
        } else {
          entry.node = undefined;
          if (rowRefs.get(index) === entry) rowRefs.delete(index);
        }
      };
    },
    onRowFocus(index: number) {
      cursor = index;
      rowFocused = true;
      focusedScrollTop = opts.viewport.scrollTop();
      pendingFocus = undefined;
      bindKeys();
    },
    onRowBlur(index: number) {
      if (cursor !== index) return;
      if (Math.abs(opts.viewport.scrollTop() - focusedScrollTop) > 0.5) {
        rowFocused = false;
        const container = opts.containerRef();
        if (container) {
          containerFocused = true;
          bindKeys();
          container.focus();
        }
        return;
      }
      const win = opts.virtualWindow();
      // 行被滚出虚拟窗口而卸载时由 effect 把焦点交给列表容器，不在这里提前解绑按键。
      if (index < win.start || index >= win.end) return;
      rowFocused = false;
      scheduleUnbind();
    },
    onContainerFocus() {
      containerFocused = true;
      if (cursor < 0 || cursor >= total()) {
        const selected = opts.selectedIndex?.() ?? 0;
        cursor = selected >= 0 && selected < total() ? selected : 0;
      }
      bindKeys();
    },
    onContainerBlur() {
      containerFocused = false;
      scheduleUnbind();
    },
    focusRow(index: number) {
      const n = total();
      if (index < 0 || index >= n) return;
      const node = rowRefs.get(index)?.node;
      if (!node) return;
      cursor = index;
      focusedScrollTop = opts.viewport.scrollTop();
      pendingFocus = undefined;
      rowFocused = true;
      bindKeys();
      node.focus();
    },
    focusIndex,
  };
}
