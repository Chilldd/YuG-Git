use std::path::Path;

use crate::error::CoreError;

use super::executor::GitCli;
use super::refs_fast;
use super::status::{validate_oid, ParseError, ParsedUpstream};
use super::worktree::WorktreeContext;
use super::{execute, invalid_output, run_in_worktree, short_ref_name, CommandOutput};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedBranch {
    pub name: String,
    pub commit: String,
    pub upstream: Option<ParsedUpstream>,
}

pub(crate) fn read_local_branches(
    git: &GitCli,
    root: &Path,
) -> Result<Vec<ParsedBranch>, CoreError> {
    const OPERATION: &str = "读取本地分支";
    let target = root.display().to_string();
    // 不请求 %(upstream:track,nobracket)，避免对所有非当前分支执行昂贵的提交图追踪计算；
    // 当前分支的 ahead/behind 由概览复用 git status 输出填充。
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(objectname)%00%(upstream)",
            "refs/heads",
        ],
        OPERATION,
    )?;
    parse_branch_output(&output.stdout)
        .map_err(|error| invalid_output(OPERATION, &target, error.message))
}

/// 在已知工作树上下文下优先走 files 后端纯 Rust 直读本地分支，不可确定时回退 `git for-each-ref`。
pub(crate) fn try_read_local_branches_fast(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Option<Vec<ParsedBranch>> {
    if !git.allows_direct_git_fast_path() {
        return None;
    }
    refs_fast::read_local_branches(&ctx.git_dir, &ctx.git_common_dir)
}

/// 在已知工作树上下文下定向解析本地分支提交 OID，优先走 files 后端直读。
pub(crate) fn resolve_local_branch_commit_in_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    branch: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    if git.allows_direct_git_fast_path() {
        if let Some(resolved) =
            refs_fast::resolve_local_branch_commit(&ctx.git_dir, &ctx.git_common_dir, branch)
        {
            return Ok(resolved);
        }
    }
    resolve_local_branch_commit(git, &ctx.root, branch, operation)
}

/// 定向检查指定本地分支是否存在并返回其提交 OID，不枚举其他本地分支。
pub(crate) fn resolve_local_branch_commit(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let full_ref = format!("refs/heads/{branch}");
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "--quiet",
            full_ref.as_str(),
        ],
        operation,
        &target,
    )?;
    if output.success {
        return decode_commit_oid(&output, operation, &target, "分支提交 ID").map(Some);
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(crate::error::CoreError::new(
        crate::error::ErrorKind::GitCommandFailed,
        operation,
        target,
        format!(
            "检查本地分支 {branch} 失败（{}）",
            output.exit_description()
        ),
        "确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

/// 解析刚抓取的 `FETCH_HEAD` 指向的完整提交 OID。
pub(crate) fn resolve_fetch_head_commit(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<String, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "FETCH_HEAD^{commit}",
        ],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(crate::error::CoreError::new(
            crate::error::ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("解析远端抓取结果失败（{}）", output.exit_description()),
            "确认远端引用有效后重试",
        )
        .with_stderr(&output.stderr));
    }
    decode_commit_oid(&output, operation, &target, "FETCH_HEAD 提交 ID")
}

fn decode_commit_oid(
    output: &CommandOutput,
    operation: &'static str,
    target: &str,
    label: &str,
) -> Result<String, CoreError> {
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, target, format!("{label}不是有效的 UTF-8")))?;
    let oid = text.trim();
    validate_oid(oid, label).map_err(|error| invalid_output(operation, target, error.message))?;
    Ok(oid.to_owned())
}

/// 判断 `ancestor` 是否为 `descendant` 的祖先提交（相等时同样返回 `true`）。
pub(crate) fn is_ancestor(
    git: &GitCli,
    root: &Path,
    ancestor: &str,
    descendant: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "merge-base",
            "--is-ancestor",
            ancestor,
            descendant,
        ],
        operation,
        &target,
    )?;
    match output.exit_code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(crate::error::CoreError::new(
            crate::error::ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("比较提交祖先关系失败（{}）", output.exit_description()),
            "确认仓库对象完整后重试",
        )
        .with_stderr(&output.stderr)),
    }
}

/// 使用旧提交 OID 做 CAS 校验，将本地分支引用快进更新到 `new_oid`。
pub(crate) fn update_local_branch_ref(
    git: &GitCli,
    root: &Path,
    branch: &str,
    new_oid: &str,
    old_oid: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let full_ref = format!("refs/heads/{branch}");
    execute(
        git,
        root,
        &["update-ref", full_ref.as_str(), new_oid, old_oid],
        operation,
        &target,
    )
}

pub(crate) fn check_branch_name(
    git: &GitCli,
    root: &Path,
    name: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    if name.is_empty() || name.starts_with('-') {
        return Ok(false);
    }
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["check-ref-format", "--branch", name],
        operation,
        &target,
    )?;
    Ok(output.success)
}

/// 一次读取目标分支的上游远端与上游引用配置，避免两次串行调用 `git config`。
pub(crate) fn read_branch_tracking_config(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<(Option<String>, Option<String>), CoreError> {
    let target = root.display().to_string();
    let remote_key = format!("branch.{branch}.remote");
    let merge_key = format!("branch.{branch}.merge");
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "config", "--list", "-z"],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(crate::error::CoreError::new(
            crate::error::ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取分支配置失败（{}）", output.exit_description()),
            "确认仓库配置正常后重试",
        )
        .with_stderr(&output.stderr));
    }

    let mut configured_remote = None;
    let mut configured_merge = None;
    for entry in output.stdout.split(|byte| *byte == 0) {
        let Some(separator) = entry.iter().position(|byte| *byte == b'\n') else {
            continue;
        };
        let key = &entry[..separator];
        let value = String::from_utf8_lossy(&entry[separator + 1..])
            .trim()
            .to_owned();
        let value = if value.is_empty() { None } else { Some(value) };
        if key == remote_key.as_bytes() {
            configured_remote = value;
        } else if key == merge_key.as_bytes() {
            configured_merge = value;
        }
    }
    Ok((configured_remote, configured_merge))
}

/// 解析两个提交的合并基；无共同祖先时返回 `None`，用于单次判定快进、超前或分叉关系。
pub(crate) fn resolve_merge_base_commit(
    git: &GitCli,
    root: &Path,
    first: &str,
    second: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "merge-base", first, second],
        operation,
        &target,
    )?;
    if output.success {
        return decode_commit_oid(&output, operation, &target, "合并基提交 ID").map(Some);
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(crate::error::CoreError::new(
        crate::error::ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("计算合并基失败（{}）", output.exit_description()),
        "确认仓库对象完整后重试",
    )
    .with_stderr(&output.stderr))
}

pub(crate) fn run_switch(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute(git, root, &["switch", "--", branch], operation, &target)
}

pub(crate) fn run_switch_create(
    git: &GitCli,
    root: &Path,
    name: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute(git, root, &["switch", "-c", name], operation, &target)
}

pub(crate) fn run_merge(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let target_ref = format!("refs/heads/{branch}");
    execute(
        git,
        root,
        &["merge", "--no-edit", "--", target_ref.as_str()],
        operation,
        &target,
    )
}

pub(crate) fn run_merge_abort(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute(git, root, &["merge", "--abort"], operation, &target)
}

pub(crate) fn run_delete(
    git: &GitCli,
    root: &Path,
    branch: &str,
    force: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let flag = if force { "-D" } else { "-d" };
    execute(
        git,
        root,
        &["branch", flag, "--", branch],
        operation,
        &target,
    )
}

/// 从 Git stderr 中解析受本地改动或未跟踪文件覆盖阻断的相对路径列表。
pub(crate) fn parse_affected_paths_from_stderr(stderr: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(stderr);
    let mut paths = Vec::new();
    let mut in_path_block = false;

    for raw_line in text.lines() {
        let line = raw_line.trim_end_matches('\r');
        let lower = line.to_ascii_lowercase();
        if is_overwrite_header(&lower) {
            in_path_block = true;
            continue;
        }
        if !in_path_block {
            continue;
        }
        if line.starts_with('\t') || line.starts_with("  ") {
            let trimmed = line.trim();
            let trimmed_lower = trimmed.to_ascii_lowercase();
            if trimmed.is_empty()
                || trimmed_lower.starts_with("please ")
                || trimmed_lower == "aborting"
            {
                in_path_block = false;
                continue;
            }
            let normalized = trimmed.trim_matches('"').replace('\\', "/");
            if !normalized.is_empty() && !paths.contains(&normalized) {
                paths.push(normalized);
            }
        } else {
            in_path_block = false;
        }
    }

    paths
}

fn is_overwrite_header(lower_line: &str) -> bool {
    lower_line.contains("would be overwritten by")
        || lower_line.contains("would be removed by")
        || lower_line.contains("local changes to the following files")
        || lower_line.contains("untracked working tree files would be overwritten")
}

pub(crate) fn parse_branch_output(stdout: &[u8]) -> Result<Vec<ParsedBranch>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    let mut branches = Vec::new();
    for raw_line in stdout.split(|&byte| byte == b'\n') {
        let line = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let fields: Vec<&[u8]> = line.split(|&byte| byte == 0).collect();
        if fields.len() != 3 {
            return Err(ParseError::new("本地分支记录字段数量不正确"));
        }
        let full_ref = decode_field(fields[0], "分支完整引用")?;
        if !full_ref.starts_with("refs/heads/") {
            return Err(ParseError::new("本地分支引用没有以 refs/heads/ 开头"));
        }
        let name = short_ref_name(&full_ref)
            .ok_or_else(|| ParseError::new("本地分支名称为空"))?
            .to_owned();
        let commit = decode_field(fields[1], "分支提交 ID")?;
        validate_oid(&commit, "分支提交 ID")?;
        let upstream_ref = decode_field(fields[2], "上游引用")?;
        let upstream = if upstream_ref.is_empty() {
            None
        } else {
            let upstream_name = short_upstream_name(&upstream_ref)
                .ok_or_else(|| ParseError::new("上游引用缺少可识别的命名空间前缀"))?;
            Some(ParsedUpstream {
                name: upstream_name.to_owned(),
                ahead_behind: None,
            })
        };
        branches.push(ParsedBranch {
            name,
            commit,
            upstream,
        });
    }
    Ok(branches)
}

/// 解析上游引用短名：标准命名空间去掉固定前缀，其他自定义命名空间去掉 `refs/` 前缀，
/// 与 Git 概览中的上游名称保持一致（如 `refs/pr/42` 显示为 `pr/42`）。
pub(crate) fn short_upstream_name(full_ref: &str) -> Option<&str> {
    short_ref_name(full_ref).or_else(|| {
        full_ref
            .strip_prefix("refs/")
            .filter(|name| !name.is_empty() && !name.starts_with('/') && !name.ends_with('/'))
    })
}

fn decode_field(bytes: &[u8], field_name: &str) -> Result<String, ParseError> {
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| ParseError::new(format!("{field_name}不是有效的 UTF-8")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oid(ch: char) -> String {
        std::iter::repeat_n(ch, 40).collect()
    }

    #[test]
    fn parses_upstream_refs_and_no_upstream() {
        let output = format!(
            "refs/heads/feature\0{}\0refs/heads/main\nrefs/heads/main\0{}\0\nrefs/heads/old\0{}\0refs/remotes/origin/old\nrefs/heads/pr\0{}\0refs/pr/42\nrefs/heads/pull\0{}\0refs/pull/1/head\n",
            oid('a'),
            oid('b'),
            oid('c'),
            oid('d'),
            oid('e')
        );
        let branches = parse_branch_output(output.as_bytes()).expect("valid branch output");
        assert_eq!(branches.len(), 5);
        assert_eq!(
            branches[0].upstream,
            Some(ParsedUpstream {
                name: "main".to_owned(),
                ahead_behind: None
            })
        );
        assert_eq!(
            branches[3].upstream,
            Some(ParsedUpstream {
                name: "pr/42".to_owned(),
                ahead_behind: None
            })
        );
        assert_eq!(
            branches[4].upstream,
            Some(ParsedUpstream {
                name: "pull/1/head".to_owned(),
                ahead_behind: None
            })
        );
        assert_eq!(branches[1].upstream, None);
        assert_eq!(
            branches[2].upstream,
            Some(ParsedUpstream {
                name: "origin/old".to_owned(),
                ahead_behind: None
            })
        );
    }

    #[test]
    fn parses_three_field_branch_output_without_track_counts() {
        let output = format!(
            "refs/heads/feature\0{}\0refs/remotes/origin/feature\nrefs/heads/main\0{}\0\n",
            oid('a'),
            oid('b')
        );
        let branches = parse_branch_output(output.as_bytes()).expect("valid 3-field branch output");
        assert_eq!(branches.len(), 2);
        assert_eq!(
            branches[0].upstream,
            Some(ParsedUpstream {
                name: "origin/feature".to_owned(),
                ahead_behind: None
            })
        );
        assert_eq!(branches[1].upstream, None);
    }

    #[test]
    fn empty_output_means_no_local_branches() {
        assert_eq!(parse_branch_output(b"").unwrap(), Vec::new());
    }

    #[test]
    fn rejects_malformed_branch_records() {
        assert!(parse_branch_output(b"refs/heads/main\0bad\0\0\n").is_err());
        assert!(parse_branch_output(b"refs/tags/x\0\0\n").is_err());
        assert!(parse_branch_output(
            format!("refs/heads/main\0{}\0\0ahead 1\n", oid('a')).as_bytes()
        )
        .is_err());
        assert!(
            parse_branch_output(format!("refs/heads/\0{}\0\0\n", oid('a')).as_bytes()).is_err()
        );
        assert!(parse_branch_output(
            format!("refs/heads/foo\0{}\0refs/\0\n", oid('a')).as_bytes()
        )
        .is_err());
    }

    #[test]
    fn parses_affected_paths_from_overwrite_stderr() {
        let stderr = b"error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/app/state.ts\n\tsrc/features/Diff.tsx\nPlease commit your changes or stash them before you switch branches.\nerror: The following untracked working tree files would be overwritten by checkout:\n\tnew-file.txt\nPlease move or remove them before you switch branches.\nAborting\n";
        assert_eq!(
            parse_affected_paths_from_stderr(stderr),
            vec![
                "src/app/state.ts".to_owned(),
                "src/features/Diff.tsx".to_owned(),
                "new-file.txt".to_owned(),
            ]
        );
    }
}
