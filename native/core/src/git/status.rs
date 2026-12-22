use std::path::Path;

use crate::error::CoreError;

use super::executor::GitCli;
use super::{invalid_output, run_in_worktree};

pub(crate) use super::status_parse::{validate_oid, ParseError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ParsedHead {
    Unborn {
        branch: String,
    },
    Branch {
        name: String,
        commit: String,
        upstream: Option<ParsedUpstream>,
    },
    Detached {
        commit: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedUpstream {
    pub name: String,
    pub ahead_behind: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParsedCode {
    Unchanged,
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
    Unmerged,
    Untracked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ParsedFileState {
    Changed {
        index: ParsedCode,
        worktree: ParsedCode,
    },
    Untracked,
    Unmerged {
        index: ParsedCode,
        worktree: ParsedCode,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedFile {
    pub path: String,
    pub original_path: Option<String>,
    pub submodule: bool,
    pub state: ParsedFileState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedStatus {
    pub head: ParsedHead,
    pub files: Vec<ParsedFile>,
}

impl ParsedStatus {
    pub fn current_branch_name(&self) -> Option<&str> {
        match &self.head {
            ParsedHead::Unborn { branch } | ParsedHead::Branch { name: branch, .. } => {
                Some(branch.as_str())
            }
            ParsedHead::Detached { .. } => None,
        }
    }
}

pub(crate) fn read_status(git: &GitCli, root: &Path) -> Result<ParsedStatus, CoreError> {
    read_status_with_operation(git, root, "刷新工作树概览")
}

pub(crate) fn read_status_with_operation(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        operation,
    )?;
    super::status_parse::parse_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 写操作预检只需读取 HEAD 与冲突条目，跳过未跟踪文件的递归扫描以避免大仓库延迟。
pub(crate) fn read_status_for_preflight(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=no",
        ],
        operation,
    )?;
    super::status_parse::parse_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 仅查询单个目标路径的状态（字面 pathspec），避免大仓库单文件读取触发全工作树扫描。
pub(crate) fn read_status_for_path(
    git: &GitCli,
    root: &Path,
    path: &str,
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "--literal-pathspecs",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--",
            path,
        ],
        operation,
    )?;
    super::status_parse::parse_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}
