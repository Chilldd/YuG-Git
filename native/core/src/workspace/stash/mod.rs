use std::collections::HashSet;
use std::path::Path;

use crate::changes::{self, DiffContent, DIFF_PREVIEW_LIMIT_BYTES};
use crate::error::{CoreError, ErrorKind};
use crate::git::diff::{self, DiffMode};
use crate::git::history;
use crate::git::refs_fast;
use crate::git::stash as git_stash;
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;
use crate::history::CommitFileStatus;

use super::model::WorkspaceOverview;

mod support;
mod validation;
mod write;

use support::{invalid_request, map_entry, map_stash_file, validated_commit_id};
pub(crate) use write::{apply_stash, create_stash, drop_stash, pop_stash};

const OP_LIST: &str = "读取暂存列表";
const OP_DETAIL: &str = "读取暂存详情";
const OP_DIFF: &str = "读取暂存文件差异";
const OP_CREATE: &str = "创建暂存";
const OP_APPLY: &str = "应用暂存";
const OP_POP: &str = "弹出暂存";
const OP_DROP: &str = "删除暂存";

/// 暂存箱中的单条 Stash 记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashEntry {
    pub index: usize,
    pub reference: String,
    pub commit_id: String,
    pub branch: Option<String>,
    pub message: String,
    pub created_at: i64,
}

/// Stash 中改动文件的来源：工作区跟踪改动（`^1..S`）、仅暂存区改动（`^1..^2`）或未跟踪文件（`empty_tree..^3`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StashFileSource {
    Tracked,
    Index,
    Untracked,
}

/// 单条 Stash 中的单个改动文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashFileChange {
    pub path: String,
    pub original_path: Option<String>,
    pub status: CommitFileStatus,
    pub source: StashFileSource,
}

/// 单条 Stash 的完整详情：元信息与拆分后的改动文件列表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashDetail {
    pub entry: StashEntry,
    pub files: Vec<StashFileChange>,
}

/// 创建 Stash 的请求参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateStashRequest {
    pub message: Option<String>,
    pub include_untracked: bool,
}

/// Stash 写操作（Create / Apply / Pop / Drop）的结构化返回结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashActionResult {
    pub reference: String,
    pub conflicted: bool,
    pub conflicted_paths: Vec<String>,
    pub partial_warning: Option<String>,
    pub overview: Option<WorkspaceOverview>,
    pub refresh_error: Option<CoreError>,
}

pub(crate) fn list_stashes(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Result<Vec<StashEntry>, CoreError> {
    if git.allows_direct_git_fast_path()
        && refs_fast::definitely_has_no_stash(&ctx.git_dir, &ctx.git_common_dir)
    {
        return Ok(Vec::new());
    }
    let parsed = git_stash::list_stashes(git, &ctx.root, OP_LIST)?;
    Ok(parsed.into_iter().map(map_entry).collect())
}

pub(crate) fn list_stashes_for_root(
    git: &GitCli,
    root: &Path,
) -> Result<Vec<StashEntry>, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OP_LIST)?;
    list_stashes(git, &ctx)
}

pub(crate) fn stash_detail(
    git: &GitCli,
    ctx: &WorktreeContext,
    commit_id: &str,
) -> Result<StashDetail, CoreError> {
    let commit_id = validated_commit_id(commit_id, OP_DETAIL)?;
    let (inspect_res, list_res) = std::thread::scope(|scope| {
        let list_handle = scope.spawn(|| git_stash::list_stashes(git, &ctx.root, OP_DETAIL));
        let inspect_res = git_stash::inspect_stash_commit(git, &ctx.root, &commit_id, OP_DETAIL);
        let list_res = match list_handle.join() {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (inspect_res, list_res)
    });
    let parents = inspect_res?;
    let entries = list_res?;
    let entry = entries
        .into_iter()
        .find(|item| item.commit_id == commit_id)
        .map(map_entry)
        .ok_or_else(|| {
            CoreError::new(
                ErrorKind::VersionChanged,
                OP_DETAIL,
                commit_id.clone(),
                "暂存列表中已找不到该暂存记录，可能已被其他操作移除或变更",
                "请刷新暂存箱列表后重新选择",
            )
        })?;

    let parent1 = format!("{commit_id}^1");
    let parent2 = parents.has_index_parent.then(|| format!("{commit_id}^2"));
    let parent3 = parents
        .has_untracked_parent
        .then(|| format!("{commit_id}^3"));
    let empty_tree = if parents.has_untracked_parent {
        Some(match diff::empty_tree_oid_for_oid(&commit_id) {
            Some(oid) => oid.to_owned(),
            None => diff::empty_tree_oid(git, &ctx.root, OP_DETAIL)?,
        })
    } else {
        None
    };

    let (tracked_res, index_res, untracked_res) = std::thread::scope(|scope| {
        let tracked_handle = scope
            .spawn(|| history::read_changed_files(git, &ctx.root, &parent1, &commit_id, OP_DETAIL));
        let index_handle = parent2.as_deref().map(|parent2| {
            scope
                .spawn(|| history::read_changed_files(git, &ctx.root, &parent1, parent2, OP_DETAIL))
        });
        let untracked_handle = match (parent3.as_deref(), empty_tree.as_deref()) {
            (Some(parent3), Some(empty_tree)) => Some(scope.spawn(|| {
                history::read_changed_files(git, &ctx.root, empty_tree, parent3, OP_DETAIL)
            })),
            _ => None,
        };
        let tracked_res = match tracked_handle.join() {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        let index_res = index_handle.map(|handle| match handle.join() {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        });
        let untracked_res = untracked_handle.map(|handle| match handle.join() {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        });
        (tracked_res, index_res, untracked_res)
    });

    let tracked = tracked_res?;
    let tracked_paths: HashSet<String> = tracked.iter().map(|file| file.path.clone()).collect();
    let mut files: Vec<StashFileChange> = tracked
        .into_iter()
        .map(|file| map_stash_file(file, StashFileSource::Tracked))
        .collect();

    if let Some(index_res) = index_res {
        let index_only = index_res?;
        files.extend(
            index_only
                .into_iter()
                .filter(|file| !tracked_paths.contains(&file.path))
                .map(|file| map_stash_file(file, StashFileSource::Index)),
        );
    }

    if let Some(untracked_res) = untracked_res {
        let untracked = untracked_res?;
        files.extend(
            untracked
                .into_iter()
                .map(|file| map_stash_file(file, StashFileSource::Untracked)),
        );
    }

    Ok(StashDetail { entry, files })
}

pub(crate) fn stash_detail_for_root(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
) -> Result<StashDetail, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OP_DETAIL)?;
    stash_detail(git, &ctx, commit_id)
}

pub(crate) fn stash_file_diff(
    git: &GitCli,
    ctx: &WorktreeContext,
    commit_id: &str,
    path: &str,
    original_path: Option<&str>,
    source: StashFileSource,
    full_context: bool,
) -> Result<DiffContent, CoreError> {
    if path.is_empty() {
        return Err(invalid_request(
            OP_DIFF,
            path,
            "未指定文件路径",
            "请从暂存文件列表中选择文件后重试",
        ));
    }
    let commit_id = validated_commit_id(commit_id, OP_DIFF)?;

    let (mode, paths, renamed) = match source {
        StashFileSource::Tracked => {
            let mut paths = vec![path.to_owned()];
            let mut renamed = false;
            if let Some(orig) = original_path {
                if !orig.is_empty() && orig != path {
                    paths.insert(0, orig.to_owned());
                    renamed = true;
                }
            }
            (
                DiffMode::CommitToCommit {
                    base: format!("{commit_id}^1"),
                    commit: commit_id.clone(),
                },
                paths,
                renamed,
            )
        }
        StashFileSource::Index => {
            let mut paths = vec![path.to_owned()];
            let mut renamed = false;
            if let Some(orig) = original_path {
                if !orig.is_empty() && orig != path {
                    paths.insert(0, orig.to_owned());
                    renamed = true;
                }
            }
            (
                DiffMode::CommitToCommit {
                    base: format!("{commit_id}^1"),
                    commit: format!("{commit_id}^2"),
                },
                paths,
                renamed,
            )
        }
        StashFileSource::Untracked => {
            let empty_tree = match diff::empty_tree_oid_for_oid(&commit_id) {
                Some(oid) => oid.to_owned(),
                None => diff::empty_tree_oid(git, &ctx.root, OP_DIFF)?,
            };
            (
                DiffMode::CommitToCommit {
                    base: empty_tree,
                    commit: format!("{commit_id}^3"),
                },
                vec![path.to_owned()],
                false,
            )
        }
    };

    let excluded_paths = if diff::needs_nested_exclusions(&paths) {
        match &mode {
            DiffMode::CommitToCommit { base, commit } => {
                crate::git::history::read_changed_files(git, &ctx.root, base, commit, OP_DIFF)?
                    .into_iter()
                    .map(|item| item.path)
                    .collect()
            }
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };

    let (inspect_res, diff_res) = std::thread::scope(|scope| {
        let diff_handle = scope.spawn(|| {
            diff::diff_tracked_exact(
                git,
                &ctx.root,
                &mode,
                &paths,
                &excluded_paths,
                full_context,
                DIFF_PREVIEW_LIMIT_BYTES,
                OP_DIFF,
            )
        });
        let inspect_res = git_stash::inspect_stash_commit(git, &ctx.root, &commit_id, OP_DIFF);
        let diff_res = match diff_handle.join() {
            Ok(result) => result,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (inspect_res, diff_res)
    });
    let parents = inspect_res?;
    match source {
        StashFileSource::Index if !parents.has_index_parent => {
            return Err(invalid_request(
                OP_DIFF,
                path,
                "该暂存记录不包含暂存区父提交",
                "请刷新暂存详情后重新选择文件",
            ));
        }
        StashFileSource::Untracked if !parents.has_untracked_parent => {
            return Err(invalid_request(
                OP_DIFF,
                path,
                "该暂存记录不包含未跟踪文件",
                "请刷新暂存详情后重新选择文件",
            ));
        }
        _ => {}
    }
    let raw = diff_res?;
    Ok(changes::raw_to_content(raw, renamed))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn stash_file_diff_for_root(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    path: &str,
    original_path: Option<&str>,
    source: StashFileSource,
    full_context: bool,
) -> Result<DiffContent, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OP_DIFF)?;
    stash_file_diff(
        git,
        &ctx,
        commit_id,
        path,
        original_path,
        source,
        full_context,
    )
}
