use std::collections::{BTreeSet, HashSet};

use crate::error::CoreError;

use super::super::invalid_output;
use super::super::status::validate_oid;

pub(super) const MAX_PATHSPEC_CHUNK_BYTES: usize = 16 * 1024;

pub(super) fn split_nul_records<'a>(
    bytes: &'a [u8],
    operation: &'static str,
    target: &str,
) -> Result<Vec<&'a [u8]>, CoreError> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.ends_with(b"\0") {
        return Err(invalid_output(
            operation,
            target,
            "Git 输出缺少结尾的 NUL，可能被截断",
        ));
    }
    let records: Vec<&[u8]> = bytes[..bytes.len() - 1].split(|byte| *byte == 0).collect();
    if records.iter().any(|record| record.is_empty()) {
        return Err(invalid_output(
            operation,
            target,
            "Git 输出包含空的 NUL 分隔记录",
        ));
    }
    Ok(records)
}

pub(super) fn validate_mode_or_oid(
    mode: &str,
    object_id: &str,
    operation: &'static str,
    target: &str,
) -> Result<(), CoreError> {
    if mode.len() != 6 || !mode.bytes().all(|byte| (b'0'..=b'7').contains(&byte)) {
        return Err(invalid_output(operation, target, "文件模式格式无效"));
    }
    validate_oid(object_id, "对象 ID")
        .map_err(|error| invalid_output(operation, target, error.message))
}

pub(super) fn decode_path(
    bytes: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<String, CoreError> {
    if bytes.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空路径"));
    }
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| invalid_output(operation, target, "Git 返回的路径不是有效的 UTF-8"))
}

pub(super) fn decode_line(
    bytes: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 输出不是有效的 UTF-8"))?;
    let text = text.strip_suffix('\n').unwrap_or(text);
    let text = text.strip_suffix('\r').unwrap_or(text);
    if text.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空输出"));
    }
    Ok(text.to_owned())
}

/// 判断 `path` 是否位于任一请求路径之下（例如请求 `dir` 时 Git 返回 `dir/child`）。
pub(super) fn is_descendant_of_requested(path: &str, requested: &HashSet<&str>) -> bool {
    let mut cursor = path;
    while let Some((parent, _)) = cursor.rsplit_once('/') {
        if requested.contains(parent) {
            return true;
        }
        cursor = parent;
    }
    false
}

pub(super) fn deduplicate_paths(paths: &[String]) -> Vec<&str> {
    let mut seen = BTreeSet::new();
    let mut unique = Vec::with_capacity(paths.len());
    for path in paths {
        if seen.insert(path.as_str()) {
            unique.push(path.as_str());
        }
    }
    unique
}

pub(super) fn chunk_paths_by_bytes<'a>(
    paths: &[&'a str],
    max_chunk_bytes: usize,
) -> Vec<Vec<&'a str>> {
    let mut chunks = Vec::new();
    let mut current = Vec::new();
    let mut current_bytes = 0usize;
    for &path in paths {
        let cost = path.len().saturating_add(1);
        if !current.is_empty() && current_bytes.saturating_add(cost) >= max_chunk_bytes {
            chunks.push(current);
            current = Vec::new();
            current_bytes = 0;
        }
        current.push(path);
        current_bytes = current_bytes.saturating_add(cost);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}
