use std::path::Path;

use super::{execute, execute_with_input, GitCli};

const OP_PROBE: &str = "探测忽略目录";

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CheckIgnoreRecord {
    pub(crate) source: String,
    pub(crate) pattern: String,
    pub(crate) pathname: String,
}

/// 使用 `git check-ignore -v -z --stdin` 读取候选目录的忽略规则来源与模式。
/// 退出码 1 表示全部未忽略，返回空记录；命令失败或输出无法解析时返回 None。
pub(crate) fn check_ignore_verbose(
    git: &GitCli,
    root: &Path,
    candidates: &[String],
) -> Option<Vec<CheckIgnoreRecord>> {
    if candidates.is_empty() {
        return Some(Vec::new());
    }
    let target = root.display().to_string();
    let mut stdin = Vec::new();
    for dir in candidates {
        stdin.extend_from_slice(dir.as_bytes());
        stdin.push(b'/');
        stdin.push(0);
    }
    let check = execute_with_input(
        git,
        root,
        &["--no-optional-locks", "check-ignore", "-v", "-z", "--stdin"],
        &stdin,
        OP_PROBE,
        &target,
    )
    .ok()?;
    // git check-ignore 约定：exit 0 有匹配，exit 1 全部未忽略，exit 128 出错。
    if !check.success {
        return if check.exit_code == Some(1) {
            Some(Vec::new())
        } else {
            None
        };
    }
    parse_check_ignore_verbose(&check.stdout)
}

/// 使用 `git status --porcelain=v2 -z --ignored=matching -- <dir>` 严格确认
/// Git 本身将整个目录折叠为单一 `! <dir>/` 忽略条目（排除 `dir/*`、`dir/**` 等允许否定例外的情况）。
pub(crate) fn is_whole_dir_ignored_by_status(git: &GitCli, root: &Path, dir: &str) -> bool {
    let target = root.display().to_string();
    let Ok(output) = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--ignored=matching",
            "--",
            dir,
        ],
        "确认整目录忽略状态",
        &target,
    ) else {
        return false;
    };
    if !output.success {
        return false;
    }
    let expected = format!("! {dir}/\0");
    output.stdout == expected.as_bytes()
}

pub(crate) fn has_no_tracked_entries(git: &GitCli, root: &Path, dir: &str) -> bool {
    let target = root.display().to_string();
    let Ok(output) = execute(
        git,
        root,
        &["--no-optional-locks", "ls-files", "-z", "--", dir],
        "检查忽略目录已跟踪文件",
        &target,
    ) else {
        return false;
    };
    output.success && output.stdout.is_empty()
}

fn parse_check_ignore_verbose(bytes: &[u8]) -> Option<Vec<CheckIgnoreRecord>> {
    if bytes.is_empty() {
        return Some(Vec::new());
    }
    let fields: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    // 末尾应以 NUL 结尾，产生最后一个空切片。
    if fields.last() != Some(&&[][..]) {
        return None;
    }
    let items = &fields[..fields.len() - 1];
    if items.len() % 4 != 0 {
        return None;
    }
    let mut records = Vec::with_capacity(items.len() / 4);
    for chunk in items.chunks_exact(4) {
        let source = std::str::from_utf8(chunk[0]).ok()?.to_owned();
        let pattern = std::str::from_utf8(chunk[2]).ok()?.to_owned();
        let pathname = std::str::from_utf8(chunk[3]).ok()?.to_owned();
        records.push(CheckIgnoreRecord {
            source,
            pattern,
            pathname,
        });
    }
    Some(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verbose_nul_records() {
        let raw = b".gitignore\x001\x00target/\x00target/\x00";
        let parsed = parse_check_ignore_verbose(raw).unwrap();
        assert_eq!(
            parsed,
            vec![CheckIgnoreRecord {
                source: ".gitignore".to_owned(),
                pattern: "target/".to_owned(),
                pathname: "target/".to_owned(),
            }]
        );
        assert_eq!(
            parse_check_ignore_verbose(b".gitignore\x001\x00target/\x00target/"),
            None
        );
        assert_eq!(parse_check_ignore_verbose(b""), Some(Vec::new()));
    }
}
