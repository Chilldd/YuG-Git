import { cleanup, effect, type ViewRef } from "nsh";
import type { ControlFocusBinder } from "../ui/controls";

export function createBannerFocus(activeKey: () => string, count: () => number, fallback: () => void) {
  const refs = new Map<string, ViewRef>();
  const mountOrder = new Map<string, number>();
  let mountSeq = 0;
  let focusedKey: string | null = null;
  let restoreEpoch = 0;
  let blurTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelBlurTimer = () => {
    if (blurTimer !== undefined) {
      clearTimeout(blurTimer);
      blurTimer = undefined;
    }
  };
  cleanup(cancelBlurTimer);

  const bindFocus: ControlFocusBinder = (key) => {
    let current: ViewRef | null = null;
    return {
      controlRef: (node: ViewRef | null) => {
        if (node) {
          current = node;
          refs.set(key, node);
          mountOrder.set(key, ++mountSeq);
        } else if (current && refs.get(key) === current) {
          current = null;
          refs.delete(key);
          mountOrder.delete(key);
        }
      },
      onFocusIn: () => {
        cancelBlurTimer();
        focusedKey = key;
        restoreEpoch++;
      },
    };
  };

  const restoreFocus = (key: string, epoch: number) => {
    if (epoch !== restoreEpoch || focusedKey !== key) return;
    let targetKey = key;
    let target = refs.get(key);
    if (!target) {
      let firstOrder = Infinity;
      for (const [candidateKey, order] of mountOrder) {
        if (order < firstOrder && refs.has(candidateKey)) {
          firstOrder = order;
          targetKey = candidateKey;
        }
      }
      target = refs.get(targetKey);
    }
    if (!target) {
      focusedKey = null;
      fallback();
      return;
    }
    cancelBlurTimer();
    focusedKey = targetKey;
    target.focus();
  };

  let prevActiveKey = "";
  let prevTotal = 0;
  effect(() => {
    const nextKey = activeKey();
    const nextTotal = count();
    const keyChanged = nextKey !== prevActiveKey;
    const overflowRemoved = prevTotal > 1 && nextTotal <= 1;
    prevActiveKey = nextKey;
    prevTotal = nextTotal;
    if (overflowRemoved) {
      refs.delete("bannerOverflowNext");
      mountOrder.delete("bannerOverflowNext");
    }
    if (!keyChanged && !overflowRemoved) return;
    if (!focusedKey) return;
    const key = focusedKey;
    const epoch = ++restoreEpoch;
    queueMicrotask(() => restoreFocus(key, epoch));
  });
  function onFocusOut() {
    restoreEpoch++;
    cancelBlurTimer();
    blurTimer = setTimeout(() => {
      blurTimer = undefined;
      focusedKey = null;
    }, 0);
  }
  function clearControls() {
    refs.clear();
    mountOrder.clear();
    mountSeq = 0;
  }
  return { bindFocus, onFocusOut, clearControls };
}
