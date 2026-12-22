use std::path::Path;

use std::collections::HashSet;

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

const MAX_STATUS_PATHSPEC_CHUNK_BYTES: usize = 16 * 1024;

/// 仅扫描与提交预览相关的字面路径组（重命名的旧、新路径保持在同一组），避免在
/// validate_preview 中为了已知目标路径而递归扫描整个工作树的所有未跟踪文件。
pub(crate) fn read_status_for_path_groups(
    git: &GitCli,
    root: &Path,
    path_groups: &[Vec<&str>],
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    if path_groups.is_empty() {
        return read_status_for_preflight(git, root, operation);
    }
    let mut chunks: Vec<Vec<&str>> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let mut current_bytes = 0usize;
    for group in path_groups {
        let group_bytes: usize = group.iter().map(|path| path.len().saturating_add(1)).sum();
        if !current.is_empty()
            && current_bytes.saturating_add(group_bytes) >= MAX_STATUS_PATHSPEC_CHUNK_BYTES
        {
            chunks.push(std::mem::take(&mut current));
            current_bytes = 0;
        }
        current.extend(group.iter().copied());
        current_bytes = current_bytes.saturating_add(group_bytes);
    }
    if !current.is_empty() {
        chunks.push(current);
    }

    let target = root.display().to_string();
    let mut combined: Option<ParsedStatus> = None;
    for chunk in chunks {
        let mut args = vec![
            "--no-optional-locks",
            "--literal-pathspecs",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--",
        ];
        args.extend(chunk);
        let output = run_in_worktree(git, root, &args, operation)?;
        let parsed = super::status_parse::parse_status_output(&output.stdout)
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        match &mut combined {
            None => combined = Some(parsed),
            Some(status) => {
                if status.head != parsed.head {
                    return Err(invalid_output(
                        operation,
                        &target,
                        "分段读取的文件状态包含不一致的 HEAD 信息",
                    ));
                }
                let mut existing: HashSet<String> =
                    status.files.iter().map(|file| file.path.clone()).collect();
                for file in parsed.files {
                    if existing.insert(file.path.clone()) {
                        status.files.push(file);
                    } else {
                        return Err(invalid_output(
                            operation,
                            &target,
                            format!("Git 文件状态输出包含重复路径：{}", file.path),
                        ));
                    }
                }
            }
        }
    }
    Ok(combined.expect("at least one non-empty path chunk"))
}
