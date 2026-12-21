use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::status::{validate_oid, ParseError};
use super::{execute, invalid_output, run_in_worktree, CommandOutput};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedStashEntry {
    pub index: usize,
    pub reference: String,
    pub commit_id: String,
    pub branch: Option<String>,
    pub message: String,
    pub created_at: i64,
}

/// 列出仓库当前的全部 Stash 记录；使用 `-z` 避免记录间产生前导换行。
pub(crate) fn list_stashes(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Vec<ParsedStashEntry>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "-c",
            "i18n.logOutputEncoding=UTF-8",
            "--no-optional-locks",
            "stash",
            "list",
            "-z",
            "--encoding=UTF-8",
            "--no-color",
            "--format=%gd%x1f%H%x1f%ct%x1f%gs",
        ],
        operation,
    )?;
    parse_stash_list_z(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 读取 `refs/stash` 的条目数与栈顶提交 OID，用于无损判断 `git stash push` 是否实际写入。
pub(crate) fn stash_reflog_snapshot(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(usize, Option<String>), CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &["--no-optional-locks", "stash", "list", "--format=%H"],
        operation,
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "暂存列表输出不是有效的 UTF-8"))?;
    let mut count = 0usize;
    let mut top_oid: Option<String> = None;
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if top_oid.is_none() {
            validate_oid(line, "暂存提交 ID")
                .map_err(|error| invalid_output(operation, &target, error.message))?;
            top_oid = Some(line.to_ascii_lowercase());
        }
        count += 1;
    }
    Ok((count, top_oid))
}

/// 解析指定 stash 引用（如 `refs/stash` 或 `stash@{0}`）当前指向的提交 OID。
pub(crate) fn resolve_stash_ref(
    git: &GitCli,
    root: &Path,
    reference: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "--quiet",
            reference,
        ],
        operation,
        &target,
    )?;
    if output.success {
        let text = std::str::from_utf8(&output.stdout)
            .map_err(|_| invalid_output(operation, &target, "暂存提交 ID 不是有效的 UTF-8"))?;
        let oid = text.trim();
        validate_oid(oid, "暂存提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        return Ok(Some(oid.to_ascii_lowercase()));
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!(
            "读取暂存引用 {reference} 失败（{}）",
            output.exit_description()
        ),
        "确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

/// 检查指定 Stash 提交是否包含暂存区父提交（`<commit_id>^2`）。
pub(crate) fn has_index_parent(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    has_stash_parent(git, root, commit_id, 2, "暂存区父提交", operation)
}

/// 检查指定 Stash 提交是否包含未跟踪文件父提交（`<commit_id>^3`）。
pub(crate) fn has_untracked_parent(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    has_stash_parent(git, root, commit_id, 3, "未跟踪父提交", operation)
}

fn has_stash_parent(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    parent_index: u8,
    label: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = root.display().to_string();
    let expr = format!("{commit_id}^{parent_index}^{{commit}}");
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
        return Ok(true);
    }
    if output.exit_code == Some(1) {
        return Ok(false);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("检查暂存{label}失败（{}）", output.exit_description()),
        "确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

pub(crate) fn run_stash_push(
    git: &GitCli,
    root: &Path,
    message: Option<&str>,
    include_untracked: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let mut args: Vec<String> = vec!["stash".to_owned(), "push".to_owned()];
    if include_untracked {
        args.push("--include-untracked".to_owned());
    }
    if let Some(msg) = message {
        args.push(format!("--message={msg}"));
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    execute(git, root, &arg_refs, operation, &target)
}

pub(crate) fn run_stash_apply(
    git: &GitCli,
    root: &Path,
    reference: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    execute(
        git,
        root,
        &["stash", "apply", reference],
        operation,
        reference,
    )
}

pub(crate) fn run_stash_pop(
    git: &GitCli,
    root: &Path,
    reference: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    execute(
        git,
        root,
        &["stash", "pop", reference],
        operation,
        reference,
    )
}

pub(crate) fn run_stash_drop(
    git: &GitCli,
    root: &Path,
    reference: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    execute(
        git,
        root,
        &["stash", "drop", reference],
        operation,
        reference,
    )
}

/// 解析 `git stash list -z --format=%gd%x1f%H%x1f%ct%x1f%gs` 输出。
pub(crate) fn parse_stash_list_z(stdout: &[u8]) -> Result<Vec<ParsedStashEntry>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    let trimmed = stdout.strip_suffix(&[0]).unwrap_or(stdout);
    let mut entries = Vec::new();
    for (index, record) in trimmed.split(|&byte| byte == 0).enumerate() {
        if record.is_empty() {
            continue;
        }
        let text = std::str::from_utf8(record)
            .map_err(|_| ParseError::new("暂存列表输出包含非 UTF-8 字符"))?;
        let mut fields = text.splitn(4, '\x1f');
        let reference = fields
            .next()
            .ok_or_else(|| ParseError::new("暂存记录缺少引用名称"))?;
        let commit_id = fields
            .next()
            .ok_or_else(|| ParseError::new("暂存记录缺少提交 ID"))?;
        let created_raw = fields
            .next()
            .ok_or_else(|| ParseError::new("暂存记录缺少创建时间"))?;
        let raw_subject = fields
            .next()
            .ok_or_else(|| ParseError::new("暂存记录缺少说明"))?;

        if reference.is_empty() {
            return Err(ParseError::new("暂存引用名称为空"));
        }
        validate_oid(commit_id, "暂存提交 ID")?;
        let created_at = created_raw
            .parse::<i64>()
            .map_err(|_| ParseError::new("暂存创建时间不是有效的整数"))?;

        let (branch, message) = parse_stash_subject(raw_subject);
        entries.push(ParsedStashEntry {
            index,
            reference: reference.to_owned(),
            commit_id: commit_id.to_ascii_lowercase(),
            branch,
            message,
            created_at,
        });
    }
    Ok(entries)
}

fn parse_stash_subject(raw: &str) -> (Option<String>, String) {
    let trimmed = raw.trim();
    for prefix in ["WIP on ", "On "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if let Some((branch_raw, msg_raw)) = rest.split_once(": ") {
                let branch = if branch_raw.is_empty() || branch_raw == "(no branch)" {
                    None
                } else {
                    Some(branch_raw.to_owned())
                };
                let msg = msg_raw.trim();
                let message = if msg.is_empty() {
                    trimmed.to_owned()
                } else {
                    msg.to_owned()
                };
                return (branch, message);
            }
        }
    }
    (None, trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oid(ch: char) -> String {
        std::iter::repeat_n(ch, 40).collect()
    }

    #[test]
    fn parses_stash_list_z_with_custom_and_wip_subjects() {
        let raw = format!(
            "stash@{{0}}\x1f{a}\x1f1700000100\x1fOn main: 临时保存改动\0\
             stash@{{1}}\x1f{b}\x1f1700000000\x1fWIP on feature/ui: 1234567 init\0\
             stash@{{2}}\x1f{c}\x1f1699999900\x1fOn (no branch): detached work\0",
            a = oid('a'),
            b = oid('b'),
            c = oid('c'),
        );
        let parsed = parse_stash_list_z(raw.as_bytes()).expect("valid stash list");
        assert_eq!(parsed.len(), 3);

        assert_eq!(parsed[0].index, 0);
        assert_eq!(parsed[0].reference, "stash@{0}");
        assert_eq!(parsed[0].commit_id, oid('a'));
        assert_eq!(parsed[0].branch.as_deref(), Some("main"));
        assert_eq!(parsed[0].message, "临时保存改动");
        assert_eq!(parsed[0].created_at, 1700000100);

        assert_eq!(parsed[1].index, 1);
        assert_eq!(parsed[1].branch.as_deref(), Some("feature/ui"));
        assert_eq!(parsed[1].message, "1234567 init");

        assert_eq!(parsed[2].index, 2);
        assert_eq!(parsed[2].branch, None);
        assert_eq!(parsed[2].message, "detached work");
    }

    #[test]
    fn empty_output_means_no_stashes() {
        assert_eq!(parse_stash_list_z(b"").unwrap(), Vec::new());
    }

    #[test]
    fn rejects_invalid_stash_record() {
        assert!(parse_stash_list_z(b"stash@{0}\x1fbad\x1f123\x1fmsg\0").is_err());
        assert!(parse_stash_list_z(b"stash@{0}\x1f").is_err());
    }
}
