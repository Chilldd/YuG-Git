import type { GitService } from "../../contracts/git";
import { pathOf } from "../../contracts/diff";
import { succeeded } from "../../contracts/result";
import { mockError, summary, workspace, type MockStore } from "./store";

type HistoryApi = Pick<GitService, "history" | "commitDetail" | "commitFileDiff">;

export function historyApi(store: MockStore): HistoryApi {
  return {
    async history(id, start, offset, limit, scope, branch, query) {
      let commits = workspace(store, id).commits;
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
        commits: page.map(summary),
        nextOffset: from + offset + limit < commits.length ? offset + limit : null,
        scanTruncated: false,
      });
    },
    async commitDetail(id, commit, parent) {
      const item = workspace(store, id).commits.find((c) => c.fullSha === commit);
      if (!item) return mockError("invalidRequest", "读取详情", commit, "提交不存在", "刷新历史");
      return succeeded({
        commit: summary(item),
        parentId: parent ?? item.parents[0] ?? null,
        files: item.files.map((f) => ({ path: pathOf(f), status: f.status })),
      });
    },
    async commitFileDiff(id, commit, _parent, path, fullContext = false) {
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
