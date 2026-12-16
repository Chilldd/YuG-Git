use std::collections::BTreeMap;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::status::validate_oid;
use super::{execute, invalid_output, run_in_worktree};

const INTENT_TO_ADD_FLAG: u64 = 0x2000_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitFileEntry {
    pub mode: String,
    pub object_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitIndexEntry {
    pub entry: GitFileEntry,
    pub intent_to_add: bool,
}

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
    let mut args = vec![
        "--no-optional-locks",
        "--literal-pathspecs",
        "ls-files",
        "--stage",
        "-z",
        "--",
    ];
    args.extend(paths.iter().map(String::as_str));
    let output = run_in_worktree(git, root, &args, operation)?;
    let mut entries = BTreeMap::new();
    for record in split_nul_records(&output.stdout, operation, &target)? {
        let (entry, path) = parse_stage_record(record, operation, &target)?;
        if !paths.iter().any(|requested| requested == &path) {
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
    Ok(entries)
}

pub(crate) fn read_index_entry_with_flags(
    git: &GitCli,
    root: &Path,
    path: &str,
    operation: &'static str,
) -> Result<Option<GitIndexEntry>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "--debug",
            "-z",
            "--",
            path,
        ],
        operation,
    )?;
    if output.stdout.is_empty() {
        return Ok(None);
    }
    let nul = output
        .stdout
        .iter()
        .position(|byte| *byte == 0)
        .ok_or_else(|| invalid_output(operation, &target, "索引条目缺少 NUL 分隔"))?;
    let (entry, record_path) = parse_stage_record(&output.stdout[..nul], operation, &target)?;
    if record_path != path {
        return Err(invalid_output(
            operation,
            &target,
            format!("Git 返回了未请求的索引路径：{record_path}"),
        ));
    }
    let debug_text = std::str::from_utf8(&output.stdout[nul + 1..])
        .map_err(|_| invalid_output(operation, &target, "索引调试输出不是有效的 UTF-8"))?;
    let flags = debug_text
        .lines()
        .rev()
        .find_map(|line| line.split("flags:").nth(1))
        .and_then(|value| value.split_whitespace().next())
        .ok_or_else(|| invalid_output(operation, &target, "索引调试输出缺少 flags 字段"))?;
    let flags = u64::from_str_radix(flags, 16)
        .map_err(|_| invalid_output(operation, &target, "索引 flags 字段格式无效"))?;
    Ok(Some(GitIndexEntry {
        entry,
        intent_to_add: flags & INTENT_TO_ADD_FLAG != 0,
    }))
}

pub(crate) fn read_tree_entries(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, GitFileEntry>, CoreError> {
    if paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let mut args = vec![
        "--no-optional-locks",
        "--literal-pathspecs",
        "ls-tree",
        "-r",
        "-z",
        commit_id,
        "--",
    ];
    args.extend(paths.iter().map(String::as_str));
    let output = run_in_worktree(git, root, &args, operation)?;
    let mut entries = BTreeMap::new();
    for record in split_nul_records(&output.stdout, operation, &target)? {
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(|| invalid_output(operation, &target, "树条目缺少路径分隔符"))?;
        let header = std::str::from_utf8(&record[..tab])
            .map_err(|_| invalid_output(operation, &target, "树条目头不是有效的 UTF-8"))?;
        let path = decode_path(&record[tab + 1..], operation, &target)?;
        let mut fields = header.split(' ');
        let (Some(mode), Some(_kind), Some(object_id), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(invalid_output(operation, &target, "树条目字段数量无效"));
        };
        validate_mode_or_oid(mode, object_id, operation, &target)?;
        if !paths.iter().any(|requested| requested == &path) {
            return Err(invalid_output(
                operation,
                &target,
                format!("Git 返回了未请求的树路径：{path}"),
            ));
        }
        if entries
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
                format!("Git 树输出包含重复路径：{path}"),
            ));
        }
    }
    Ok(entries)
}

pub(crate) fn hash_worktree_content(
    git: &GitCli,
    root: &Path,
    relative_path: &str,
    operation: &'static str,
) -> Result<String, CoreError> {
    let target = root.display().to_string();
    let path_option = format!("--path={relative_path}");
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "hash-object",
            path_option.as_str(),
            "--",
            relative_path,
        ],
        operation,
    )?;
    let text = decode_line(&output.stdout, operation, &target)?;
    validate_oid(&text, "工作区内容摘要")
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    Ok(text)
}

pub(crate) fn read_full_tree(
    git: &GitCli,
    root: &Path,
    commit_oid: &str,
    operation: &'static str,
) -> Result<BTreeMap<String, GitFileEntry>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "--literal-pathspecs",
            "ls-tree",
            "-r",
            "-z",
            commit_oid,
        ],
        operation,
    )?;
    let mut entries = BTreeMap::new();
    for record in split_nul_records(&output.stdout, operation, &target)? {
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(|| invalid_output(operation, &target, "树条目缺少路径分隔符"))?;
        let header = std::str::from_utf8(&record[..tab])
            .map_err(|_| invalid_output(operation, &target, "树条目头不是有效的 UTF-8"))?;
        let path = decode_path(&record[tab + 1..], operation, &target)?;
        let mut fields = header.split(' ');
        let (Some(mode), Some(_kind), Some(object_id), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(invalid_output(operation, &target, "树条目字段数量无效"));
        };
        validate_mode_or_oid(mode, object_id, operation, &target)?;
        if entries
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
                format!("Git 树输出包含重复路径：{path}"),
            ));
        }
    }
    Ok(entries)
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

fn split_nul_records<'a>(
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

fn parse_stage_record(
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

fn validate_mode_or_oid(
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

fn decode_path(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    if bytes.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空路径"));
    }
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| invalid_output(operation, target, "Git 返回的路径不是有效的 UTF-8"))
}

fn decode_line(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 输出不是有效的 UTF-8"))?;
    let text = text.strip_suffix('\n').unwrap_or(text);
    let text = text.strip_suffix('\r').unwrap_or(text);
    if text.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空输出"));
    }
    Ok(text.to_owned())
}
