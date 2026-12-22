use std::path::Path;

use super::executor::GitCli;
use super::execute;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParsedOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

impl ParsedOperation {
    pub(crate) fn display_name(self) -> &'static str {
        match self {
            ParsedOperation::Merge => "合并 (Merge)",
            ParsedOperation::Rebase => "变基 (Rebase)",
            ParsedOperation::CherryPick => "挑选提交 (Cherry-pick)",
            ParsedOperation::Revert => "回退提交 (Revert)",
        }
    }
}

/// 按 Git 元数据目录中的标记文件识别进行中的操作；在 reftable 后端仓库中补充查询伪引用。
pub(crate) fn detect_operation(
    git: &GitCli,
    root: &Path,
    git_dir: &Path,
) -> Option<ParsedOperation> {
    if git_dir.join("MERGE_HEAD").is_file() {
        return Some(ParsedOperation::Merge);
    }
    if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        return Some(ParsedOperation::Rebase);
    }
    if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        return Some(ParsedOperation::CherryPick);
    }
    if git_dir.join("REVERT_HEAD").is_file() {
        return Some(ParsedOperation::Revert);
    }
    if git_dir.join("reftable").join("tables.list").is_file() {
        return detect_reftable_operation(git, root);
    }
    None
}

fn detect_reftable_operation(git: &GitCli, root: &Path) -> Option<ParsedOperation> {
    let target = root.display().to_string();
    for (ref_name, op) in [
        ("MERGE_HEAD", ParsedOperation::Merge),
        ("CHERRY_PICK_HEAD", ParsedOperation::CherryPick),
        ("REVERT_HEAD", ParsedOperation::Revert),
    ] {
        let Ok(output) = execute(
            git,
            root,
            &["--no-optional-locks", "rev-parse", "--verify", "--quiet", ref_name],
            "识别进行中的 Git 操作",
            &target,
        ) else {
            continue;
        };
        if output.success && !output.stdout.is_empty() {
            return Some(op);
        }
    }
    None
}
