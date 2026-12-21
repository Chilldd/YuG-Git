import { batch, cleanup, computed, effect, signal, untracked, type Signal } from "nsh";
import { pathOf, type Change, type GitService, type ServiceResult } from "../contracts/git";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import type { Detail } from "../contracts/history";
import {
  BoundedLru,
  COMMIT_DETAIL_CACHE_MAX,
  COMMIT_DIFF_CACHE_MAX,
  historyFileRow,
} from "./historyModel";

export interface HistoryDetailOptions {
  service: GitService;
  repo: () => string;
  headKey: () => string;
  visible: () => boolean;
  currentEpoch: () => number;
  selectedId: () => string | undefined;
  activeParent: () => string | null;
  pending: () => boolean;
  path: Signal<string>;
}

export function createHistoryDetail(options: HistoryDetailOptions) {
  const { service, repo, headKey, visible, currentEpoch, selectedId, activeParent, pending, path } = options;
  const detailCache = new BoundedLru<Detail>(COMMIT_DETAIL_CACHE_MAX);
  const diffCache = new BoundedLru<DiffContent>(COMMIT_DIFF_CACHE_MAX);
  let loadedDetailEpoch = -1;
  let loadedPatchEpoch = -1;
  let hasDetail = false;

  const detail = signal<ServiceResult<Detail>>();
  const detailRepo = signal("");
  const detailEpoch = signal(-1);
  const detailCommit = signal("");
  const detailParent = signal("");
  const retryDetail = signal(0);
  const retryPatch = signal(0);
  let lastDetailRetry = 0;
  let resetSeq = 0;

  effect(() => {
    const commit = selectedId();
    const parent = activeParent();
    const parentKey = parent ?? "";
    const id = repo();
    const current = currentEpoch();
    const retryCount = retryDetail();
    if (!visible()) return;
    if (!id || !headKey() || !commit) {
      hasDetail = false;
      let active = true;
      cleanup(() => {
        active = false;
      });
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          path.set("");
          detail.set(undefined);
          detailRepo.set("");
          detailEpoch.set(-1);
          detailCommit.set("");
          detailParent.set("");
        });
        loadedDetailEpoch = -1;
      });
      return;
    }
    const isRetry = retryCount !== lastDetailRetry;
    lastDetailRetry = retryCount;
    const alreadyLoaded = untracked(
      () =>
        detailRepo() === id &&
        detailEpoch() === current &&
        detailCommit() === commit &&
        detailParent() === parentKey &&
        detail()?.ok === true &&
        loadedDetailEpoch === current,
    );
    if (alreadyLoaded && !isRetry) return;

    const cacheKey = `${id}\0${current}\0${commit}\0${parentKey}`;
    if (!isRetry) {
      const cached = detailCache.get(cacheKey);
      if (cached) {
        const sameSelection = untracked(
          () =>
            detailRepo() === id &&
            detailEpoch() === current &&
            detailCommit() === commit &&
            detailParent() === parentKey,
        );
        hasDetail = true;
        let active = true;
        cleanup(() => {
          active = false;
        });
        queueMicrotask(() => {
          if (!active || untracked(repo) !== id || untracked(currentEpoch) !== current) return;
          batch(() => {
            if (!sameSelection) path.set("");
            detailRepo.set(id);
            detailEpoch.set(current);
            detailCommit.set(commit);
            detailParent.set(parentKey);
            detail.set({ ok: true, value: cached });
          });
          loadedDetailEpoch = current;
        });
        return;
      }
    }

    const sameRepo = untracked(() => detailRepo() === id && loadedDetailEpoch === current);
    let active = true;
    if (!sameRepo) {
      hasDetail = false;
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          path.set("");
          detail.set(undefined);
          detailRepo.set("");
          detailEpoch.set(-1);
          detailCommit.set("");
          detailParent.set("");
        });
        loadedDetailEpoch = -1;
      });
    }
    const clearTimer =
      hasDetail && sameRepo
        ? setTimeout(() => {
            if (active) {
              hasDetail = false;
              batch(() => {
                path.set("");
                detail.set(undefined);
                detailRepo.set("");
                detailEpoch.set(-1);
                detailCommit.set("");
                detailParent.set("");
              });
              loadedDetailEpoch = -1;
            }
          }, 120)
        : undefined;
    cleanup(() => {
      active = false;
      if (clearTimer !== undefined) clearTimeout(clearTimer);
    });
    void service.commitDetail(id, commit, parent).then((result) => {
      if (clearTimer !== undefined) clearTimeout(clearTimer);
      if (active && untracked(repo) === id && untracked(currentEpoch) === current) {
        if (result.ok) detailCache.set(cacheKey, result.value);
        hasDetail = result.ok;
        loadedDetailEpoch = current;
        batch(() => {
          path.set("");
          detailRepo.set(id);
          detailEpoch.set(current);
          detailCommit.set(commit);
          detailParent.set(parentKey);
          detail.set(result);
        });
      }
    });
  });

  const activeDetail = computed(() => {
    const id = repo();
    const commit = selectedId();
    if (!id || !commit) return undefined;
    return detailRepo() === id && detailEpoch() === currentEpoch() && detailCommit() === commit
      ? detail()
      : undefined;
  });
  const info = computed(() => {
    const response = activeDetail();
    return response?.ok ? response.value : undefined;
  });
  const detailError = computed(() => {
    const response = activeDetail();
    return response && !response.ok ? response.error : undefined;
  });
  const detailLoading = computed(
    () => visible() && (pending() || (!!selectedId() && !activeDetail())),
  );
  const files = computed(() => info()?.files.map(historyFileRow) ?? []);
  const file = computed(() => files().find((f) => pathOf(f) === path()) ?? files()[0]);

  const fullContextSelection = signal<{
    commitId: string;
    parentId: string;
    path: string;
    full: boolean;
  }>();
  const fullContext = computed(() => {
    const target = info();
    const entry = file();
    const sel = fullContextSelection();
    if (!target || !entry || !sel) return false;
    return (
      sel.commitId === target.commit.id &&
      sel.parentId === (target.parentId ?? "") &&
      sel.path === pathOf(entry) &&
      sel.full
    );
  });

  const patch = signal<{
    repoId: string;
    epoch: number;
    commitId: string;
    parentId: string | null;
    file: Change;
    fullContext: boolean;
    response: ServiceResult<DiffContent>;
  }>();
  const activePatch = computed(() => {
    const currentPatch = patch();
    const id = repo();
    return currentPatch && !!id && currentPatch.repoId === id && currentPatch.epoch === currentEpoch()
      ? currentPatch
      : undefined;
  });
  let lastPatchRetry = 0;

  effect(() => {
    const target = info();
    const entry = file();
    const id = repo();
    const current = currentEpoch();
    const full = fullContext();
    const retryCount = retryPatch();
    if (!visible()) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    if (!id || !target || !entry) {
      queueMicrotask(() => {
        if (active) {
          loadedPatchEpoch = -1;
          patch.set(undefined);
        }
      });
      return;
    }
    const isRetry = retryCount !== lastPatchRetry;
    lastPatchRetry = retryCount;
    const entryPath = pathOf(entry);
    const parentId = target.parentId ?? null;
    const prev = untracked(patch);
    if (
      !isRetry &&
      prev &&
      prev.repoId === id &&
      prev.epoch === current &&
      prev.commitId === target.commit.id &&
      prev.parentId === parentId &&
      pathOf(prev.file) === entryPath &&
      prev.fullContext === full &&
      prev.response.ok &&
      loadedPatchEpoch === current
    ) {
      return;
    }
    const cacheKey = `${id}\0${current}\0${target.commit.id}\0${parentId ?? ""}\0${entryPath}\0${full ? "1" : "0"}`;
    if (!isRetry) {
      const cached = diffCache.get(cacheKey);
      if (cached) {
        queueMicrotask(() => {
          if (!active || untracked(repo) !== id || untracked(currentEpoch) !== current) return;
          loadedPatchEpoch = current;
          patch.set({
            repoId: id,
            epoch: current,
            commitId: target.commit.id,
            parentId,
            file: entry,
            fullContext: full,
            response: { ok: true, value: cached },
          });
        });
        return;
      }
    }
    if (
      prev &&
      (prev.repoId !== id ||
        prev.epoch !== current ||
        prev.commitId !== target.commit.id ||
        prev.parentId !== parentId ||
        !prev.response.ok ||
        !hasTextPatch(prev.response.value))
    ) {
      queueMicrotask(() => {
        if (active) {
          loadedPatchEpoch = -1;
          patch.set(undefined);
        }
      });
    }
    void service
      .commitFileDiff(id, target.commit.id, parentId, entryPath, full)
      .then((result) => {
        if (active && untracked(repo) === id && untracked(currentEpoch) === current) {
          if (result.ok) diffCache.set(cacheKey, result.value);
          loadedPatchEpoch = current;
          patch.set({
            repoId: id,
            epoch: current,
            commitId: target.commit.id,
            parentId,
            file: entry,
            fullContext: full,
            response: result,
          });
        }
      });
  });

  return {
    detail: activeDetail,
    detailError,
    detailLoading,
    info,
    files,
    file,
    patch: activePatch,
    fullContext,
    retryDetail: () => retryDetail.update((n) => n + 1),
    retryPatch: () => retryPatch.update((n) => n + 1),
    setFullContext(full: boolean) {
      const target = info();
      const entry = file();
      if (!target || !entry) return;
      fullContextSelection.set({
        commitId: target.commit.id,
        parentId: target.parentId ?? "",
        path: pathOf(entry),
        full,
      });
    },
    toggleFullContext() {
      const target = info();
      const entry = file();
      if (!target || !entry) return;
      fullContextSelection.set({
        commitId: target.commit.id,
        parentId: target.parentId ?? "",
        path: pathOf(entry),
        full: !fullContext(),
      });
    },
    clearDetailCache() {
      detailCache.clear();
    },
    resetForEpoch() {
      detailCache.clear();
      diffCache.clear();
      loadedDetailEpoch = -1;
      loadedPatchEpoch = -1;
      hasDetail = false;
      const seq = ++resetSeq;
      queueMicrotask(() => {
        if (seq !== resetSeq) return;
        batch(() => {
          detail.set(undefined);
          detailRepo.set("");
          detailEpoch.set(-1);
          detailCommit.set("");
          detailParent.set("");
          patch.set(undefined);
          path.set("");
        });
      });
    },
  };
}
