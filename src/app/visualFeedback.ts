import { cleanup, computed, signal } from "nsh";
import { motionFeedback } from "../design/motion";
import type { OperationKind } from "./operations";

// 描述已经确认的 Git 操作视觉反馈目标；仅用于驱动局部 UI 反馈，不参与 Git 业务逻辑。
export type VisualTarget =
  | { readonly type: "commit"; readonly sha: string }
  | { readonly type: "file"; readonly path: string }
  | { readonly type: "ref"; readonly name: string }
  | { readonly type: "worktree"; readonly path: string }
  | { readonly type: "stash"; readonly id: string };

export interface VisualChange {
  readonly id: number;
  readonly operationId?: number;
  readonly repoId: string;
  readonly epoch: number;
  readonly kind: OperationKind;
  readonly targets: readonly VisualTarget[];
}

export type VisualChangeInput = {
  operationId?: number;
  repoId: string;
  epoch: number;
  kind: OperationKind;
  targets: readonly VisualTarget[];
};

let nextVisualChangeId = 1;

// 应用层短期已确认视觉反馈：
// - 按 repoId + epoch 严格隔离，避免 A -> B -> A 切仓或过期响应造成跨仓库误播；
// - 覆盖式存储并附带单一定时器 TTL 过期，不累积事件队列；
// - 消费端按 change.id 去重，保证重新挂载、滚动或后台刷新不会重复播放同一反馈。
export function createVisualFeedback(options: {
  repo: () => string;
  epochOf: (repoId: string) => number;
  ttl?: number;
}) {
  const ttl = options.ttl ?? motionFeedback.ttl;
  const changes = signal<ReadonlyMap<string, VisualChange>>(new Map());
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function clearTimer(repoId: string) {
    const timer = timers.get(repoId);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(repoId);
    }
  }

  function clear(repoId?: string) {
    if (repoId === undefined) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (changes().size > 0) changes.set(new Map());
      return;
    }
    clearTimer(repoId);
    if (!changes().has(repoId)) return;
    const next = new Map(changes());
    next.delete(repoId);
    changes.set(next);
  }

  function record(input: VisualChangeInput): VisualChange | undefined {
    if (!input.repoId || input.targets.length === 0) return undefined;
    const change: VisualChange = {
      id: nextVisualChangeId++,
      operationId: input.operationId,
      repoId: input.repoId,
      epoch: input.epoch,
      kind: input.kind,
      targets: input.targets,
    };
    const next = new Map(changes());
    next.set(input.repoId, change);
    changes.set(next);
    clearTimer(input.repoId);
    if (ttl > 0) {
      timers.set(
        input.repoId,
        setTimeout(() => {
          timers.delete(input.repoId);
          const cur = changes().get(input.repoId);
          if (cur?.id === change.id) clear(input.repoId);
        }, ttl),
      );
    }
    return change;
  }

  const current = computed<VisualChange | undefined>(() => {
    const id = options.repo();
    if (!id) return undefined;
    const change = changes().get(id);
    if (!change) return undefined;
    if (change.epoch !== options.epochOf(id)) return undefined;
    return change;
  });

  cleanup(() => clear());

  return {
    current,
    record,
    clear,
  };
}

export type VisualFeedback = ReturnType<typeof createVisualFeedback>;
