use std::path::Path;

use crate::error::CoreError;

use super::executor::GitCli;
use super::status::{validate_oid, ParseError, ParsedUpstream};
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
        let text = std::str::from_utf8(&output.stdout)
            .map_err(|_| invalid_output(operation, &target, "分支提交 ID 不是有效的 UTF-8"))?;
        let oid = text.trim();
        validate_oid(oid, "分支提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        return Ok(Some(oid.to_owned()));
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
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "FETCH_HEAD 提交 ID 不是有效的 UTF-8"))?;
    let oid = text.trim();
    validate_oid(oid, "FETCH_HEAD 提交 ID")
        .map_err(|error| invalid_output(operation, &target, error.message))?;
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

pub(crate) fn read_branch_config(
    git: &GitCli,
    root: &Path,
    key: &str,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "config", "--get", key],
        operation,
        &target,
    )?;
    if output.success {
        let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        return Ok(if value.is_empty() { None } else { Some(value) });
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(crate::error::CoreError::new(
        crate::error::ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取分支配置 {key} 失败（{}）", output.exit_description()),
        "确认仓库配置正常后重试",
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
        if fields.len() != 3 && fields.len() != 4 {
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
        let track = if fields.len() == 4 {
            Some(decode_field(fields[3], "上游跟踪状态")?)
        } else {
            None
        };

        let upstream = if upstream_ref.is_empty() {
            if track.as_deref().is_some_and(|value| !value.is_empty()) {
                return Err(ParseError::new("没有上游名称但存在跟踪状态"));
            }
            None
        } else {
            let upstream_name = short_ref_name(&upstream_ref)
                .ok_or_else(|| ParseError::new("上游引用缺少可识别的命名空间前缀"))?;
            let ahead_behind = match track.as_deref() {
                Some(track_text) => parse_track(track_text)?,
                None => None,
            };
            Some(ParsedUpstream {
                name: upstream_name.to_owned(),
                ahead_behind,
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

fn decode_field(bytes: &[u8], field_name: &str) -> Result<String, ParseError> {
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| ParseError::new(format!("{field_name}不是有效的 UTF-8")))
}

fn parse_track(track: &str) -> Result<Option<(u32, u32)>, ParseError> {
    if track.is_empty() {
        return Ok(Some((0, 0)));
    }
    if track == "gone" {
        return Ok(None);
    }
    let mut ahead: Option<u32> = None;
    let mut behind: Option<u32> = None;
    for part in track.split(',') {
        let mut words = part.split_whitespace();
        let direction = words.next();
        let count = words.next();
        if words.next().is_some() {
            return Err(ParseError::new("上游跟踪状态包含多余字段"));
        }
        let count = count
            .ok_or_else(|| ParseError::new("上游跟踪状态缺少数量"))?
            .parse::<u32>()
            .map_err(|_| ParseError::new("上游跟踪状态数量无效"))?;
        match direction {
            Some("ahead") => {
                if ahead.replace(count).is_some() {
                    return Err(ParseError::new("上游跟踪状态重复出现 ahead"));
                }
            }
            Some("behind") => {
                if behind.replace(count).is_some() {
                    return Err(ParseError::new("上游跟踪状态重复出现 behind"));
                }
            }
            _ => return Err(ParseError::new("无法识别的上游跟踪状态")),
        }
    }
    if ahead.is_none() && behind.is_none() {
        return Err(ParseError::new("上游跟踪状态为空记录"));
    }
    Ok(Some((ahead.unwrap_or(0), behind.unwrap_or(0))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oid(ch: char) -> String {
        std::iter::repeat_n(ch, 40).collect()
    }

    #[test]
    fn parses_upstream_states_and_no_upstream() {
        let output = format!(
            "refs/heads/feature\0{}\0refs/heads/main\0ahead 2, behind 1\nrefs/heads/main\0{}\0\0\nrefs/heads/old\0{}\0refs/remotes/origin/old\0gone\n",
            oid('a'),
            oid('b'),
            oid('c')
        );
        let branches = parse_branch_output(output.as_bytes()).expect("valid branch output");
        assert_eq!(branches.len(), 3);
        assert_eq!(
            branches[0].upstream,
            Some(ParsedUpstream {
                name: "main".to_owned(),
                ahead_behind: Some((2, 1))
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
            format!("refs/heads/main\0{}\0\0garbage\n", oid('a')).as_bytes()
        )
        .is_err());
        assert!(
            parse_branch_output(format!("refs/heads/\0{}\0\0\n", oid('a')).as_bytes()).is_err()
        );
        assert!(parse_branch_output(
            format!("refs/heads/foo\0{}\0refs/unknown/foo\0\n", oid('a')).as_bytes()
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
