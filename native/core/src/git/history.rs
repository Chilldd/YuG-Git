use std::ops::ControlFlow;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::status::validate_oid;
use super::{
    execute, execute_stream_nul, invalid_output, run_in_worktree, run_in_worktree_with_input,
};

use super::history_parse::{parse_log_output, parse_name_status_output, parse_refs_output};
pub(crate) use super::history_parse::{
    ParsedCommit, ParsedCommitFile, ParsedCommitStatus, ParsedRefs,
};

const LOG_FORMAT: &str = "%H%x00%P%x00%an%x00%ae%x00%at%x00%B";

/// 校验完整提交 ID 指向仓库中的提交对象，拒绝标签、树、二进制对象或不存在的 ID。
pub(crate) fn ensure_commit(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "cat-file", "-t", commit_id],
        operation,
        commit_id,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            commit_id,
            "指定的提交不存在或无法读取",
            "使用历史列表返回的完整提交 ID 重新查询",
        )
        .with_stderr(&output.stderr));
    }
    let kind = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, commit_id, "对象类型输出不是有效的 UTF-8"))?;
    if kind.trim() != "commit" {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            commit_id,
            "指定的对象不是提交",
            "使用历史列表返回的完整提交 ID 重新查询",
        ));
    }
    Ok(())
}

/// 读取当前 HEAD 指向的提交；尚无提交的分支返回 `None`。
pub(crate) fn resolve_head_commit(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let head = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "--quiet",
            "HEAD",
        ],
        operation,
        &target,
    )?;
    if head.success {
        let commit_id = decode_line(&head.stdout, operation, &target)?;
        validate_oid(&commit_id, "HEAD 提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        return Ok(Some(commit_id));
    }

    let symbolic = execute(
        git,
        root,
        &["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"],
        operation,
        &target,
    )?;
    if !symbolic.success {
        return Err(CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            target,
            "无法解析当前 HEAD 指向的提交",
            "确认仓库状态完整后在仓库列表中重新定位",
        )
        .with_stderr(&head.stderr));
    }
    let branch_ref = decode_line(&symbolic.stdout, operation, &target)?;
    if !branch_ref.starts_with("refs/heads/") || branch_ref.len() <= "refs/heads/".len() {
        return Err(invalid_output(
            operation,
            &target,
            "HEAD 指向了无效的分支引用",
        ));
    }
    let exists = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "show-ref",
            "--verify",
            "--quiet",
            &branch_ref,
        ],
        operation,
        &target,
    )?;
    if exists.success {
        return Err(CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            target,
            format!("分支引用 {branch_ref} 存在但无法读取其提交"),
            "确认仓库对象完整后在仓库列表中重新定位",
        )
        .with_stderr(&head.stderr));
    }
    if exists.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取分支引用失败（{}）", exists.exit_description()),
        "查看诊断信息并确认仓库状态后重试",
    )
    .with_stderr(&exists.stderr))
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
    let target = root.display().to_string();
    let probe_limit = max_entries.saturating_add(1);
    let max_arg = format!("--max-count={probe_limit}");
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-list",
            "--topo-order",
            max_arg.as_str(),
            start_commit,
            "--",
        ],
        operation,
    )?;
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

/// 读取全部分支（及可选 `head_commit`）可达的至多 `max_entries` 条提交 ID（严格按 `--topo-order` 排序）。
pub(crate) fn read_all_branches_topo_commit_ids(
    git: &GitCli,
    root: &Path,
    head_commit: Option<&str>,
    max_entries: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool), CoreError> {
    let target = root.display().to_string();
    let probe_limit = max_entries.saturating_add(1);
    let max_arg = format!("--max-count={probe_limit}");
    let mut args = vec![
        "--no-optional-locks",
        "rev-list",
        "--topo-order",
        max_arg.as_str(),
        "--branches",
    ];
    if let Some(head) = head_commit {
        args.push(head);
    }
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
    let mut args: Vec<&str> = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "--no-optional-locks",
        "log",
        "--topo-order",
        "--branches",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "--encoding=UTF-8",
        "-z",
        format_arg.as_str(),
        skip_arg.as_str(),
        max_arg.as_str(),
    ];
    if let Some(head) = head_commit {
        args.push(head);
    }
    args.push("--");
    let output = run_in_worktree(git, root, &args, operation)?;
    parse_log_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 流式扫描提交历史并按大小写不敏感匹配 `id` 前缀 / `author_name` / `author_email` / `subject`。
///
/// 命中满 `offset + limit + 1` 条或扫描满 `max_scan` 条时立即提前终止子进程；
/// 返回 `(page_oids, has_more, scan_truncated)`。
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_history_oids(
    git: &GitCli,
    root: &Path,
    scope_args: &[&str],
    query: &str,
    offset: usize,
    limit: usize,
    max_scan: usize,
    operation: &'static str,
) -> Result<(Vec<String>, bool, bool), CoreError> {
    let target = root.display().to_string();
    let query_lower = query.trim().to_lowercase();
    let needed = offset.saturating_add(limit).saturating_add(1);

    let mut args: Vec<&str> = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "--no-optional-locks",
        "log",
        "--topo-order",
    ];
    args.extend_from_slice(scope_args);
    args.extend([
        "--encoding=UTF-8",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "-z",
        "--format=%H%x1f%an%x1f%ae%x1f%s",
        "--",
    ]);

    let mut matched: Vec<String> = Vec::new();
    let mut scanned: usize = 0;
    let mut scan_truncated = false;
    let mut parse_error: Option<String> = None;

    let stream = execute_stream_nul(git, root, &args, operation, &target, |record| {
        if record.is_empty() {
            return ControlFlow::Continue(());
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
            if matched.len() >= needed {
                return ControlFlow::Break(());
            }
        }

        if scanned >= max_scan {
            scan_truncated = true;
            return ControlFlow::Break(());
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

    let has_more = matched.len() > offset.saturating_add(limit);
    let page_oids = if offset >= matched.len() {
        Vec::new()
    } else {
        let end = offset.saturating_add(limit).min(matched.len());
        matched[offset..end].to_vec()
    };

    Ok((page_oids, has_more, scan_truncated && !has_more))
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
    let args: Vec<&str> = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "--no-optional-locks",
        "log",
        "--topo-order",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "--encoding=UTF-8",
        "-z",
        format_arg.as_str(),
        skip_arg.as_str(),
        max_arg.as_str(),
        start_commit,
        "--",
    ];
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
    let args: Vec<&str> = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "--no-optional-locks",
        "log",
        "--no-walk=unsorted",
        "--stdin",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "--encoding=UTF-8",
        "-z",
        format_arg.as_str(),
    ];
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
    let args: Vec<&str> = vec![
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "--no-optional-locks",
        "log",
        "--no-walk=unsorted",
        "--no-color",
        "--no-show-signature",
        "--no-decorate",
        "--no-notes",
        "--encoding=UTF-8",
        "-z",
        format_arg.as_str(),
        commit_id,
        "--",
    ];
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

pub(crate) fn read_refs(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<ParsedRefs, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)",
            "refs/heads",
            "refs/tags",
        ],
        operation,
    )?;
    parse_refs_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

pub(crate) fn read_changed_files(
    git: &GitCli,
    root: &Path,
    base_oid: &str,
    commit_oid: &str,
    operation: &'static str,
) -> Result<Vec<ParsedCommitFile>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "-c",
            "core.quotePath=false",
            "--no-optional-locks",
            "--literal-pathspecs",
            "diff",
            "--name-status",
            "-z",
            "--find-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            base_oid,
            commit_oid,
            "--",
        ],
        operation,
    )?;
    parse_name_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

fn decode_line(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 返回的提交 ID 不是有效的 UTF-8"))?;
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let trimmed = trimmed.strip_suffix('\r').unwrap_or(trimmed);
    if trimmed.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空提交 ID"));
    }
    Ok(trimmed.to_owned())
}
