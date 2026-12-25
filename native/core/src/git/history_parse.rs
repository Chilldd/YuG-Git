use std::collections::{HashMap, HashSet};

use super::short_ref_name;
use super::status::{validate_oid, ParseError};

/// `git log -z --format=%H%x00%P%x00%an%x00%ae%x00%at%x00%B` 的单条提交记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedCommit {
    pub id: String,
    pub parent_ids: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParsedCommitStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedCommitFile {
    pub path: String,
    pub original_path: Option<String>,
    pub status: ParsedCommitStatus,
}

/// 指向提交的本地分支和标签；键为完整提交 ID，值为排序后的引用短名称。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct ParsedRefs {
    pub branches: HashMap<String, Vec<String>>,
    pub tags: HashMap<String, Vec<String>>,
}

const LOG_FIELD_COUNT: usize = 6;

pub(crate) fn parse_log_output(stdout: &[u8]) -> Result<Vec<ParsedCommit>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    if !stdout.ends_with(b"\0") {
        return Err(ParseError::new("提交历史输出缺少结尾的 NUL，可能被截断"));
    }
    let tokens: Vec<&[u8]> = stdout[..stdout.len() - 1]
        .split(|&byte| byte == 0)
        .collect();
    if !tokens.len().is_multiple_of(LOG_FIELD_COUNT) {
        return Err(ParseError::new("提交历史记录字段数量不正确"));
    }

    let mut commits = Vec::with_capacity(tokens.len() / LOG_FIELD_COUNT);
    for fields in tokens.chunks_exact(LOG_FIELD_COUNT) {
        let id = decode_text(fields[0], "提交 ID")?;
        validate_oid(&id, "提交 ID")?;
        let parent_text = decode_text(fields[1], "父提交 ID 列表")?;
        let parent_ids = parse_parent_ids(&parent_text)?;
        let author_name = decode_text(fields[2], "作者名称")?;
        let author_email = decode_text(fields[3], "作者邮箱")?;
        let author_time_text = decode_text(fields[4], "作者时间")?;
        let author_time = author_time_text
            .parse::<i64>()
            .map_err(|_| ParseError::new("作者时间不是有效的整数时间戳"))?;
        let message_raw = decode_text(fields[5], "提交说明")?;
        let message = message_raw.trim_end_matches(['\r', '\n']).to_owned();
        commits.push(ParsedCommit {
            id,
            parent_ids,
            author_name,
            author_email,
            author_time,
            message,
        });
    }
    Ok(commits)
}

fn parse_parent_ids(text: &str) -> Result<Vec<String>, ParseError> {
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let mut parent_ids = Vec::new();
    for part in text.split(' ') {
        validate_oid(part, "父提交 ID")?;
        parent_ids.push(part.to_owned());
    }
    Ok(parent_ids)
}

pub(crate) fn parse_refs_output(stdout: &[u8]) -> Result<ParsedRefs, ParseError> {
    let mut refs = ParsedRefs::default();
    if stdout.is_empty() {
        return Ok(refs);
    }
    for raw_line in stdout.split(|&byte| byte == b'\n') {
        let line = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let fields: Vec<&[u8]> = line.split(|&byte| byte == 0).collect();
        if fields.len() != 5 {
            return Err(ParseError::new("引用记录字段数量不正确"));
        }
        let full_ref = decode_text(fields[0], "引用全名")?;
        let short_name = short_ref_name(&full_ref)
            .ok_or_else(|| ParseError::new(format!("无法识别的引用类型：{full_ref}")))?;
        let object_type = decode_text(fields[1], "引用对象类型")?;
        let object_name = decode_text(fields[2], "引用对象 ID")?;
        validate_oid(&object_name, "引用对象 ID")?;
        let peeled_type = decode_text(fields[3], "标签剥离对象类型")?;
        let peeled_name = decode_text(fields[4], "标签剥离对象 ID")?;
        if !peeled_name.is_empty() {
            validate_oid(&peeled_name, "标签剥离对象 ID")?;
        }

        if full_ref.starts_with("refs/heads/") {
            if object_type != "commit" {
                return Err(ParseError::new("本地分支引用没有指向提交"));
            }
            refs.branches
                .entry(object_name)
                .or_default()
                .push(short_name.to_owned());
        } else if full_ref.starts_with("refs/tags/") {
            let target = match object_type.as_str() {
                "commit" => Some(object_name),
                "tag" => {
                    if peeled_type.is_empty() {
                        return Err(ParseError::new("标签记录缺少剥离后的对象类型"));
                    }
                    if peeled_type == "commit" && !peeled_name.is_empty() {
                        Some(peeled_name)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(commit_id) = target {
                refs.tags
                    .entry(commit_id)
                    .or_default()
                    .push(short_name.to_owned());
            }
        } else {
            return Err(ParseError::new(format!("无法识别的引用类型：{full_ref}")));
        }
    }
    for names in refs.branches.values_mut().chain(refs.tags.values_mut()) {
        names.sort();
    }
    Ok(refs)
}

pub(crate) fn parse_single_commit_with_name_status(
    stdout: &[u8],
) -> Result<(ParsedCommit, Vec<ParsedCommitFile>), ParseError> {
    // 格式为 6 个 NUL 终止字段（与 LOG_FORMAT 相同），随后若有改动文件，紧跟 `\n` + `-z --name-status` 输出。
    let mut nul_positions = [0usize; LOG_FIELD_COUNT];
    let mut found = 0usize;
    for (idx, &byte) in stdout.iter().enumerate() {
        if byte == 0 {
            nul_positions[found] = idx;
            found += 1;
            if found == LOG_FIELD_COUNT {
                break;
            }
        }
    }
    if found < LOG_FIELD_COUNT {
        return Err(ParseError::new("提交详情输出字段不完整，可能被截断"));
    }
    let header_end = nul_positions[LOG_FIELD_COUNT - 1] + 1;
    let mut commits = parse_log_output(&stdout[..header_end])?;
    if commits.len() != 1 {
        return Err(ParseError::new("无法解析单条提交元数据"));
    }
    let commit = commits.remove(0);
    let mut rest = &stdout[header_end..];
    if rest.is_empty() {
        return Ok((commit, Vec::new()));
    }
    if let Some(stripped) = rest.strip_prefix(b"\n") {
        rest = stripped;
    } else if let Some(stripped) = rest.strip_prefix(b"\0") {
        rest = stripped;
        if let Some(nl_stripped) = rest.strip_prefix(b"\n") {
            rest = nl_stripped;
        }
    }
    if rest.is_empty() {
        return Ok((commit, Vec::new()));
    }
    let files = parse_name_status_output(rest)?;
    Ok((commit, files))
}

pub(crate) fn parse_name_status_output(stdout: &[u8]) -> Result<Vec<ParsedCommitFile>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    if !stdout.ends_with(b"\0") {
        return Err(ParseError::new("提交改动输出缺少结尾的 NUL，可能被截断"));
    }
    let tokens: Vec<&[u8]> = stdout[..stdout.len() - 1]
        .split(|&byte| byte == 0)
        .collect();
    let mut files = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        let status_token = decode_text(tokens[index], "文件状态")?;
        index += 1;
        if status_token.is_empty() {
            return Err(ParseError::new("提交文件状态为空"));
        }
        let (status, has_two_paths) = parse_commit_status(&status_token)?;
        let first_path = take_path(&tokens, &mut index, "提交改动路径")?;
        let (path, original_path) = if has_two_paths {
            let new_path = take_path(&tokens, &mut index, "重命名或复制后的路径")?;
            (new_path, Some(first_path))
        } else {
            (first_path, None)
        };
        files.push(ParsedCommitFile {
            path,
            original_path,
            status,
        });
    }

    let mut seen = HashSet::with_capacity(files.len());
    for file in &files {
        if !seen.insert(file.path.as_str()) {
            return Err(ParseError::new(format!(
                "提交改动列表包含重复路径：{}",
                file.path
            )));
        }
    }
    Ok(files)
}

fn parse_commit_status(token: &str) -> Result<(ParsedCommitStatus, bool), ParseError> {
    let bytes = token.as_bytes();
    let status = match bytes[0] {
        b'A' if bytes.len() == 1 => (ParsedCommitStatus::Added, false),
        b'M' if bytes.len() == 1 => (ParsedCommitStatus::Modified, false),
        b'D' if bytes.len() == 1 => (ParsedCommitStatus::Deleted, false),
        b'T' if bytes.len() == 1 => (ParsedCommitStatus::TypeChanged, false),
        b'R' => {
            validate_similarity(&token[1..])?;
            (ParsedCommitStatus::Renamed, true)
        }
        b'C' => {
            validate_similarity(&token[1..])?;
            (ParsedCommitStatus::Copied, true)
        }
        _ => {
            return Err(ParseError::new(format!("无法识别的提交文件状态：{token}")));
        }
    };
    Ok(status)
}

fn validate_similarity(score: &str) -> Result<(), ParseError> {
    if score.is_empty() || !score.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ParseError::new("重命名或复制的相似度分数无效"));
    }
    let value = score
        .parse::<u8>()
        .map_err(|_| ParseError::new("重命名或复制的相似度分数无效"))?;
    if value > 100 {
        return Err(ParseError::new("重命名或复制的相似度分数超出范围"));
    }
    Ok(())
}

fn take_path(tokens: &[&[u8]], index: &mut usize, field_name: &str) -> Result<String, ParseError> {
    let token = tokens
        .get(*index)
        .ok_or_else(|| ParseError::new(format!("{field_name}缺失")))?;
    *index += 1;
    let path = decode_text(token, field_name)?;
    if path.is_empty() {
        return Err(ParseError::new(format!("{field_name}为空")));
    }
    Ok(path)
}

fn decode_text(bytes: &[u8], field_name: &str) -> Result<String, ParseError> {
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| ParseError::new(format!("{field_name}不是有效的 UTF-8")))
}

#[cfg(test)]
mod tests;
