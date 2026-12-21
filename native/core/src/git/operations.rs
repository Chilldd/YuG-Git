use std::path::Path;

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

/// 按 Git 元数据目录中的标记文件识别进行中的操作。
pub(crate) fn detect_operation(git_dir: &Path) -> Option<ParsedOperation> {
    if git_dir.join("MERGE_HEAD").is_file() {
        Some(ParsedOperation::Merge)
    } else if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        Some(ParsedOperation::Rebase)
    } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        Some(ParsedOperation::CherryPick)
    } else if git_dir.join("REVERT_HEAD").is_file() {
        Some(ParsedOperation::Revert)
    } else {
        None
    }
}
