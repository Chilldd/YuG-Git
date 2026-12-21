//! 桥接层测试专用的便捷委托：仅测试编译，生产桥接只保留 with_tree 入口。

use yug_git_core::{
    AbortMergeResult, CommitDraft, CreateStashRequest, CreateWorktreeRequest, DeleteBranchResult,
    DiffContent, DiscardResult, FetchResult, LinkedWorktree, MergeBranchResult, PullResult,
    PushResult, RemoveWorktreeRequest, RemoveWorktreeResult, StashActionResult, StashDetail,
    StashEntry, StashFileSource, SwitchBranchResult, WatchEvent, WatchMode, WorktreeWatcher,
};

use crate::bridge::BridgeState;
use crate::model::{BridgeResult, WorkspaceOverviewDto};

#[allow(dead_code)]
impl BridgeState {
    pub(crate) fn overview(&self, id: &str) -> BridgeResult<WorkspaceOverviewDto> {
        self.with_tree(id, "刷新工作树概览", |service, tree| {
            service
                .overview(tree)
                .map(|o| WorkspaceOverviewDto::from_overview(&o))
        })
    }

    pub(crate) fn discard_file(&self, id: &str, path: &str) -> BridgeResult<DiscardResult> {
        self.with_tree(id, "撤销文件改动", |service, tree| service.discard_file(tree, path))
    }

    pub(crate) fn pull(&self, id: &str) -> BridgeResult<PullResult> {
        self.with_tree(id, "拉取更新", |service, tree| service.pull(tree))
    }

    pub(crate) fn push(&self, id: &str) -> BridgeResult<PushResult> {
        self.with_tree(id, "推送提交", |service, tree| service.push(tree))
    }

    pub(crate) fn fetch(&self, id: &str) -> BridgeResult<FetchResult> {
        self.with_tree(id, "获取远端状态", |service, tree| service.fetch(tree))
    }

    pub(crate) fn switch_branch(&self, id: &str, branch: &str) -> BridgeResult<SwitchBranchResult> {
        self.with_tree(id, "切换分支", |service, tree| service.switch_branch(tree, branch))
    }

    pub(crate) fn create_branch(&self, id: &str, name: &str) -> BridgeResult<SwitchBranchResult> {
        self.with_tree(id, "新建分支", |service, tree| service.create_branch(tree, name))
    }

    pub(crate) fn merge_branch(&self, id: &str, branch: &str) -> BridgeResult<MergeBranchResult> {
        self.with_tree(id, "合并分支", |service, tree| service.merge_branch(tree, branch))
    }

    pub(crate) fn update_and_merge_branch(
        &self,
        id: &str,
        branch: &str,
    ) -> BridgeResult<MergeBranchResult> {
        self.with_tree(id, "更新并合入分支", |service, tree| {
            service.update_and_merge_branch(tree, branch)
        })
    }

    pub(crate) fn abort_merge(&self, id: &str) -> BridgeResult<AbortMergeResult> {
        self.with_tree(id, "中止合并", |service, tree| service.abort_merge(tree))
    }

    pub(crate) fn delete_branch(
        &self,
        id: &str,
        branch: &str,
        force: bool,
    ) -> BridgeResult<DeleteBranchResult> {
        self.with_tree(id, "删除分支", |service, tree| {
            service.delete_branch(tree, branch, force)
        })
    }

    pub(crate) fn list_worktrees(&self, id: &str) -> BridgeResult<Vec<LinkedWorktree>> {
        self.with_tree(id, "读取工作树列表", |service, tree| {
            service.list_worktrees(tree)
        })
    }

    pub(crate) fn create_worktree(
        &self,
        id: &str,
        request: CreateWorktreeRequest,
    ) -> BridgeResult<LinkedWorktree> {
        self.with_tree(id, "新建工作树", |service, tree| {
            service.create_worktree(tree, request)
        })
    }

    pub(crate) fn remove_worktree(
        &self,
        id: &str,
        request: RemoveWorktreeRequest,
    ) -> BridgeResult<RemoveWorktreeResult> {
        let removed = self.with_tree(id, "移除工作树", |service, tree| {
            service.remove_worktree(tree, request)
        })?;
        self.forget_repositories(&removed.removed_repository_ids);
        Ok(removed)
    }

    pub(crate) fn list_stashes(&self, id: &str) -> BridgeResult<Vec<StashEntry>> {
        self.with_tree(id, "读取暂存列表", |service, tree| {
            service.list_stashes(tree)
        })
    }

    pub(crate) fn stash_detail(&self, id: &str, commit_id: &str) -> BridgeResult<StashDetail> {
        self.with_tree(id, "读取暂存详情", |service, tree| {
            service.stash_detail(tree, commit_id)
        })
    }

    pub(crate) fn stash_file_diff(
        &self,
        id: &str,
        commit_id: &str,
        path: &str,
        original_path: Option<&str>,
        source: StashFileSource,
        full_context: bool,
    ) -> BridgeResult<DiffContent> {
        self.with_tree(id, "读取暂存文件差异", |service, tree| {
            service.stash_file_diff(tree, commit_id, path, original_path, source, full_context)
        })
    }

    pub(crate) fn create_stash(
        &self,
        id: &str,
        request: CreateStashRequest,
    ) -> BridgeResult<StashActionResult> {
        self.with_tree(id, "创建暂存", |service, tree| {
            service.create_stash(tree, request)
        })
    }

    pub(crate) fn apply_stash(
        &self,
        id: &str,
        reference: &str,
        commit_id: &str,
    ) -> BridgeResult<StashActionResult> {
        self.with_tree(id, "应用暂存", |service, tree| {
            service.apply_stash(tree, reference, commit_id)
        })
    }

    pub(crate) fn pop_stash(
        &self,
        id: &str,
        reference: &str,
        commit_id: &str,
    ) -> BridgeResult<StashActionResult> {
        self.with_tree(id, "弹出暂存", |service, tree| {
            service.pop_stash(tree, reference, commit_id)
        })
    }

    pub(crate) fn drop_stash(
        &self,
        id: &str,
        reference: &str,
        commit_id: &str,
    ) -> BridgeResult<StashActionResult> {
        self.with_tree(id, "删除暂存", |service, tree| {
            service.drop_stash(tree, reference, commit_id)
        })
    }

    pub(crate) fn watch_worktree(
        &self,
        id: &str,
        mode: WatchMode,
        on_event: impl Fn(WatchEvent) + Send + 'static,
    ) -> BridgeResult<WorktreeWatcher> {
        self.with_tree(id, "启动文件系统监听", |service, tree| {
            service.watch_worktree(tree, mode, on_event)
        })
    }

    pub(crate) fn update_draft(
        &self,
        id: &str,
        draft: Option<CommitDraft>,
    ) -> BridgeResult<()> {
        let operation = if draft.is_some() { "保存提交草稿" } else { "清除提交草稿" };
        self.with_tree(id, operation, move |service, tree| match draft {
            Some(value) => service.save_draft(tree, value),
            None => service.clear_draft(tree),
        })
    }
}
