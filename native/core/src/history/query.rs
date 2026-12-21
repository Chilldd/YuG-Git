use std::path::Path;

use crate::changes;
use crate::error::{CoreError, ErrorKind};
use crate::git::diff::{self, DiffMode};
use crate::git::history::{self, ParsedCommit, ParsedCommitStatus, ParsedRefs};
use crate::git::status::validate_oid;
use crate::git::worktree;
use crate::git::GitCli;

use super::model::{
    CommitBase, CommitDetail, CommitFileChange, CommitFileDiff, CommitFileStatus, CommitSummary,
    HistoryPage, HistoryRequest,
};

const OPERATION_HISTORY: &str = "读取本地历史";
const OPERATION_DETAIL: &str = "读取提交详情";
const OPERATION_DIFF: &str = "读取文件历史差异";

pub(crate) fn read_history(
    git: &GitCli,
    root: &Path,
    request: HistoryRequest,
) -> Result<HistoryPage, CoreError> {
    worktree::validate_worktree_root(git, root, OPERATION_HISTORY)?;
    let HistoryRequest {
        start_commit,
        offset,
        limit,
    } = request;
    if limit == 0 {
        return Err(invalid_request(
            OPERATION_HISTORY,
            root.display().to_string(),
            "每页提交数量必须大于 0",
            "将每页数量设置为大于 0 的整数",
        ));
    }
    let next_offset = offset.checked_add(limit).ok_or_else(|| {
        invalid_request(
            OPERATION_HISTORY,
            root.display().to_string(),
            "分页参数超出范围",
            "减小偏移量或每页数量后重试",
        )
    })?;
    let fetch_count = limit.checked_add(1).ok_or_else(|| {
        invalid_request(
            OPERATION_HISTORY,
            root.display().to_string(),
            "每页提交数量过大",
            "减小每页数量后重试",
        )
    })?;

    let start_commit = match start_commit.as_deref() {
        Some(raw) => {
            let commit_id = validated_commit_id(raw, OPERATION_HISTORY)?;
            history::ensure_commit(git, root, &commit_id, OPERATION_HISTORY)?;
            Some(commit_id)
        }
        None => history::resolve_head_commit(git, root, OPERATION_HISTORY)?,
    };
    let Some(start_commit) = start_commit else {
        return Ok(HistoryPage {
            start_commit: None,
            commits: Vec::new(),
            next_offset: None,
        });
    };

    let mut parsed = history::read_commits(
        git,
        root,
        &start_commit,
        offset,
        fetch_count,
        OPERATION_HISTORY,
    )?;
    let has_more = parsed.len() > limit;
    if has_more {
        parsed.truncate(limit);
    }
    let refs = if parsed.is_empty() {
        ParsedRefs::default()
    } else {
        history::read_refs(git, root, OPERATION_HISTORY)?
    };
    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, &refs))
        .collect();
    Ok(HistoryPage {
        start_commit: Some(start_commit),
        commits,
        next_offset: has_more.then_some(next_offset),
    })
}

pub(crate) fn read_commit_detail(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
) -> Result<CommitDetail, CoreError> {
    worktree::validate_worktree_root(git, root, OPERATION_DETAIL)?;
    let commit_id = validated_existing_commit(git, root, commit_id, OPERATION_DETAIL)?;
    let parsed = history::read_single_commit(git, root, &commit_id, OPERATION_DETAIL)?;
    let refs = history::read_refs(git, root, OPERATION_DETAIL)?;
    let base = select_base(None, &parsed.parent_ids, OPERATION_DETAIL)?;
    let base_oid = base_object_id(git, root, &base, OPERATION_DETAIL)?;
    let files = history::read_changed_files(git, root, &base_oid, &commit_id, OPERATION_DETAIL)?
        .into_iter()
        .map(map_file_change)
        .collect();
    Ok(CommitDetail {
        commit: map_summary(parsed, &refs),
        base,
        files,
    })
}

pub(crate) fn read_commit_file_diff(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
    path: &str,
) -> Result<CommitFileDiff, CoreError> {
    worktree::validate_worktree_root(git, root, OPERATION_DIFF)?;
    if path.is_empty() {
        return Err(invalid_request(
            OPERATION_DIFF,
            path,
            "未指定文件路径",
            "从提交改动列表中选择文件后重试",
        ));
    }
    let commit_id = validated_existing_commit(git, root, commit_id, OPERATION_DIFF)?;
    let parsed = history::read_single_commit(git, root, &commit_id, OPERATION_DIFF)?;
    let base = select_base(parent_id, &parsed.parent_ids, OPERATION_DIFF)?;
    let base_oid = base_object_id(git, root, &base, OPERATION_DIFF)?;
    let files = history::read_changed_files(git, root, &base_oid, &commit_id, OPERATION_DIFF)?;
    let file = files
        .into_iter()
        .find(|file| file.path == path)
        .ok_or_else(|| {
            invalid_request(
                OPERATION_DIFF,
                path,
                "该提交在所选比较基准下没有此文件改动",
                "从提交改动列表中选择文件后重试",
            )
        })?;
    let mut paths = vec![file.path.clone()];
    if let Some(original_path) = &file.original_path {
        if original_path != &file.path {
            paths.push(original_path.clone());
        }
    }
    let mode = DiffMode::CommitToCommit {
        base: base_oid,
        commit: commit_id.clone(),
    };
    let raw = diff::diff_tracked(
        git,
        root,
        &mode,
        &paths,
        changes::DIFF_PREVIEW_LIMIT_BYTES,
        OPERATION_DIFF,
    )?;
    let content = changes::raw_to_content(raw, file.original_path.is_some());
    Ok(CommitFileDiff {
        commit_id,
        base,
        path: file.path,
        original_path: file.original_path,
        content,
    })
}

fn validated_existing_commit(
    git: &GitCli,
    root: &Path,
    raw: &str,
    operation: &'static str,
) -> Result<String, CoreError> {
    let commit_id = validated_commit_id(raw, operation)?;
    history::ensure_commit(git, root, &commit_id, operation)?;
    Ok(commit_id)
}

fn validated_commit_id(raw: &str, operation: &'static str) -> Result<String, CoreError> {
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

fn select_base(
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

fn base_object_id(
    git: &GitCli,
    root: &Path,
    base: &CommitBase,
    operation: &'static str,
) -> Result<String, CoreError> {
    match base {
        CommitBase::EmptyTree => diff::empty_tree_oid(git, root, operation),
        CommitBase::Parent { commit_id } => Ok(commit_id.clone()),
    }
}

fn map_summary(commit: ParsedCommit, refs: &ParsedRefs) -> CommitSummary {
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

fn map_file_change(file: history::ParsedCommitFile) -> CommitFileChange {
    CommitFileChange {
        path: file.path,
        original_path: file.original_path,
        status: match file.status {
            ParsedCommitStatus::Added => CommitFileStatus::Added,
            ParsedCommitStatus::Modified => CommitFileStatus::Modified,
            ParsedCommitStatus::Deleted => CommitFileStatus::Deleted,
            ParsedCommitStatus::Renamed => CommitFileStatus::Renamed,
            ParsedCommitStatus::Copied => CommitFileStatus::Copied,
            ParsedCommitStatus::TypeChanged => CommitFileStatus::TypeChanged,
        },
    }
}

fn invalid_request(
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
