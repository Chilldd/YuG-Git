use std::fs;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::{run_in_worktree_with_input, status, worktree, GitCli};
use crate::git::status::{ParsedCode, ParsedFileState, ParsedHead};
use crate::git::worktree::WorktreeContext;
use crate::paths::{canonicalize_existing, path_is_within, validate_git_relative_path};

use super::model::{DiffComparison, DiffContent, DIFF_LARGE_LIMIT_BYTES};

const OPERATION: &str = "撤销代码块";
fn invalid(path: &str, reason: &str) -> CoreError {
    CoreError::new(ErrorKind::InvalidRequest, OPERATION, path, reason, "请重新读取差异或在编辑器中处理")
}
fn changed(path: &str) -> CoreError {
    CoreError::new(ErrorKind::VersionChanged, OPERATION, path, "工作区、分支或差异已变化，未撤销代码块", "重新读取差异并确认后重试")
}

/// 只接受 Git 重新生成的单文件、普通模式、默认上下文文本补丁；保留原始换行和 hunk 计数。
fn select_hunk(patch: &str, path: &str, index: usize) -> Option<String> {
    // 不接受可能导致 Git 路径引号解释或非标准前缀的头部。
    if path.chars().any(|c| c.is_control() || c == '"' || c == '\\') { return None; }
    let lines: Vec<&str> = patch.split_inclusive('\n').collect();
    if lines.len() < 5 || !patch.ends_with('\n') { return None; }
    let header = format!("diff --git a/{path} b/{path}");
    let old = format!("--- a/{path}");
    let new = format!("+++ b/{path}");
    if lines[0].strip_suffix('\n')? != header ||
        !lines[1].starts_with("index ") ||
        !matches!(lines[1].trim_end().split_ascii_whitespace().last(), Some("100644" | "100755")) ||
        lines[2].strip_suffix('\n')?.trim_end_matches('\t') != old ||
        lines[3].strip_suffix('\n')?.trim_end_matches('\t') != new {
        return None;
    }
    let mut starts = Vec::new();
    for (i, line) in lines.iter().enumerate().skip(4) {
        if line.starts_with("@@ ") { starts.push(i); }
        else if !matches!(line.as_bytes().first(), Some(b' ' | b'+' | b'-' | b'\\')) {
            return None;
        }
    }
    if starts.first() != Some(&4) { return None; }
    let start = *starts.get(index)?;
    let end = starts.get(index + 1).copied().unwrap_or(lines.len());
    // 无上下文的补丁不用于破坏性操作；Git apply 默认仍要求完整上下文匹配。
    if !lines[start + 1..end].iter().any(|line| line.starts_with(' ')) { return None; }
    let mut out = lines[..4].concat();
    out.push_str(&lines[start..end].concat());
    Some(out)
}

fn verify_target(git: &GitCli, root: &Path, path: &str, branch: &str, head: &str) -> Result<WorktreeContext, CoreError> {
    let ctx = worktree::validate_write_preflight(git, root, OPERATION, path,
        "请先完成或中止当前 Git 操作", |_| {
            validate_git_relative_path(path).map_err(|_| invalid(path, "文件路径无效"))?;
            if path.split('/').any(|p| p.eq_ignore_ascii_case(".git")) { return Err(invalid(path, "不能撤销 Git 元数据")); }
            Ok(())
        })?;
    let state = status::read_status_for_path(git, &ctx.root, path, OPERATION)?;
    if !matches!(&state.head, ParsedHead::Branch { name, commit, .. } if name == branch && commit == head) {
        return Err(changed(path));
    }
    let file = state.files.iter().find(|f| f.path == path).ok_or_else(|| changed(path))?;
    if state.files.len() != 1 || file.submodule || file.original_path.is_some() ||
        !matches!(file.state, ParsedFileState::Changed { index: ParsedCode::Unchanged, worktree: ParsedCode::Modified }) {
        return Err(invalid(path, "仅支持未暂存的普通文本文件修改"));
    }
    let mut target = ctx.root.clone();
    let mut parts = path.split('/').peekable();
    while let Some(segment) = parts.next() {
        target.push(segment);
        let metadata = fs::symlink_metadata(&target).map_err(|_| changed(path))?;
        let ty = metadata.file_type();
        if ty.is_symlink() || (parts.peek().is_some() && !ty.is_dir()) || (parts.peek().is_none() && !ty.is_file()) {
            return Err(invalid(path, "文件或父目录类型不支持安全撤销"));
        }
    }
    let canonical = canonicalize_existing(&target).map_err(|_| changed(path))?;
    if !path_is_within(&ctx.root, &canonical) || path_is_within(&ctx.git_dir, &canonical) || path_is_within(&ctx.git_common_dir, &canonical) {
        return Err(invalid(path, "目标超出工作树范围"));
    }
    Ok(ctx)
}

fn verify_patch(git: &GitCli, root: &Path, path: &str, expected: &str, large: bool) -> Result<(), CoreError> {
    let latest = super::diff::read_file_diff_uncached(git, root, path, DiffComparison::HeadToWorktree, false, large)?;
    match latest.content {
        DiffContent::Text { patch, truncated: false } if patch == expected => Ok(()),
        _ => Err(changed(path)),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn discard_hunk(
    git: &GitCli, root: &Path, path: &str, branch: &str, head: &str,
    expected: &str, index: usize, large: bool,
) -> Result<(String, WorktreeContext), CoreError> {
    if expected.len() > DIFF_LARGE_LIMIT_BYTES { return Err(invalid(path, "补丁超过安全上限")); }
    let ctx = verify_target(git, root, path, branch, head)?;
    verify_patch(git, &ctx.root, path, expected, large)?;
    // 补丁必须与后端重新读取的 Git 输出一致，禁止直接执行前端任意传入的补丁。
    let selected = select_hunk(expected, path, index).ok_or_else(|| invalid(path, "无法安全识别此代码块"))?;
    let args = ["-c", "apply.ignoreWhitespace=no", "--no-optional-locks", "apply",
        "--reverse", "--whitespace=nowarn", "--check", "-"];
    run_in_worktree_with_input(git, &ctx.root, &args, selected.as_bytes(), OPERATION)?;
    // 检查之后再次复核完整补丁及分支，缩小外部编辑器/Agent 并发修改的时间窗口。
    verify_target(git, &ctx.root, path, branch, head)?;
    verify_patch(git, &ctx.root, path, expected, large)?;
    run_in_worktree_with_input(git, &ctx.root, &[
        "-c", "apply.ignoreWhitespace=no", "--no-optional-locks", "apply",
        "--reverse", "--whitespace=nowarn", "-"
    ], selected.as_bytes(), OPERATION)?;
    Ok((path.to_owned(), ctx))
}

#[cfg(test)]
mod tests {
    use super::*;
    const PATCH: &str = "diff --git a/x b/x\nindex 1234567..2345678 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old\n+new\n context\n@@ -20,2 +20,2 @@\n context\n-other\n+changed\n";
    #[test]
    fn selects_only_one_hunk() {
        let one = select_hunk(PATCH, "x", 1).unwrap();
        assert!(one.contains("+changed"));
        assert!(!one.contains("+new"));
        assert!(select_hunk(PATCH, "x", 2).is_none());
        assert!(select_hunk(PATCH, "other", 0).is_none());
        assert!(select_hunk(&PATCH.replace("100644", "120000"), "x", 0).is_none());
        assert!(select_hunk(&PATCH.replace(" context\n", ""), "x", 0).is_none());
        assert!(select_hunk(&format!("{PATCH}diff --git a/y b/y\n"), "x", 0).is_none());
    }
}
