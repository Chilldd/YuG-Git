use nsh_core::prelude::*;
use yug_git_core::{CreateStashRequest, CreateWorktreeRequest, HistoryRequest, HistoryScope};

use crate::model::stash::{StashActionOutcome, StashFileSourceDto};
use crate::model::worktree::CreateWorktreeOutcome;
use crate::model::{
    DiffResult, GitError, GitErrorKind, HistoryScopeDto, OperationResult, PageResult,
    PickFolderResult, folder_dialog, single_folder,
};

use super::{GitClient, run_read_op, run_tree_read, run_tree_write};

pub(super) async fn pick_folder(this: Instance<GitClient>) -> PickFolderResult {
    let _ = this;
    let result = match pick_paths(folder_dialog()).await {
        Ok(paths) => single_folder(paths),
        Err(reason) => Err(GitError::new(
            GitErrorKind::Unknown, "选择仓库目录", "系统目录选择框", reason,
            "确认当前桌面环境支持目录选择后重试",
        )),
    };
    PickFolderResult::from_result(result)
}

pub(super) async fn history(
    this: Instance<GitClient>, id: String, start_commit: Option<String>, offset: usize,
    limit: usize, scope: Option<HistoryScopeDto>, branch: Option<String>, query: Option<String>,
) -> PageResult {
    let target = id.clone();
    let core_scope = scope.map(|item| item.into_core(branch)).unwrap_or(HistoryScope::CurrentHead);
    run_tree_read(this, id, "读取历史", target, move |s, t| {
        s.history(t, HistoryRequest { start_commit, scope: core_scope, query, offset, limit })
    })
    .await
    .into()
}

pub(super) async fn save_draft(
    this: Instance<GitClient>, id: String, message: String, paths: Vec<String>,
) -> OperationResult {
    let target = id.clone();
    OperationResult::from_result(
        run_read_op(this, "保存提交草稿", target, move |shared| {
            shared.with_tree(&id, "保存提交草稿", move |s, t| {
                s.save_draft(t, yug_git_core::CommitDraft { message, selected_paths: paths })
            })
        })
        .await,
    )
}

pub(super) async fn stash_file_diff(
    this: Instance<GitClient>, id: String, commit_id: String, path: String,
    original_path: Option<String>, source: StashFileSourceDto, full_context: Option<bool>,
) -> DiffResult {
    let full_context = full_context.unwrap_or(false);
    let target = path.clone();
    DiffResult::from_result(
        run_tree_read(this, id, "读取暂存文件差异", target, move |s, t| {
            s.stash_file_diff(
                t, &commit_id, &path, original_path.as_deref(), source.into(), full_context,
            )
        })
        .await,
    )
}

pub(super) async fn create_worktree(
    this: Instance<GitClient>, id: String, branch_name: String, base_ref: String,
    target_path: String,
) -> CreateWorktreeOutcome {
    let target = target_path.clone();
    run_tree_write(this, id, "新建工作树", target, move |s, t| {
        s.create_worktree(t, CreateWorktreeRequest { branch_name, base_ref, target_path })
    })
    .await
    .into()
}

pub(super) async fn create_stash(
    this: Instance<GitClient>, id: String, message: Option<String>, include_untracked: bool,
) -> StashActionOutcome {
    let target = id.clone();
    run_tree_write(this, id, "创建暂存", target, move |s, t| {
        s.create_stash(t, CreateStashRequest { message, include_untracked })
    })
    .await
    .into()
}
