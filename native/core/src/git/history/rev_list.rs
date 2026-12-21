use std::path::Path;

use crate::error::CoreError;

use super::super::executor::GitCli;
use super::super::status::validate_oid;
use super::super::{invalid_output, run_in_worktree};

fn read_topo_ids_with_args(
    git: &GitCli,
    root: &Path,
    scope_args: &[&str],
    max_entries: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool), CoreError> {
    let target = root.display().to_string();
    let max_arg = format!("--max-count={}", max_entries.saturating_add(1));
    let mut args = vec![
        "--no-optional-locks",
        "rev-list",
        "--topo-order",
        max_arg.as_str(),
    ];
    args.extend_from_slice(scope_args);
    args.push("--");
    let output = run_in_worktree(git, root, &args, operation)?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "提交列表输出不是有效的 UTF-8"))?;
    let mut oids = Vec::new();
    for raw_line in text.lines() {
        let oid = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if oid.is_empty() {
            continue;
        }
        validate_oid(oid, "提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        oids.push(oid.to_owned());
    }
    let complete = oids.len() <= max_entries;
    if !complete {
        oids.truncate(max_entries);
    }
    Ok((oids, complete))
}

/// 读取从 `start_commit` 可达的至多 `max_entries` 条提交 ID（严格按 `--topo-order` 排序）。
/// 返回 `(oids, complete)`：`complete == true` 表示已包含全部可达提交，`false` 表示历史超出上限仅截断返回前缀。
pub(crate) fn read_topo_commit_ids(
    git: &GitCli,
    root: &Path,
    start_commit: &str,
    max_entries: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool), CoreError> {
    read_topo_ids_with_args(git, root, &[start_commit], max_entries, operation)
}

/// 读取全部分支（及可选 `head_commit`）可达的至多 `max_entries` 条提交 ID（严格按 `--topo-order` 排序）。
pub(crate) fn read_all_branches_topo_commit_ids(
    git: &GitCli,
    root: &Path,
    head_commit: Option<&str>,
    max_entries: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool), CoreError> {
    let mut scope_args = vec!["--branches"];
    if let Some(head) = head_commit {
        scope_args.push(head);
    }
    read_topo_ids_with_args(git, root, &scope_args, max_entries, operation)
}
