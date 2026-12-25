use std::path::Path;
use std::sync::Arc;

use crate::error::{CoreError, ErrorKind};
use crate::git::diff;
use crate::git::history::{self, ParsedCommit, ParsedRefs};
use crate::git::status::validate_oid;
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::super::cache::{CompactOidList, HistoryCache};
use super::super::model::{CommitBase, CommitSummary};
use super::OPERATION_HISTORY;

pub(super) fn resolve_worktree_context(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    operation: &'static str,
) -> Result<WorktreeContext, CoreError> {
    let cached = cache.get_worktree_context(root);
    let ctx = worktree::reuse_or_validate_paths(git, cached.as_ref(), root, operation)?;
    cache.put_worktree_context(&ctx);
    Ok(ctx)
}

pub(super) fn load_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<Arc<ParsedRefs>, CoreError> {
    let fingerprint = cache.capture_refs_fingerprint(&ctx.git_common_dir);
    if let Some(cached_refs) = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
    {
        return Ok(cached_refs);
    }
    let fresh = Arc::new(history::read_refs_in_context(git, ctx, operation)?);
    if let Some(fp) = fingerprint {
        cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&fresh));
    }
    Ok(fresh)
}

fn read_with_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    read_commits: impl FnOnce() -> Result<Vec<ParsedCommit>, CoreError>,
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    let fingerprint = cache.capture_refs_fingerprint(&ctx.git_common_dir);
    if let Some(cached_refs) = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
    {
        return Ok((read_commits()?, cached_refs));
    }
    if git.allows_direct_git_fast_path() {
        if let Some(fast_refs) =
            crate::git::refs_fast::read_refs(&ctx.git_dir, &ctx.git_common_dir)
        {
            let refs = Arc::new(fast_refs);
            if let Some(fp) = fingerprint {
                cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&refs));
            }
            return Ok((read_commits()?, refs));
        }
    }
    let (commits_res, refs_res) = std::thread::scope(|scope| {
        let refs_handle = scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_HISTORY));
        let commits_res = read_commits();
        let refs_res = match refs_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (commits_res, refs_res)
    });
    let parsed = commits_res?;
    let refs = Arc::new(refs_res?);
    if let Some(fp) = fingerprint {
        cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&refs));
    }
    Ok((parsed, refs))
}

pub(super) fn read_window_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    start_commit: &str,
    offset: usize,
    max_count: usize,
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    read_with_refs(git, cache, ctx, || {
        history::read_commits_window(
            git,
            &ctx.root,
            start_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        )
    })
}

pub(super) fn read_all_branches_window_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    head_commit: Option<&str>,
    offset: usize,
    max_count: usize,
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    read_with_refs(git, cache, ctx, || {
        history::read_all_branches_commits_window(
            git,
            &ctx.root,
            head_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        )
    })
}

pub(super) fn read_page_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    page_oids: &[String],
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    read_with_refs(git, cache, ctx, || {
        history::read_commits_by_oids(git, &ctx.root, page_oids, OPERATION_HISTORY)
    })
}

pub(super) fn slice_oids(
    oids: &CompactOidList,
    offset: usize,
    limit: usize,
    complete: bool,
) -> (Vec<String>, bool) {
    let total = oids.len();
    if offset >= total {
        return (Vec::new(), false);
    }
    let end = offset.saturating_add(limit).min(total);
    (oids.slice_to_strings(offset, end), end < total || !complete)
}

pub(super) fn map_summary(commit: ParsedCommit, refs: &ParsedRefs) -> CommitSummary {
    let branches = refs.branches.get(&commit.id).cloned().unwrap_or_default();
    let tags = refs.tags.get(&commit.id).cloned().unwrap_or_default();
    CommitSummary {
        id: commit.id,
        parent_ids: commit.parent_ids,
        branches,
        tags,
        author_name: commit.author_name,
        author_email: commit.author_email,
        author_time: commit.author_time,
        message: commit.message,
    }
}

pub(super) fn validated_commit_id(raw: &str, operation: &'static str) -> Result<String, CoreError> {
    if raw.is_empty() {
        return Err(invalid_request(
            operation,
            raw,
            "未指定提交 ID",
            "使用历史列表返回的完整提交 ID",
        ));
    }
    validate_oid(raw, "提交 ID").map_err(|_| {
        invalid_request(
            operation,
            raw,
            "提交 ID 必须是完整的 40 位或 64 位十六进制值",
            "使用历史列表返回的完整提交 ID，不接受分支名、标签名或缩写提交 ID",
        )
    })?;
    Ok(raw.to_ascii_lowercase())
}

pub(super) fn select_base(
    parent_id: Option<&str>,
    parent_ids: &[String],
    operation: &'static str,
) -> Result<CommitBase, CoreError> {
    match parent_id {
        Some(raw) => {
            let parent_id = validated_commit_id(raw, operation)?;
            if !parent_ids.contains(&parent_id) {
                return Err(invalid_request(
                    operation,
                    raw,
                    "指定的父提交不属于该提交",
                    "使用该提交返回的 parent_ids 重新选择比较父提交",
                ));
            }
            Ok(CommitBase::Parent {
                commit_id: parent_id,
            })
        }
        None => match parent_ids.first() {
            Some(first) => Ok(CommitBase::Parent {
                commit_id: first.clone(),
            }),
            None => Ok(CommitBase::EmptyTree),
        },
    }
}

pub(super) fn base_object_id(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    base: &CommitBase,
    operation: &'static str,
) -> Result<String, CoreError> {
    match base {
        CommitBase::EmptyTree => {
            if let Some(oid) = diff::empty_tree_oid_for_oid(commit_id) {
                Ok(oid.to_owned())
            } else {
                diff::empty_tree_oid(git, root, operation)
            }
        }
        CommitBase::Parent { commit_id } => Ok(commit_id.clone()),
    }
}

pub(super) fn invalid_request(
    operation: &'static str,
    target: impl Into<String>,
    reason: impl Into<String>,
    next_step: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        target,
        reason,
        next_step,
    )
}
