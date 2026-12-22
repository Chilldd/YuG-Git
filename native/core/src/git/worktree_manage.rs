use std::collections::HashSet;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::paths::canonicalize_existing;

use super::executor::GitCli;
use super::status::{validate_oid, ParseError};
use super::{
    execute, execute_stream_nul, invalid_output, run_in_worktree, short_ref_name, CommandOutput,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedWorktreeEntry {
    pub path: String,
    pub is_main: bool,
    pub bare: bool,
    pub head_commit: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prunable: bool,
    pub prunable_reason: Option<String>,
}

/// 列出同一仓库下的全部非 bare 工作树；在过滤 bare 之前按首条记录标定 `is_main`。
pub(crate) fn list_worktrees(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Vec<ParsedWorktreeEntry>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "worktree",
            "list",
            "--porcelain",
            "-z",
        ],
        operation,
    )?;
    parse_worktree_list_z(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 以 `--no-optional-locks` 探测指定工作树是否存在未提交改动或未跟踪文件。
pub(crate) fn probe_worktree_dirty(
    git: &GitCli,
    worktree_path: &Path,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = worktree_path.display().to_string();
    let stream = execute_stream_nul(
        git,
        worktree_path,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
        ],
        operation,
        &target,
        |record| {
            if record.is_empty() {
                ControlFlow::Continue(())
            } else {
                ControlFlow::Break(())
            }
        },
    )?;
    if stream.stopped_early {
        return Ok(true);
    }
    if !stream.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("探测工作树改动状态失败（{}）", stream.exit_description()),
            "确认目标工作树状态正常后重试",
        )
        .with_stderr(&stream.stderr));
    }
    Ok(false)
}

/// 单次读取已完全合入 `refs/heads/<base_branch>` 的全部本地分支名集合。
pub(crate) fn list_merged_branches(
    git: &GitCli,
    root: &Path,
    base_branch: &str,
    operation: &'static str,
) -> Result<HashSet<String>, CoreError> {
    let target = root.display().to_string();
    let base_ref = format!("refs/heads/{base_branch}");
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--merged",
            base_ref.as_str(),
            "--format=%(refname)",
            "refs/heads",
        ],
        operation,
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "已合并分支列表不是有效的 UTF-8"))?;
    let mut merged = HashSet::new();
    for raw_line in text.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        if let Some(name) = short_ref_name(line) {
            merged.insert(name.to_owned());
        }
    }
    Ok(merged)
}

/// 解析任意引用或提交表达式对应的完整提交 OID；无法解析为提交时返回 `None`。
pub(crate) fn resolve_commit_oid(
    git: &GitCli,
    root: &Path,
    rev: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let expr = format!("{rev}^{{commit}}");
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "--quiet",
            expr.as_str(),
        ],
        operation,
        &target,
    )?;
    if output.success {
        let text = std::str::from_utf8(&output.stdout)
            .map_err(|_| invalid_output(operation, &target, "提交 ID 输出不是有效的 UTF-8"))?;
        let oid = text.trim();
        validate_oid(oid, "基提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        return Ok(Some(oid.to_owned()));
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("解析基引用 {rev} 失败（{}）", output.exit_description()),
        "确认基分支或提交存在后重试",
    )
    .with_stderr(&output.stderr))
}

/// 解析目标工作树自身的 `git_dir`，用于移除前检查其局部锁文件。
pub(crate) fn resolve_worktree_git_dir(
    git: &GitCli,
    worktree_path: &Path,
    operation: &'static str,
) -> Option<PathBuf> {
    if !worktree_path.is_dir() {
        return None;
    }
    let target = worktree_path.display().to_string();
    let output = execute(
        git,
        worktree_path,
        &["--no-optional-locks", "rev-parse", "--absolute-git-dir"],
        operation,
        &target,
    )
    .ok()?;
    if !output.success {
        return None;
    }
    let raw = std::str::from_utf8(&output.stdout).ok()?.trim();
    if raw.is_empty() {
        return None;
    }
    let path = Path::new(raw);
    let joined = if path.is_relative() {
        worktree_path.join(path)
    } else {
        path.to_path_buf()
    };
    canonicalize_existing(&joined).ok().or(Some(joined))
}

pub(crate) fn run_worktree_add(
    git: &GitCli,
    root: &Path,
    branch_name: &str,
    target_path: &str,
    base_ref: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = target_path.to_owned();
    execute(
        git,
        root,
        &[
            "worktree",
            "add",
            "--no-track",
            "-b",
            branch_name,
            "--",
            target_path,
            base_ref,
        ],
        operation,
        &target,
    )
}

pub(crate) fn run_worktree_remove(
    git: &GitCli,
    root: &Path,
    path: &str,
    force: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push("--");
    args.push(path);
    execute(git, root, &args, operation, path)
}

pub(crate) fn run_worktree_prune(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute(git, root, &["worktree", "prune"], operation, &target)
}

/// 解析 `git worktree list --porcelain -z` 的字节流。
///
/// 每条工作树记录以 `worktree <path>\0` 开始，以空字段（连续 `\0\0`）结束；
/// 首条记录始终标定 `is_main = true`，随后再过滤 `bare` 记录，避免 bare 主仓库误标第二条。
pub(crate) fn parse_worktree_list_z(stdout: &[u8]) -> Result<Vec<ParsedWorktreeEntry>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    if !stdout.ends_with(&[0]) {
        return Err(ParseError::new("工作树列表输出缺少结尾 NUL 分隔符"));
    }

    let mut raw_entries: Vec<ParsedWorktreeEntry> = Vec::new();
    let mut current: Option<ParsedWorktreeEntry> = None;

    // 去掉最后一个 NUL 后按 NUL 切分；每个空切片表示一条记录结束。
    for token in stdout[..stdout.len() - 1].split(|&byte| byte == 0) {
        if token.is_empty() {
            if let Some(entry) = current.take() {
                raw_entries.push(entry);
            }
            continue;
        }
        let field = std::str::from_utf8(token)
            .map_err(|_| ParseError::new("工作树列表输出包含非 UTF-8 字段"))?;

        if let Some(path) = field.strip_prefix("worktree ") {
            if let Some(prev) = current.take() {
                raw_entries.push(prev);
            }
            if path.is_empty() {
                return Err(ParseError::new("工作树记录路径为空"));
            }
            let is_main = raw_entries.is_empty();
            current = Some(ParsedWorktreeEntry {
                path: path.to_owned(),
                is_main,
                bare: false,
                head_commit: None,
                branch: None,
                detached: false,
                locked: false,
                lock_reason: None,
                prunable: false,
                prunable_reason: None,
            });
            continue;
        }

        let entry = current
            .as_mut()
            .ok_or_else(|| ParseError::new("工作树列表记录缺少 worktree 路径头"))?;

        if let Some(head_raw) = field.strip_prefix("HEAD ") {
            if is_all_zero_oid(head_raw) {
                entry.head_commit = None;
            } else {
                validate_oid(head_raw, "工作树 HEAD 提交 ID")?;
                entry.head_commit = Some(head_raw.to_ascii_lowercase());
            }
        } else if let Some(branch_ref) = field.strip_prefix("branch ") {
            entry.branch = short_ref_name(branch_ref)
                .map(str::to_owned)
                .or_else(|| (!branch_ref.is_empty()).then(|| branch_ref.to_owned()));
        } else if field == "detached" {
            entry.detached = true;
        } else if field == "bare" {
            entry.bare = true;
        } else if field == "locked" {
            entry.locked = true;
        } else if let Some(reason) = field.strip_prefix("locked ") {
            entry.locked = true;
            let trimmed = reason.trim();
            if !trimmed.is_empty() {
                entry.lock_reason = Some(trimmed.to_owned());
            }
        } else if field == "prunable" {
            entry.prunable = true;
        } else if let Some(reason) = field.strip_prefix("prunable ") {
            entry.prunable = true;
            let trimmed = reason.trim();
            if !trimmed.is_empty() {
                entry.prunable_reason = Some(trimmed.to_owned());
            }
        }
    }

    if let Some(entry) = current.take() {
        raw_entries.push(entry);
    }

    Ok(raw_entries
        .into_iter()
        .filter(|entry| !entry.bare)
        .collect())
}

fn is_all_zero_oid(value: &str) -> bool {
    (value.len() == 40 || value.len() == 64) && value.bytes().all(|byte| byte == b'0')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oid(ch: char) -> String {
        std::iter::repeat_n(ch, 40).collect()
    }

    #[test]
    fn parses_main_linked_locked_prunable_and_unborn_worktrees() {
        let zero = "0".repeat(40);
        let raw = format!(
            "worktree /repo/main\0HEAD {zero}\0branch refs/heads/main\0\0\
             worktree /repo/feat\0HEAD {a}\0branch refs/heads/feat\0locked 正在构建\0\0\
             worktree /repo/gone\0HEAD {b}\0detached\0prunable gitdir file points to non-existent location\0\0",
            a = oid('a'),
            b = oid('b'),
        );
        let parsed = parse_worktree_list_z(raw.as_bytes()).expect("valid worktree list");
        assert_eq!(parsed.len(), 3);

        assert!(parsed[0].is_main);
        assert_eq!(parsed[0].head_commit, None);
        assert_eq!(parsed[0].branch.as_deref(), Some("main"));

        assert!(!parsed[1].is_main);
        assert_eq!(parsed[1].head_commit.as_deref(), Some(oid('a').as_str()));
        assert_eq!(parsed[1].branch.as_deref(), Some("feat"));
        assert!(parsed[1].locked);
        assert_eq!(parsed[1].lock_reason.as_deref(), Some("正在构建"));

        assert!(!parsed[2].is_main);
        assert!(parsed[2].detached);
        assert_eq!(parsed[2].branch, None);
        assert!(parsed[2].prunable);
        assert!(parsed[2].prunable_reason.is_some());
    }

    #[test]
    fn bare_first_entry_is_filtered_without_marking_second_entry_as_main() {
        let raw = format!(
            "worktree /repo/bare.git\0bare\0\0\
             worktree /repo/wt1\0HEAD {a}\0branch refs/heads/main\0\0",
            a = oid('1'),
        );
        let parsed = parse_worktree_list_z(raw.as_bytes()).expect("valid bare + linked list");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].path, "/repo/wt1");
        assert!(!parsed[0].is_main);
    }

    #[test]
    fn rejects_truncated_worktree_output_without_trailing_nul() {
        let raw = b"worktree /repo/main\0HEAD 1111111111111111111111111111111111111111";
        assert!(parse_worktree_list_z(raw).is_err());
    }
}
