import type { Draft, Preview, Receipt } from "../../contracts/commit";
import type { GitService } from "../../contracts/git";
import { pathOf, type Change } from "../../contracts/diff";
import type { Commit } from "../../contracts/history";
import { succeeded, type ServiceResult } from "../../contracts/result";
import {
  missingRepository,
  mockError,
  notInitialized,
  repository,
  toOverview,
  workspace,
  type MockStore,
  type MockWorkspace,
} from "./store";

type CommitApi = Pick<
  GitService,
  "loadDraft" | "saveDraft" | "clearDraft" | "cancelPreview" | "previewCommit" | "commit"
>;

function cloneWorkspace(current: MockWorkspace): MockWorkspace {
  return {
    ...current,
    branches: [...current.branches],
    files: current.files.map((file) => ({ ...file })),
    commits: current.commits.map((commit) => ({
      ...commit,
      parents: [...commit.parents],
      refs: [...commit.refs],
      files: commit.files.map((file) => ({ ...file })),
    })),
  };
}

export function commitApi(store: MockStore): CommitApi {
  return {
    async loadDraft(id) {
      return succeeded(store.drafts.get(id) ?? null);
    },
    async saveDraft(id, draft) {
      store.drafts.set(id, draft);
      return succeeded(undefined);
    },
    async clearDraft(id) {
      store.drafts.delete(id);
      return succeeded(undefined);
    },
    cancelPreview() {
      store.previews.clear();
    },
    async previewCommit(id, draft, amend = false): Promise<ServiceResult<Preview>> {
      if (!store.ready) return notInitialized("生成提交预览", id);
      const entry = repository(store, id);
      if (!entry) return missingRepository("生成提交预览", id);
      const w = workspace(store, id);
      const head = w.commits[0];
      if (amend && !head) {
        return mockError("invalidRequest", "生成提交预览", id, "当前分支尚无提交，无法追加提交", "改为普通提交");
      }
      const message = draft.message.trim();
      if (!message && !amend) {
        return mockError("invalidRequest", "生成提交预览", id, "请填写提交说明", "填写提交说明后重试");
      }
      const selected = draft.selectedPaths.filter(
        (path, index, list) => list.indexOf(path) === index && w.files.some((file) => pathOf(file) === path),
      );
      if (!amend && selected.length === 0) {
        return mockError("invalidRequest", "生成提交预览", id, "请先勾选要提交的文件", "勾选要提交的文件后重试");
      }
      const token = "mock-" + ++store.sequence;
      const normalized: Draft = { message: draft.message, selectedPaths: selected };
      store.previews.set(id, { token, draft: normalized, amend });
      return succeeded({
        token,
        root: entry.path,
        branch: w.branch,
        head: head?.fullSha ?? null,
        amend,
        rewritePublishedWarning: amend && w.ahead === 0,
        message: draft.message,
        files: selected.map((path) => {
          const file = w.files.find((item) => pathOf(item) === path);
          return {
            path,
            originalPath: file?.originalPath ?? null,
            action: amend ? "修改" : file?.status === "A" ? "新增" : file?.status === "D" ? "删除" : "修改",
          };
        }),
      });
    },
    async commit(id, token): Promise<ServiceResult<Receipt>> {
      if (!store.ready) return notInitialized("提交", id);
      if (!repository(store, id)) return missingRepository("提交", id);
      const preview = store.previews.get(id);
      if (!preview || preview.token !== token) {
        return mockError("invalidRequest", "提交", id, "提交预览已失效", "重新生成提交预览后再确认");
      }
      store.previews.delete(id);
      const current = workspace(store, id);
      const w = cloneWorkspace(current);
      const message = preview.draft.message.trim();
      const selected = w.files.filter((file) => preview.draft.selectedPaths.includes(pathOf(file)));
      if (!preview.amend && selected.length === 0) {
        return mockError("invalidRequest", "提交", id, "请先勾选要提交的文件", "勾选要提交的文件后重试");
      }
      if (!message && !preview.amend) {
        return mockError("invalidRequest", "提交", id, "请填写提交说明", "填写提交说明后重试");
      }
      const previous = w.commits[0];
      if (preview.amend && !previous) {
        return mockError("invalidRequest", "提交", id, "当前分支尚无提交，无法追加提交", "改为普通提交");
      }
      const sha = (0xc120000 + ++store.sequence).toString(16);
      const fullSha = sha.repeat(6).slice(0, 40);
      const commit: Commit = {
        sha,
        fullSha,
        subject: preview.amend ? message || previous!.subject : message,
        author: "我",
        date: "刚刚",
        time: "刚刚",
        current: true,
        refs: [w.branch],
        lane: 0,
        parents: preview.amend ? [...previous!.parents] : previous ? [previous.sha] : [],
        files: preview.amend
          ? [
              ...previous!.files.filter((old) => !selected.some((file) => pathOf(file) === pathOf(old))),
              ...selected,
            ]
          : selected,
      };
      w.commits = [commit, ...w.commits.slice(preview.amend ? 1 : 0)];
      w.files = w.files.filter((file) => !selected.includes(file));
      w.ahead += preview.amend ? 0 : 1;
      store.workspaces.set(id, w);
      store.drafts.delete(id);
      return succeeded({
        commitId: fullSha,
        branch: w.branch,
        parentIds: [...commit.parents],
        verification: "matched",
        differences: [],
        verificationError: null,
        overview: toOverview(w),
        refreshError: null,
      });
    },
  };
}
