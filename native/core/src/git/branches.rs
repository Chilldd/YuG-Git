use std::path::Path;

use crate::error::CoreError;

use super::executor::GitCli;
use super::status::{validate_oid, ParseError, ParsedUpstream};
use super::{invalid_output, run_in_worktree};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedBranch {
    pub name: String,
    pub commit: String,
    pub upstream: Option<ParsedUpstream>,
}

pub(crate) fn read_local_branches(
    git: &GitCli,
    root: &Path,
) -> Result<Vec<ParsedBranch>, CoreError> {
    const OPERATION: &str = "读取本地分支";
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)",
            "refs/heads",
        ],
        OPERATION,
    )?;
    parse_branch_output(&output.stdout)
        .map_err(|error| invalid_output(OPERATION, &target, error.message))
}

pub(crate) fn parse_branch_output(stdout: &[u8]) -> Result<Vec<ParsedBranch>, ParseError> {
    if stdout.is_empty() {
        return Ok(Vec::new());
    }
    let mut branches = Vec::new();
    for raw_line in stdout.split(|&byte| byte == b'\n') {
        let line = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let fields: Vec<&[u8]> = line.split(|&byte| byte == 0).collect();
        if fields.len() != 5 {
            return Err(ParseError::new("本地分支记录字段数量不正确"));
        }
        let full_ref = decode_field(fields[0], "分支完整引用")?;
        if !full_ref.starts_with("refs/heads/") {
            return Err(ParseError::new("本地分支引用没有以 refs/heads/ 开头"));
        }
        let name = decode_field(fields[1], "分支名称")?;
        let commit = decode_field(fields[2], "分支提交 ID")?;
        validate_oid(&commit, "分支提交 ID")?;
        let upstream_name = decode_field(fields[3], "上游名称")?;
        let track = decode_field(fields[4], "上游跟踪状态")?;

        let upstream = if upstream_name.is_empty() {
            if !track.is_empty() {
                return Err(ParseError::new("没有上游名称但存在跟踪状态"));
            }
            None
        } else {
            Some(ParsedUpstream {
                name: upstream_name,
                ahead_behind: parse_track(&track)?,
            })
        };
        branches.push(ParsedBranch {
            name,
            commit,
            upstream,
        });
    }
    Ok(branches)
}

fn decode_field(bytes: &[u8], field_name: &str) -> Result<String, ParseError> {
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| ParseError::new(format!("{field_name}不是有效的 UTF-8")))
}

fn parse_track(track: &str) -> Result<Option<(u32, u32)>, ParseError> {
    if track.is_empty() {
        return Ok(Some((0, 0)));
    }
    if track == "gone" {
        return Ok(None);
    }
    let mut ahead: Option<u32> = None;
    let mut behind: Option<u32> = None;
    for part in track.split(',') {
        let mut words = part.split_whitespace();
        let direction = words.next();
        let count = words.next();
        if words.next().is_some() {
            return Err(ParseError::new("上游跟踪状态包含多余字段"));
        }
        let count = count
            .ok_or_else(|| ParseError::new("上游跟踪状态缺少数量"))?
            .parse::<u32>()
            .map_err(|_| ParseError::new("上游跟踪状态数量无效"))?;
        match direction {
            Some("ahead") => {
                if ahead.replace(count).is_some() {
                    return Err(ParseError::new("上游跟踪状态重复出现 ahead"));
                }
            }
            Some("behind") => {
                if behind.replace(count).is_some() {
                    return Err(ParseError::new("上游跟踪状态重复出现 behind"));
                }
            }
            _ => return Err(ParseError::new("无法识别的上游跟踪状态")),
        }
    }
    if ahead.is_none() && behind.is_none() {
        return Err(ParseError::new("上游跟踪状态为空记录"));
    }
    Ok(Some((ahead.unwrap_or(0), behind.unwrap_or(0))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oid(ch: char) -> String {
        std::iter::repeat_n(ch, 40).collect()
    }

    #[test]
    fn parses_upstream_states_and_no_upstream() {
        let output = format!(
            "refs/heads/feature\0feature\0{}\0main\0ahead 2, behind 1\nrefs/heads/main\0main\0{}\0\0\nrefs/heads/old\0old\0{}\0origin/old\0gone\n",
            oid('a'),
            oid('b'),
            oid('c')
        );
        let branches = parse_branch_output(output.as_bytes()).expect("valid branch output");
        assert_eq!(branches.len(), 3);
        assert_eq!(
            branches[0].upstream,
            Some(ParsedUpstream {
                name: "main".to_owned(),
                ahead_behind: Some((2, 1))
            })
        );
        assert_eq!(branches[1].upstream, None);
        assert_eq!(
            branches[2].upstream,
            Some(ParsedUpstream {
                name: "origin/old".to_owned(),
                ahead_behind: None
            })
        );
    }

    #[test]
    fn empty_output_means_no_local_branches() {
        assert_eq!(parse_branch_output(b"").unwrap(), Vec::new());
    }

    #[test]
    fn rejects_malformed_branch_records() {
        assert!(parse_branch_output(b"refs/heads/main\0main\0bad\0\0\n").is_err());
        assert!(parse_branch_output(b"refs/tags/x\0x\0").is_err());
        assert!(parse_branch_output(
            format!("refs/heads/main\0main\0{}\0\0garbage\n", oid('a')).as_bytes()
        )
        .is_err());
    }
}
