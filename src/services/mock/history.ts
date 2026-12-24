import type { GitService } from "../../contracts/git";
import { pathOf } from "../../contracts/diff";
import { succeeded } from "../../contracts/result";
import { missingRepository, mockError, notInitialized, repository, summary, workspace, type MockStore } from "./store";

type HistoryApi = Pick<GitService, "history" | "commitDetail" | "commitFileDiff">;

export function historyApi(store: MockStore): HistoryApi {
  return {
    async history(id, start, offset, limit, scope, branch, query) {
      if (!store.ready) return notInitialized("读取历史", id);
      if (!repository(store, id)) return missingRepository("读取历史", id);
      const allCommits = workspace(store, id).commits;
      let commits = allCommits;
      if (scope === "branch" && branch) {
        commits = commits.filter((c) => c.refs.includes(branch) || c.current);
      } else if (scope === "currentHead") {
        commits = commits.filter((c) => c.current);
      }
      if (query?.trim()) {
        const needle = query.trim().toLowerCase();
        commits = commits.filter((c) =>
          [c.subject, c.fullSha, c.author, ...c.refs].some((v) => v.toLowerCase().includes(needle)),
        );
      }
      const from = start ? commits.findIndex((c) => c.fullSha === start) : 0;
      if (from < 0) return mockError("invalidRequest", "读取历史", id, "起始提交不存在", "刷新历史");
      const page = commits.slice(from + offset, from + offset + limit);
      return succeeded({
        startCommit: commits[from]?.fullSha ?? null,
        commits: page.map((item, idx) => summary(item, allCommits, from + offset + idx)),
        nextOffset: from + offset + limit < commits.length ? offset + limit : null,
        scanTruncated: false,
      });
    },
    async commitDetail(id, commit, parent) {
      if (!store.ready) return notInitialized("读取提交详情", commit);
      if (!repository(store, id)) return missingRepository("读取提交详情", id);
      const allCommits = workspace(store, id).commits;
      const idx = allCommits.findIndex((c) => c.fullSha === commit);
      const item = idx >= 0 ? allCommits[idx] : undefined;
      if (!item) return mockError("invalidRequest", "读取详情", commit, "提交不存在", "刷新历史");
      const resolvedSummary = summary(item, allCommits, idx);
      return succeeded({
        commit: resolvedSummary,
        parentId: parent ?? resolvedSummary.parentIds[0] ?? null,
        files: item.files.map((f) => ({ path: pathOf(f), status: f.status })),
      });
    },
    async commitFileDiff(id, commit, _parent, path, fullContext = false) {
      if (!store.ready) return notInitialized("读取提交文件差异", path);
      if (!repository(store, id)) return missingRepository("读取提交文件差异", id);
      const file = workspace(store, id)
        .commits.find((c) => c.fullSha === commit)
        ?.files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新详情");
      return succeeded({
        kind: "text" as const,
        text: fullContext && file.expandedPatch ? file.expandedPatch : file.patch,
        truncated: false,
      });
    },
  };
}
