use std::collections::BTreeSet;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};

pub(crate) fn invalid_request(
    operation: &'static str,
    target: impl Into<String>,
    reason: impl Into<String>,
    next_step: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        target,
        reason,
        next_step,
    )
}

pub(crate) fn version_changed(
    operation: &'static str,
    root: &Path,
    detail: impl Into<String>,
    affected_paths: BTreeSet<String>,
) -> CoreError {
    let paths: Vec<String> = affected_paths.into_iter().collect();
    let detail = detail.into();
    let reason = if paths.is_empty() {
        detail
    } else {
        format!("{detail}；受影响的路径：{}", paths.join("、"))
    };
    CoreError::new(
        ErrorKind::VersionChanged,
        operation,
        root.display().to_string(),
        reason,
        "刷新工作树和文件列表后重新生成提交预览并确认；不会自动重试",
    )
    .with_paths(paths)
}

pub(crate) fn commit_result_unknown(
    operation: &'static str,
    _root: &Path,
    expected_branch: &str,
    expected_head: Option<&str>,
    detail: impl Into<String>,
    paths: Vec<String>,
) -> CoreError {
    let head = expected_head.unwrap_or("(尚无提交)");
    let target = format!("{expected_branch}@{head}");
    CoreError::new(
        ErrorKind::CommitResultUnknown,
        operation,
        target,
        format!(
            "{}；原目标分支 {expected_branch}，预期父提交 {head}。无法确定提交是否已创建，请重新读取本地历史和暂存区核对，不能将 HEAD 变化直接认定为本次提交成功",
            detail.into()
        ),
        "重新读取本地历史、暂存区和工作区状态并核对原目标；不要自动重试或删除锁文件",
    )
    .with_paths(paths)
}

pub(crate) fn append_paths_to_error(mut error: CoreError, paths: Vec<String>) -> CoreError {
    error = error.extend_paths(paths);
    error
}
