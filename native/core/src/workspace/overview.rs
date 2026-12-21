use std::path::Path;

use crate::commit;
use crate::error::CoreError;
use crate::git::branches::{self, ParsedBranch};
use crate::git::operations::{self, ParsedOperation};
use crate::git::status::{
    self, ParsedCode, ParsedFile, ParsedFileState, ParsedHead, ParsedStatus, ParsedUpstream,
};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::model::{
    AheadBehind, FileKind, FileState, FileStatus, Head, LocalBranch, OngoingOperation, StatusCode,
    UpstreamTracking, WorkspaceOverview,
};

pub(crate) fn read_overview(git: &GitCli, root: &Path) -> Result<WorkspaceOverview, CoreError> {
    const OPERATION: &str = "刷新工作树概览";
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION)?;
    read_overview_with_context(git, &ctx)
}

/// 复用已解析的 `WorktreeContext` 读取工作树概览，避免在单次写入流末尾重复执行 `rev-parse`。
pub(crate) fn read_overview_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Result<WorkspaceOverview, CoreError> {
    let write_state = super::write_state::write_state_for(&ctx.root);
    let write_snapshot = write_state
        .is_write_active()
        .then(|| write_state.current_seq());
    let (status_res, branches_res) = std::thread::scope(|scope| {
        let branches_handle = scope.spawn(|| branches::read_local_branches(git, &ctx.root));
        let status_res = status::read_status(git, &ctx.root);
        let branches_res = match branches_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (status_res, branches_res)
    });
    let status = status_res?;
    let branch_list = branches_res?;
    let operation = operations::detect_operation(&ctx.git_dir);
    let assembled = assemble_overview(status, branch_list, operation);
    if let Some(seq) = write_snapshot {
        write_state.mark_consumed(seq);
    }
    Ok(assembled)
}

fn assemble_overview(
    status: ParsedStatus,
    branch_list: Vec<ParsedBranch>,
    parsed_operation: Option<ParsedOperation>,
) -> WorkspaceOverview {
    let eligibilities = commit::evaluate_status_files(&status, parsed_operation);
    let current_branch = status.current_branch_name().map(str::to_owned);
    let head_upstream = match &status.head {
        ParsedHead::Branch { upstream, .. } => upstream.clone(),
        ParsedHead::Unborn { .. } | ParsedHead::Detached { .. } => None,
    };
    let head = map_head(status.head);
    let branches = branch_list
        .into_iter()
        .map(|branch| {
            let is_current = current_branch.as_deref() == Some(branch.name.as_str());
            let upstream = if is_current {
                head_upstream.clone().or(branch.upstream)
            } else {
                branch.upstream
            };
            LocalBranch {
                is_current,
                name: branch.name,
                commit: branch.commit,
                upstream: upstream.and_then(map_upstream),
            }
        })
        .collect();
    let files = status
        .files
        .into_iter()
        .zip(eligibilities)
        .map(|(file, eligibility)| map_file(file, eligibility))
        .collect();
    WorkspaceOverview {
        head,
        branches,
        operation: parsed_operation.map(map_operation),
        files,
    }
}

fn map_head(head: ParsedHead) -> Head {
    match head {
        ParsedHead::Unborn { branch } => Head::Unborn { branch },
        ParsedHead::Branch {
            name,
            commit,
            upstream,
        } => Head::Branch {
            name,
            commit,
            upstream: upstream.and_then(map_upstream),
        },
        ParsedHead::Detached { commit } => Head::Detached { commit },
    }
}

fn map_upstream(upstream: ParsedUpstream) -> Option<UpstreamTracking> {
    let name = upstream.name;
    if name.is_empty() {
        return None;
    }
    Some(UpstreamTracking {
        name,
        ahead_behind: upstream
            .ahead_behind
            .map(|(ahead, behind)| AheadBehind { ahead, behind }),
    })
}

fn map_operation(operation: ParsedOperation) -> OngoingOperation {
    match operation {
        ParsedOperation::Merge => OngoingOperation::Merge,
        ParsedOperation::Rebase => OngoingOperation::Rebase,
        ParsedOperation::CherryPick => OngoingOperation::CherryPick,
        ParsedOperation::Revert => OngoingOperation::Revert,
    }
}

fn map_file(file: ParsedFile, eligibility: commit::FileCommitEligibility) -> FileStatus {
    let kind = if file.submodule {
        FileKind::Submodule
    } else if file.path.ends_with('/') {
        FileKind::Directory
    } else {
        FileKind::Regular
    };
    FileStatus {
        path: file.path,
        original_path: file.original_path,
        kind,
        eligibility,
        state: match file.state {
            ParsedFileState::Changed { index, worktree } => FileState::Changed {
                index: map_code(index),
                worktree: map_code(worktree),
            },
            ParsedFileState::Untracked => FileState::Untracked,
            ParsedFileState::Unmerged { index, worktree } => FileState::Unmerged {
                index: map_code(index),
                worktree: map_code(worktree),
            },
        },
    }
}

fn map_code(code: ParsedCode) -> StatusCode {
    match code {
        ParsedCode::Unchanged => StatusCode::Unchanged,
        ParsedCode::Modified => StatusCode::Modified,
        ParsedCode::Added => StatusCode::Added,
        ParsedCode::Deleted => StatusCode::Deleted,
        ParsedCode::Renamed => StatusCode::Renamed,
        ParsedCode::Copied => StatusCode::Copied,
        ParsedCode::TypeChanged => StatusCode::TypeChanged,
        ParsedCode::Unmerged => StatusCode::Unmerged,
        ParsedCode::Untracked => StatusCode::Untracked,
    }
}
