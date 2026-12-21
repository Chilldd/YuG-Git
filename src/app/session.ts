import { signal } from "nsh";

// 仓库绑定代际守卫：重定位或移除后推进代际，使旧异步响应与缓存自动失效。
export function createSessionGuard() {
  const bindingEpochs = new Map<string, number>();
  const bindingEpochVersion = signal(0);

  function epochOf(id: string): number {
    bindingEpochVersion();
    return bindingEpochs.get(id) ?? 0;
  }

  function bumpEpoch(id: string): number {
    const next = epochOf(id) + 1;
    bindingEpochs.set(id, next);
    bindingEpochVersion.update((value) => value + 1);
    return next;
  }

  function isCurrent(
    id: string,
    epoch: number,
    ticket: number,
    context: { disposed: boolean; currentRepo: string; navigation: number },
  ): boolean {
    return (
      !context.disposed &&
      context.currentRepo === id &&
      epoch === epochOf(id) &&
      ticket === context.navigation
    );
  }

  return { epochOf, bumpEpoch, isCurrent };
}
