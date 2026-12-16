use std::collections::{HashMap, HashSet};
use std::fmt;

use super::status::{
    ParsedCode, ParsedFile, ParsedFileState, ParsedHead, ParsedStatus, ParsedUpstream,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParseError {
    pub(crate) message: String,
}

impl ParseError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

pub(crate) fn parse_status_output(stdout: &[u8]) -> Result<ParsedStatus, ParseError> {
    if stdout.is_empty() {
        return Err(ParseError::new("Git 状态输出为空"));
    }
    if !stdout.ends_with(b"\0") {
        return Err(ParseError::new("Git 状态输出缺少结尾的 NUL，可能被截断"));
    }
    let tokens: Vec<&[u8]> = stdout[..stdout.len() - 1]
        .split(|&byte| byte == 0)
        .collect();
    if tokens.iter().any(|token| token.is_empty()) {
        return Err(ParseError::new("Git 状态输出包含空的 NUL 分隔记录"));
    }

    let mut oid: Option<String> = None;
    let mut head: Option<String> = None;
    let mut upstream_name: Option<String> = None;
    let mut ahead_behind: Option<(u32, u32)> = None;
    let mut files = Vec::new();
    let mut index = 0;

    while index < tokens.len() {
        let token = tokens[index];
        index += 1;
        if token.starts_with(b"# ") {
            parse_header(
                token,
                &mut oid,
                &mut head,
                &mut upstream_name,
                &mut ahead_behind,
            )?;
        } else if token.starts_with(b"1 ") {
            let fields = split_fields(token, 9, "普通变更记录")?;
            let (index_code, worktree_code) = parse_xy(fields[1])?;
            let submodule = parse_submodule(fields[2])?;
            let path = decode_path(fields[8], "变更路径")?;
            files.push(ParsedFile {
                path,
                original_path: None,
                submodule,
                state: ParsedFileState::Changed {
                    index: index_code,
                    worktree: worktree_code,
                },
            });
        } else if token.starts_with(b"2 ") {
            let fields = split_fields(token, 10, "重命名或复制记录")?;
            let (index_code, worktree_code) = parse_xy(fields[1])?;
            let submodule = parse_submodule(fields[2])?;
            let path = decode_path(fields[9], "重命名后的路径")?;
            let original_token = tokens
                .get(index)
                .ok_or_else(|| ParseError::new("重命名记录缺少原路径"))?;
            index += 1;
            let original_path = decode_path(original_token, "重命名前的路径")?;
            files.push(ParsedFile {
                path,
                original_path: Some(original_path),
                submodule,
                state: ParsedFileState::Changed {
                    index: index_code,
                    worktree: worktree_code,
                },
            });
        } else if token.starts_with(b"u ") {
            let fields = split_fields(token, 11, "未合并记录")?;
            let (index_code, worktree_code) = parse_xy(fields[1])?;
            let submodule = parse_submodule(fields[2])?;
            let path = decode_path(fields[10], "冲突路径")?;
            files.push(ParsedFile {
                path,
                original_path: None,
                submodule,
                state: ParsedFileState::Unmerged {
                    index: index_code,
                    worktree: worktree_code,
                },
            });
        } else if token.starts_with(b"? ") {
            let path = decode_path(&token[2..], "未跟踪路径")?;
            files.push(ParsedFile {
                path,
                original_path: None,
                submodule: false,
                state: ParsedFileState::Untracked,
            });
        } else if token.starts_with(b"! ") {
            // 忽略文件默认不列出；即使意外出现也不进入状态列表。
            continue;
        } else {
            let preview = String::from_utf8_lossy(&token[..token.len().min(24)]);
            return Err(ParseError::new(format!(
                "无法识别的 Git 状态记录：{preview}"
            )));
        }
    }
    let files = merge_staged_deletions_and_untracked(files)?;

    let oid = oid.ok_or_else(|| ParseError::new("Git 状态缺少 branch.oid 头"))?;
    let head = head.ok_or_else(|| ParseError::new("Git 状态缺少 branch.head 头"))?;
    let head_state = if oid == "(initial)" {
        if head == "(detached)" {
            return Err(ParseError::new("初始提交前不能处于 detached HEAD"));
        }
        ParsedHead::Unborn { branch: head }
    } else {
        validate_oid(&oid, "branch.oid")?;
        if head == "(detached)" {
            ParsedHead::Detached { commit: oid }
        } else {
            let upstream = match upstream_name {
                Some(name) => Some(ParsedUpstream { name, ahead_behind }),
                None => {
                    if ahead_behind.is_some() {
                        return Err(ParseError::new(
                            "存在 branch.ab 头但缺少 branch.upstream 头",
                        ));
                    }
                    None
                }
            };
            ParsedHead::Branch {
                name: head,
                commit: oid,
                upstream,
            }
        }
    };

    Ok(ParsedStatus {
        head: head_state,
        files,
    })
}

fn parse_header(
    token: &[u8],
    oid: &mut Option<String>,
    head: &mut Option<String>,
    upstream_name: &mut Option<String>,
    ahead_behind: &mut Option<(u32, u32)>,
) -> Result<(), ParseError> {
    let line = std::str::from_utf8(token).map_err(|_| ParseError::new("状态头不是有效的 UTF-8"))?;
    if let Some(value) = line.strip_prefix("# branch.oid ") {
        if value.is_empty() {
            return Err(ParseError::new("branch.oid 头为空"));
        }
        *oid = Some(value.to_owned());
    } else if let Some(value) = line.strip_prefix("# branch.head ") {
        if value.is_empty() {
            return Err(ParseError::new("branch.head 头为空"));
        }
        *head = Some(value.to_owned());
    } else if let Some(value) = line.strip_prefix("# branch.upstream ") {
        if value.is_empty() {
            return Err(ParseError::new("branch.upstream 头为空"));
        }
        *upstream_name = Some(value.to_owned());
    } else if let Some(value) = line.strip_prefix("# branch.ab ") {
        *ahead_behind = Some(parse_ahead_behind(value)?);
    }
    Ok(())
}

fn parse_ahead_behind(value: &str) -> Result<(u32, u32), ParseError> {
    let mut parts = value.split_whitespace();
    let ahead = parts
        .next()
        .ok_or_else(|| ParseError::new("branch.ab 头缺少领先数量"))?;
    let behind = parts
        .next()
        .ok_or_else(|| ParseError::new("branch.ab 头缺少落后数量"))?;
    if parts.next().is_some() {
        return Err(ParseError::new("branch.ab 头包含多余字段"));
    }
    let ahead = ahead
        .strip_prefix('+')
        .ok_or_else(|| ParseError::new("branch.ab 领先数量缺少 + 前缀"))?;
    let behind = behind
        .strip_prefix('-')
        .ok_or_else(|| ParseError::new("branch.ab 落后数量缺少 - 前缀"))?;
    let ahead = ahead
        .parse::<u32>()
        .map_err(|_| ParseError::new("branch.ab 领先数量无效"))?;
    let behind = behind
        .parse::<u32>()
        .map_err(|_| ParseError::new("branch.ab 落后数量无效"))?;
    Ok((ahead, behind))
}

fn split_fields<'a>(
    token: &'a [u8],
    expected: usize,
    record_name: &str,
) -> Result<Vec<&'a [u8]>, ParseError> {
    let fields: Vec<&[u8]> = token.splitn(expected, |&byte| byte == b' ').collect();
    if fields.len() != expected {
        return Err(ParseError::new(format!("{record_name}字段数量不足")));
    }
    if fields.last().is_some_and(|field| field.is_empty()) {
        return Err(ParseError::new(format!("{record_name}缺少路径")));
    }
    Ok(fields)
}

fn parse_xy(field: &[u8]) -> Result<(ParsedCode, ParsedCode), ParseError> {
    if field.len() != 2 {
        return Err(ParseError::new("状态列不是两个字符"));
    }
    Ok((parse_code(field[0])?, parse_code(field[1])?))
}

fn parse_submodule(field: &[u8]) -> Result<bool, ParseError> {
    if field.len() != 4
        || !field[1..]
            .iter()
            .all(|byte| *byte == b'.' || byte.is_ascii_uppercase())
    {
        return Err(ParseError::new("子模块字段格式无效"));
    }
    match field[0] {
        b'N' => Ok(false),
        b'S' => Ok(true),
        _ => Err(ParseError::new("无法识别的条目类型字段")),
    }
}

fn parse_code(byte: u8) -> Result<ParsedCode, ParseError> {
    match byte {
        b'.' => Ok(ParsedCode::Unchanged),
        b'M' => Ok(ParsedCode::Modified),
        b'A' => Ok(ParsedCode::Added),
        b'D' => Ok(ParsedCode::Deleted),
        b'R' => Ok(ParsedCode::Renamed),
        b'C' => Ok(ParsedCode::Copied),
        b'T' => Ok(ParsedCode::TypeChanged),
        b'U' => Ok(ParsedCode::Unmerged),
        _ => Err(ParseError::new(format!(
            "无法识别的状态字符：{}",
            char::from(byte)
        ))),
    }
}

fn decode_path(bytes: &[u8], field_name: &str) -> Result<String, ParseError> {
    if bytes.is_empty() {
        return Err(ParseError::new(format!("{field_name}为空")));
    }
    let path = std::str::from_utf8(bytes)
        .map_err(|_| ParseError::new(format!("{field_name}不是有效的 UTF-8")))?;
    Ok(path.to_owned())
}

fn merge_staged_deletions_and_untracked(
    files: Vec<ParsedFile>,
) -> Result<Vec<ParsedFile>, ParseError> {
    let untracked_paths: HashSet<String> = files
        .iter()
        .filter(|file| matches!(file.state, ParsedFileState::Untracked))
        .map(|file| file.path.clone())
        .collect();
    let merge_paths: HashSet<String> = files
        .iter()
        .filter(|file| {
            matches!(
                file.state,
                ParsedFileState::Changed {
                    index: ParsedCode::Deleted,
                    worktree: ParsedCode::Unchanged,
                }
            ) && untracked_paths.contains(&file.path)
        })
        .map(|file| file.path.clone())
        .collect();
    let mut merged = Vec::with_capacity(files.len());
    for mut file in files {
        if matches!(file.state, ParsedFileState::Untracked) {
            if merge_paths.contains(&file.path) {
                continue;
            }
            merged.push(file);
            continue;
        }
        let staged_delete = matches!(
            file.state,
            ParsedFileState::Changed {
                index: ParsedCode::Deleted,
                worktree: ParsedCode::Unchanged,
            }
        );
        if staged_delete && merge_paths.contains(&file.path) {
            file.state = ParsedFileState::Changed {
                index: ParsedCode::Deleted,
                worktree: ParsedCode::Untracked,
            };
        }
        merged.push(file);
    }

    let mut seen: HashMap<&str, ()> = HashMap::with_capacity(merged.len());
    for file in &merged {
        if seen.insert(file.path.as_str(), ()).is_some() {
            return Err(ParseError::new(format!(
                "Git 状态输出包含重复路径：{}",
                file.path
            )));
        }
    }
    Ok(merged)
}

pub(crate) fn validate_oid(value: &str, field_name: &str) -> Result<(), ParseError> {
    if !(value.len() == 40 || value.len() == 64)
        || !value.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(ParseError::new(format!("{field_name} 不是完整的提交 ID")));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
