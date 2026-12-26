import { batch, cleanup, computed, effect, linkedSignal, signal, untracked, type Signal } from "nsh";
import { pathOf, type Change, type GitService, type ServiceResult } from "../contracts/git";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import type { Detail, Summary } from "../contracts/history";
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
  currentSummary?: () => Summary | undefined;
  activeParent: () => string | null;
  pending: () => boolean;
  path: Signal<string>;
}

function stringListEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function syncDetailSummary(base: Detail, latest: Summary | undefined): Detail {
  if (!latest || latest.id !== base.commit.id) return base;
  if (
    stringListEqual(base.commit.branches, latest.branches) &&
    stringListEqual(base.commit.tags, latest.tags)
  ) {
    return base;
  }
  return {
    ...base,
    commit: {
      ...base.commit,
      branches: latest.branches,
      tags: latest.tags,
    },
  };
}

interface FirstPreview {
  repoId: string;
  epoch: number;
  commit: string;
  detail: Promise<ServiceResult<Detail>>;
  detailResult?: ServiceResult<Detail>;
  diff?: {
    source: Detail;
    file: Change;
    request: Promise<ServiceResult<DiffContent>>;
    result?: ServiceResult<DiffContent>;
  };
}

export function createHistoryDetail(options: HistoryDetailOptions) {
  const {
    service,
    repo,
    headKey,
    visible,
    currentEpoch,
    selectedId,
    currentSummary,
    activeParent,
    pending,
    path,
  } = options;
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

  // 只保留本次切仓的首条提交与首个文件请求，正常读取接手后不再继续预读。
  let firstPreview: FirstPreview | undefined;

  async function prefetchPreview(repoId: string, epoch: number, commit: string) {
    const detailKey = `${repoId}\0${epoch}\0${commit}\0`;
    const cachedDetail = detailCache.get(detailKey);
    const detailPromise = cachedDetail
      ? Promise.resolve<ServiceResult<Detail>>({ ok: true, value: cachedDetail })
      : service.commitDetail(repoId, commit, null);
    const preview: FirstPreview = {
      repoId,
      epoch,
      commit,
      detail: detailPromise,
      detailResult: cachedDetail ? { ok: true, value: cachedDetail } : undefined,
    };
    firstPreview = preview;
    const result = await detailPromise;
    if (result.ok) detailCache.set(detailKey, result.value);
    if (firstPreview !== preview) return;
    preview.detailResult = result;
    if (!result.ok || !visible()) return;
    const first = result.value.files[0];
    if (!first) return;
    const parentId = result.value.parentId ?? null;
    const fileRow = historyFileRow(first);
    const diffKey = `${repoId}\0${epoch}\0${commit}\0${parentId ?? ""}\0${first.path}\x000`;
    const cachedDiff = diffCache.get(diffKey);
    const request = cachedDiff
      ? Promise.resolve<ServiceResult<DiffContent>>({ ok: true, value: cachedDiff })
      : service.commitFileDiff(repoId, commit, parentId, first.path, false);
    const diffEntry: NonNullable<FirstPreview["diff"]> = {
      source: result.value,
      file: fileRow,
      request,
      result: cachedDiff ? { ok: true, value: cachedDiff } : undefined,
    };
    preview.diff = diffEntry;
    const diffResult = await request;
    if (diffResult.ok) diffCache.set(diffKey, diffResult.value);
    if (firstPreview === preview && preview.diff === diffEntry) {
      diffEntry.result = diffResult;
    }
  }

  // 在同一次切仓 batch() 内同步落盘已就绪的首条提交详情与首份差异，消除空态闪烁与二次拆建。
  function commitPrefetchedDetail(repoId: string, epoch: number, commit: string) {
    resetSeq++;
    const preview = firstPreview;
    const matchesPreview = !!preview && preview.repoId === repoId && preview.epoch === epoch && preview.commit === commit;
    if (!commit) {
      if (preview?.repoId === repoId) firstPreview = undefined;
      hasDetail = false;
      loadedDetailEpoch = -1;
      loadedPatchEpoch = -1;
      path.set("");
      detail.set(undefined);
      detailRepo.set("");
      detailEpoch.set(-1);
      detailCommit.set("");
      detailParent.set("");
      patch.set(undefined);
      return;
    }

    const detailKey = `${repoId}\0${epoch}\0${commit}\0`;
    const cachedDetail = detailCache.get(detailKey);
    const readyDetail: ServiceResult<Detail> | undefined = matchesPreview && preview.detailResult
      ? preview.detailResult
      : cachedDetail
        ? { ok: true, value: cachedDetail }
        : undefined;

    if (!readyDetail) {
      hasDetail = false;
      loadedDetailEpoch = -1;
      loadedPatchEpoch = -1;
      path.set("");
      detail.set(undefined);
      detailRepo.set("");
      detailEpoch.set(-1);
      detailCommit.set("");
      detailParent.set("");
      patch.set(undefined);
      return;
    }

    if (readyDetail.ok) detailCache.set(detailKey, readyDetail.value);
    hasDetail = readyDetail.ok;
    loadedDetailEpoch = epoch;
    path.set("");
    detailRepo.set(repoId);
    detailEpoch.set(epoch);
    detailCommit.set(commit);
    detailParent.set("");
    detail.set(readyDetail);

    if (!readyDetail.ok || !readyDetail.value.files.length) {
      if (matchesPreview) firstPreview = undefined;
      loadedPatchEpoch = -1;
      patch.set(undefined);
      return;
    }

    const first = readyDetail.value.files[0]!;
    const parentId = readyDetail.value.parentId ?? null;
    const diffKey = `${repoId}\0${epoch}\0${commit}\0${parentId ?? ""}\0${first.path}\x000`;
    const previewDiff =
      matchesPreview && preview.diff?.source === readyDetail.value && preview.diff.result
        ? preview.diff
        : undefined;
    const cachedDiff = diffCache.get(diffKey);
    const readyDiff: ServiceResult<DiffContent> | undefined = previewDiff?.result
      ? previewDiff.result
      : cachedDiff
        ? { ok: true, value: cachedDiff }
        : undefined;

    if (readyDiff) {
      if (readyDiff.ok) diffCache.set(diffKey, readyDiff.value);
      if (matchesPreview) firstPreview = undefined;
      loadedPatchEpoch = epoch;
      patch.set({
        repoId,
        epoch,
        commitId: commit,
        parentId,
        file: previewDiff?.file ?? historyFileRow(first),
        fullContext: false,
        response: readyDiff,
      });
    } else {
      loadedPatchEpoch = -1;
      patch.set(undefined);
    }
  }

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
    const preview = firstPreview;
    const prefetched = preview?.repoId === id && preview.epoch === current &&
      preview.commit === commit && !parent && !isRetry;
    if (preview?.repoId === id && (!prefetched || !preview.diff)) firstPreview = undefined;
    const request = prefetched ? preview.detail : service.commitDetail(id, commit, parent);
    void request.then((result) => {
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
    if (detailRepo() !== id || detailEpoch() !== currentEpoch() || detailCommit() !== commit) {
      return undefined;
    }
    const response = detail();
    if (!response || !response.ok) return response;
    const synced = syncDetailSummary(response.value, currentSummary?.());
    return synced === response.value ? response : { ok: true as const, value: synced };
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
    repoId: string;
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
      sel.repoId === repo() &&
      sel.commitId === target.commit.id &&
      sel.parentId === (target.parentId ?? "") &&
      sel.path === pathOf(entry) &&
      sel.full
    );
  });

  const largeDiff = linkedSignal(() => {
    repo(); currentEpoch(); selectedId(); info()?.parentId; file() && pathOf(file()!);
    return false;
  });

  const patch = signal<{
    repoId: string;
    epoch: number;
    commitId: string;
    parentId: string | null;
    file: Change;
    fullContext: boolean;
    large?: boolean;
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
    const large = largeDiff();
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
      prev.fullContext === full && !!prev.large === large &&
      prev.response.ok &&
      loadedPatchEpoch === current
    ) {
      return;
    }
    const cacheKey = `${id}\0${current}\0${target.commit.id}\0${parentId ?? ""}\0${entryPath}\0${full ? "1" : "0"}`;
    if (!isRetry && !large) {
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
    // 用同一次详情结果匹配补丁，避免同名文件或合并提交的不同父版本串用。
    const diff = firstPreview?.diff;
    if (firstPreview?.repoId === id) firstPreview = undefined;
    const request = diff?.source === target && target.files[0]?.path === entryPath && !full && !large && !isRetry
      ? diff.request
      : large && service.commitFileDiffLarge
        ? service.commitFileDiffLarge(id, target.commit.id, parentId, entryPath, full)
        : service.commitFileDiff(id, target.commit.id, parentId, entryPath, full);
    void request.then((result) => {
      if (active && untracked(repo) === id && untracked(currentEpoch) === current) {
        if (result.ok && !large) diffCache.set(cacheKey, result.value);
        loadedPatchEpoch = current;
        patch.set({
          repoId: id,
          epoch: current,
          commitId: target.commit.id,
          parentId,
          file: entry,
          fullContext: full,
          large,
          response: result,
        });
      }
    });
  });

  return {
    prefetchPreview,
    commitPrefetchedDetail,
    clearPreview() {
      firstPreview = undefined;
    },
    detail: activeDetail,
    detailError,
    detailLoading,
    info,
    files,
    file,
    patch: activePatch,
    fullContext,
    largeDiff,
    canLoadLarge: !!service.commitFileDiffLarge,
    toggleLargeDiff: () => largeDiff.set(!largeDiff()),
    retryDetail: () => retryDetail.update((n) => n + 1),
    retryPatch: () => retryPatch.update((n) => n + 1),
    setFullContext(full: boolean) {
      const target = info();
      const entry = file();
      if (!target || !entry) return;
      fullContextSelection.set({
        repoId: repo(),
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
        repoId: repo(),
        commitId: target.commit.id,
        parentId: target.parentId ?? "",
        path: pathOf(entry),
        full: !fullContext(),
      });
    },
    clearDetailCache() {
      detailCache.clear();
    },
    resetForEpoch(clearCache = true) {
      if (clearCache) {
        detailCache.clear();
        diffCache.clear();
      }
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
