use std::ops::ControlFlow;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::super::executor::GitCli;
use super::super::history_parse::{
    parse_log_output, parse_single_commit_with_name_status, ParsedCommitFile,
};
use super::super::status::validate_oid;
use super::super::{
    execute_stream_nul, invalid_output, run_in_worktree, run_in_worktree_with_input,
};
use super::ParsedCommit;

const LOG_FORMAT: &str = "%H%x00%P%x00%an%x00%ae%x00%at%x00%B";
const LOG_BASE: [&str; 9] = [
    "-c",
    "i18n.logOutputEncoding=UTF-8",
    "--no-optional-locks",
    "log",
    "--no-color",
    "--no-show-signature",
    "--no-decorate",
    "--no-notes",
    "--encoding=UTF-8",
];

fn log_args<'a>(format: &'a str, extra: &[&'a str]) -> Vec<&'a str> {
    let mut args = Vec::with_capacity(LOG_BASE.len() + 2 + extra.len());
    args.extend_from_slice(&LOG_BASE);
    args.extend_from_slice(&["-z", format]);
    args.extend_from_slice(extra);
    args
}

/// 当全分支分页偏移量超过有界拓扑前缀缓存上限时，按 `--topo-order --skip --max-count` 直接读取一页提交。
pub(crate) fn read_all_branches_commits_window(
    git: &GitCli,
    root: &Path,
    head_commit: Option<&str>,
    offset: usize,
    max_count: usize,
    operation: &'static str,
) -> Result<Vec<ParsedCommit>, CoreError> {
    let target = root.display().to_string();
    let format_arg = format!("--format={LOG_FORMAT}");
    let skip_arg = format!("--skip={offset}");
    let max_arg = format!("--max-count={max_count}");
    let mut extra = vec![
        "--topo-order",
        "--branches",
        skip_arg.as_str(),
        max_arg.as_str(),
    ];
    if let Some(head) = head_commit {
        extra.push(head);
    }
    extra.push("--");
    let args = log_args(&format_arg, &extra);
    let output = run_in_worktree(git, root, &args, operation)?;
    parse_log_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 流式扫描提交历史并按大小写不敏感匹配 `id` 前缀 / `author_name` / `author_email` / `subject`。
///
/// 最多扫描 `max_scan` 条提交；达到上限且仍有更多提交时立即终止子进程并标记截断。
/// 返回 `(matched_oids, scan_truncated)`，由调用方按分页参数切片并可复用完整命中列表。
pub(crate) fn search_history_oids(
    git: &GitCli,
    root: &Path,
    scope_args: &[&str],
    query: &str,
    max_scan: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool), CoreError> {
    let target = root.display().to_string();
    let query_lower = query.trim().to_lowercase();

    let format_arg = "--format=%H%x1f%an%x1f%ae%x1f%s";
    let max_count_arg = format!("--max-count={}", max_scan.saturating_add(1));
    let mut extra = vec!["--topo-order", max_count_arg.as_str()];
    extra.extend_from_slice(scope_args);
    extra.push("--");
    let args = log_args(format_arg, &extra);

    let mut matched: Vec<String> = Vec::new();
    let mut scanned: usize = 0;
    let mut scan_truncated = false;
    let mut parse_error: Option<String> = None;

    let stream = execute_stream_nul(git, root, &args, operation, &target, |record| {
        if record.is_empty() {
            return ControlFlow::Continue(());
        }
        if scanned >= max_scan {
            scan_truncated = true;
            return ControlFlow::Break(());
        }
        scanned += 1;
        let Ok(text) = std::str::from_utf8(record) else {
            parse_error = Some("历史搜索输出不是有效的 UTF-8".to_owned());
            return ControlFlow::Break(());
        };
        let mut fields = text.splitn(4, '\x1f');
        let (Some(id), Some(author_name), Some(author_email), Some(subject)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            parse_error = Some("历史搜索记录字段数量不正确".to_owned());
            return ControlFlow::Break(());
        };
        if validate_oid(id, "提交 ID").is_err() {
            parse_error = Some("历史搜索记录包含无效提交 ID".to_owned());
            return ControlFlow::Break(());
        }

        let is_match = id.to_ascii_lowercase().starts_with(&query_lower)
            || author_name.to_lowercase().contains(&query_lower)
            || author_email.to_lowercase().contains(&query_lower)
            || subject.to_lowercase().contains(&query_lower);

        if is_match {
            matched.push(id.to_ascii_lowercase());
        }

        ControlFlow::Continue(())
    })?;

    if let Some(reason) = parse_error {
        return Err(invalid_output(operation, &target, reason));
    }

    if !stream.stopped_early && !stream.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("搜索提交历史失败（{}）", stream.exit_description()),
            "查看诊断信息并确认仓库状态后重试",
        )
        .with_stderr(&stream.stderr));
    }

    Ok((matched, scan_truncated))
}

/// 当分页偏移量超过有界拓扑前缀缓存上限时，按 `--topo-order --skip --max-count` 直接读取一页提交。
pub(crate) fn read_commits_window(
    git: &GitCli,
    root: &Path,
    start_commit: &str,
    offset: usize,
    max_count: usize,
    operation: &'static str,
) -> Result<Vec<ParsedCommit>, CoreError> {
    let target = root.display().to_string();
    let format_arg = format!("--format={LOG_FORMAT}");
    let skip_arg = format!("--skip={offset}");
    let max_arg = format!("--max-count={max_count}");
    let args = log_args(
        &format_arg,
        &[
            "--topo-order",
            skip_arg.as_str(),
            max_arg.as_str(),
            start_commit,
            "--",
        ],
    );
    let output = run_in_worktree(git, root, &args, operation)?;
    parse_log_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 按调用方给定的提交 ID 顺序读取提交元数据（`--no-walk=unsorted --stdin`），不遍历提交图。
pub(crate) fn read_commits_by_oids(
    git: &GitCli,
    root: &Path,
    oids: &[String],
    operation: &'static str,
) -> Result<Vec<ParsedCommit>, CoreError> {
    if oids.is_empty() {
        return Ok(Vec::new());
    }
    let target = root.display().to_string();
    let format_arg = format!("--format={LOG_FORMAT}");
    let mut stdin = String::with_capacity(oids.len() * 41);
    for oid in oids {
        stdin.push_str(oid);
        stdin.push('\n');
    }
    let args = log_args(&format_arg, &["--no-walk=unsorted", "--stdin"]);
    let output = run_in_worktree_with_input(git, root, &args, stdin.as_bytes(), operation)?;
    parse_log_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

pub(crate) fn read_single_commit(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<ParsedCommit, CoreError> {
    let target = root.display().to_string();
    let format_arg = format!("--format={LOG_FORMAT}");
    let args = log_args(&format_arg, &["--no-walk=unsorted", commit_id, "--"]);
    let output = run_in_worktree(git, root, &args, operation)?;
    let mut commits = parse_log_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    if commits.len() != 1 {
        return Err(invalid_output(
            operation,
            &target,
            "无法读取指定提交的元数据",
        ));
    }
    let commit = commits.remove(0);
    if commit.id != commit_id {
        return Err(invalid_output(
            operation,
            &target,
            "读取到的提交 ID 与请求不一致",
        ));
    }
    Ok(commit)
}

/// 单次 `git log` 同时读取提交元数据与相对第一父提交（或根提交空树）的改动文件列表，
/// 消除冷读提交详情时 `git log` + `git diff --name-status` 的双子进程开销。
pub(crate) fn read_single_commit_with_first_parent_files(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<(ParsedCommit, Vec<ParsedCommitFile>), CoreError> {
    let target = root.display().to_string();
    let format_arg = format!("--format={LOG_FORMAT}");
    let args = [
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "-c",
        "core.quotePath=false",
        "--no-optional-locks",
        "log",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "--encoding=UTF-8",
        "-z",
        format_arg.as_str(),
        "--no-walk=unsorted",
        "-m",
        "--first-parent",
        "--root",
        "--name-status",
        "--find-renames",
        "--no-ext-diff",
        "--no-textconv",
        commit_id,
        "--",
    ];
    let output = run_in_worktree(git, root, &args, operation)?;
    let (commit, files) = parse_single_commit_with_name_status(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    if commit.id != commit_id {
        return Err(invalid_output(
            operation,
            &target,
            "读取到的提交 ID 与请求不一致",
        ));
    }
    Ok((commit, files))
}
