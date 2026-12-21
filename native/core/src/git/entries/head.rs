use std::fs;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::super::executor::GitCli;
use super::super::status::validate_oid;
use super::super::{execute, invalid_output};
use super::parse::decode_line;

pub(crate) fn read_symbolic_branch_in_git_dir(
    git: &GitCli,
    root: &Path,
    git_dir: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    if let Ok(content) = fs::read_to_string(git_dir.join("HEAD")) {
        let trimmed = content.trim_end_matches(['\r', '\n']);
        if let Some(target_ref) = trimmed.strip_prefix("ref:") {
            let target_ref = target_ref.trim();
            if let Some(branch) = target_ref.strip_prefix("refs/heads/") {
                if !branch.is_empty() && branch != ".invalid" {
                    return Ok(Some(branch.to_owned()));
                }
            }
        } else if validate_oid(trimmed, "HEAD").is_ok() {
            return Ok(None);
        }
    }
    read_symbolic_branch(git, root, operation)
}

pub(crate) fn read_symbolic_branch(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"],
        operation,
        &target,
    )?;
    if output.success {
        let reference = decode_line(&output.stdout, operation, &target)?;
        return reference
            .strip_prefix("refs/heads/")
            .filter(|name| !name.is_empty())
            .map(|name| Some(name.to_owned()))
            .ok_or_else(|| invalid_output(operation, &target, "HEAD 指向了无效的分支引用"));
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取当前分支失败（{}）", output.exit_description()),
        "确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

/// 单次读取当前 HEAD 的提交 ID 及全部父提交 ID（不读取 `.git/index`）。
pub(crate) fn read_head_commit_and_parents(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(String, Vec<String>), CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-list",
            "--parents",
            "-n",
            "1",
            "HEAD",
        ],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取新 HEAD 及父提交失败（{}）", output.exit_description()),
            "确认仓库对象完整后重新读取历史和暂存区",
        )
        .with_stderr(&output.stderr));
    }
    parse_rev_list_parents_line(&output.stdout, operation, &target)
}

pub(super) fn parse_rev_list_parents_line(
    stdout: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<(String, Vec<String>), CoreError> {
    let line = decode_line(stdout, operation, target)?;
    let mut parts = line.split_whitespace();
    let Some(commit_id) = parts.next() else {
        return Err(invalid_output(
            operation,
            target,
            "Git 返回了空的 HEAD 提交记录",
        ));
    };
    validate_oid(commit_id, "HEAD 提交 ID")
        .map_err(|error| invalid_output(operation, target, error.message))?;
    let mut parents = Vec::new();
    for parent in parts {
        validate_oid(parent, "父提交 ID")
            .map_err(|error| invalid_output(operation, target, error.message))?;
        parents.push(parent.to_owned());
    }
    Ok((commit_id.to_owned(), parents))
}

pub(crate) fn read_commit_parents(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<Vec<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "cat-file", "commit", commit_id],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取新提交元数据失败（{}）", output.exit_description()),
            "确认仓库对象完整后重新读取历史和暂存区",
        )
        .with_stderr(&output.stderr));
    }
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "提交对象不是有效的 UTF-8"))?;
    let mut parents = Vec::new();
    for line in text.lines() {
        if line.is_empty() {
            break;
        }
        if let Some(parent) = line.strip_prefix("parent ") {
            validate_oid(parent, "父提交 ID")
                .map_err(|error| invalid_output(operation, &target, error.message))?;
            parents.push(parent.to_owned());
        }
    }
    Ok(parents)
}
