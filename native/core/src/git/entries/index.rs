use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::error::CoreError;

use super::super::executor::GitCli;
use super::super::{invalid_output, run_in_worktree};
use super::parse::{
    chunk_paths_by_bytes, decode_path, deduplicate_paths, is_descendant_of_requested,
    split_nul_records, validate_mode_or_oid, MAX_PATHSPEC_CHUNK_BYTES,
};
use super::{GitFileEntry, GitIndexEntry};

const INTENT_TO_ADD_FLAG: u64 = 0x2000_0000;

pub(crate) fn read_index_entries(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, GitFileEntry>, CoreError> {
    if paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let unique_paths = deduplicate_paths(paths);
    let mut entries = BTreeMap::new();
    for chunk in chunk_paths_by_bytes(&unique_paths, MAX_PATHSPEC_CHUNK_BYTES) {
        let mut args = vec![
            "--no-optional-locks",
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "-z",
            "--",
        ];
        args.extend(chunk.iter().copied());
        let output = run_in_worktree(git, root, &args, operation)?;
        let requested: HashSet<&str> = chunk.iter().copied().collect();
        for record in split_nul_records(&output.stdout, operation, &target)? {
            let (entry, path) = parse_stage_record(record, operation, &target)?;
            if !requested.contains(path.as_str()) {
                if is_descendant_of_requested(&path, &requested) {
                    continue;
                }
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 返回了未请求的索引路径：{path}"),
                ));
            }
            if entries.insert(path.clone(), entry).is_some() {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 索引输出包含重复路径：{path}"),
                ));
            }
        }
    }
    Ok(entries)
}

pub(crate) fn read_index_entries_with_flags(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, GitIndexEntry>, CoreError> {
    if paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let unique_paths = deduplicate_paths(paths);
    let mut entries = BTreeMap::new();
    for chunk in chunk_paths_by_bytes(&unique_paths, MAX_PATHSPEC_CHUNK_BYTES) {
        let mut args = vec![
            "--no-optional-locks",
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "--debug",
            "-z",
            "--",
        ];
        args.extend(chunk.iter().copied());
        let output = run_in_worktree(git, root, &args, operation)?;
        let chunk_entries =
            parse_index_entries_with_flags(&output.stdout, &chunk, operation, &target)?;
        for (path, entry) in chunk_entries {
            if entries.insert(path.clone(), entry).is_some() {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 索引输出包含重复路径：{path}"),
                ));
            }
        }
    }
    Ok(entries)
}

/// 单次读取整个索引以检测任意路径上的未合并条目，同时只保留请求路径的 stage-0 条目。
/// 用于提交校验：既能保留“整个工作树存在冲突时只读”的语义，又避免为少量目标路径读取全仓状态。
pub(crate) fn read_index_entries_and_unmerged(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<(BTreeMap<String, GitFileEntry>, bool), CoreError> {
    let target = root.display().to_string();
    let requested: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let output = run_in_worktree(
        git,
        root,
        &["--no-optional-locks", "ls-files", "--stage", "-z"],
        operation,
    )?;
    let mut entries = BTreeMap::new();
    let mut has_unmerged = false;
    for record in split_nul_records(&output.stdout, operation, &target)? {
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(|| invalid_output(operation, &target, "索引条目缺少路径分隔符"))?;
        let header = std::str::from_utf8(&record[..tab])
            .map_err(|_| invalid_output(operation, &target, "索引条目头不是有效的 UTF-8"))?;
        let path = decode_path(&record[tab + 1..], operation, &target)?;
        let mut fields = header.split(' ');
        let (Some(mode), Some(object_id), Some(stage), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(invalid_output(operation, &target, "索引条目字段数量无效"));
        };
        validate_mode_or_oid(mode, object_id, operation, &target)?;
        if stage != "0" {
            has_unmerged = true;
            continue;
        }
        if requested.contains(path.as_str())
            && entries
                .insert(
                    path.clone(),
                    GitFileEntry {
                        mode: mode.to_owned(),
                        object_id: object_id.to_owned(),
                    },
                )
                .is_some()
        {
            return Err(invalid_output(
                operation,
                &target,
                format!("Git 索引输出包含重复路径：{path}"),
            ));
        }
    }
    Ok((entries, has_unmerged))
}

pub(super) fn parse_stage_record(
    record: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<(GitFileEntry, String), CoreError> {
    let tab = record
        .iter()
        .position(|byte| *byte == b'\t')
        .ok_or_else(|| invalid_output(operation, target, "索引条目缺少路径分隔符"))?;
    let header = std::str::from_utf8(&record[..tab])
        .map_err(|_| invalid_output(operation, target, "索引条目头不是有效的 UTF-8"))?;
    let path = decode_path(&record[tab + 1..], operation, target)?;
    let mut fields = header.split(' ');
    let (Some(mode), Some(object_id), Some(stage), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return Err(invalid_output(operation, target, "索引条目字段数量无效"));
    };
    validate_mode_or_oid(mode, object_id, operation, target)?;
    if stage != "0" {
        return Err(invalid_output(
            operation,
            target,
            format!("索引路径 {path} 仍处于未合并阶段 {stage}"),
        ));
    }
    Ok((
        GitFileEntry {
            mode: mode.to_owned(),
            object_id: object_id.to_owned(),
        },
        path,
    ))
}

pub(super) fn parse_index_entries_with_flags(
    bytes: &[u8],
    requested: &[&str],
    operation: &'static str,
    target: &str,
) -> Result<BTreeMap<String, GitIndexEntry>, CoreError> {
    if bytes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let requested_set: HashSet<&str> = requested.iter().copied().collect();
    let mut entries = BTreeMap::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        let nul_rel = bytes[cursor..]
            .iter()
            .position(|byte| *byte == 0)
            .ok_or_else(|| invalid_output(operation, target, "索引条目缺少 NUL 分隔"))?;
        let (entry, path) =
            parse_stage_record(&bytes[cursor..cursor + nul_rel], operation, target)?;
        cursor += nul_rel + 1;

        let mut flags_hex: Option<&str> = None;
        while cursor < bytes.len() && bytes[cursor..].starts_with(b"  ") {
            let line_slice = match bytes[cursor..].iter().position(|byte| *byte == b'\n') {
                Some(nl) => {
                    let end = cursor + nl;
                    let slice = &bytes[cursor..end];
                    cursor = end + 1;
                    slice
                }
                None => {
                    let slice = &bytes[cursor..];
                    cursor = bytes.len();
                    slice
                }
            };
            let line = std::str::from_utf8(line_slice)
                .map_err(|_| invalid_output(operation, target, "索引调试输出不是有效的 UTF-8"))?;
            let line = line.strip_suffix('\r').unwrap_or(line);
            if let Some(value) = line
                .split("flags:")
                .nth(1)
                .and_then(|rest| rest.split_whitespace().next())
            {
                flags_hex = Some(value);
            }
        }
        let flags_str = flags_hex
            .ok_or_else(|| invalid_output(operation, target, "索引调试输出缺少 flags 字段"))?;
        let flags = u64::from_str_radix(flags_str, 16)
            .map_err(|_| invalid_output(operation, target, "索引 flags 字段格式无效"))?;

        if !requested_set.contains(path.as_str()) {
            if is_descendant_of_requested(&path, &requested_set) {
                continue;
            }
            return Err(invalid_output(
                operation,
                target,
                format!("Git 返回了未请求的索引路径：{path}"),
            ));
        }
        if entries
            .insert(
                path.clone(),
                GitIndexEntry {
                    entry,
                    intent_to_add: flags & INTENT_TO_ADD_FLAG != 0,
                },
            )
            .is_some()
        {
            return Err(invalid_output(
                operation,
                target,
                format!("Git 索引输出包含重复路径：{path}"),
            ));
        }
    }
    Ok(entries)
}
