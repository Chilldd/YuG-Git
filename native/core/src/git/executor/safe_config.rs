use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

/// 每次调用 Git 子进程时静态注入的安全 `-c` 参数，阻断仓库级 `.git/config` 中常见的命令执行入口。
///
/// 不全局覆盖 `core.hooksPath`、`credential.helper` 或 `core.sshCommand`（除非仓库本地配置显式定义了后两者），
/// 以保留本机已配置的提交钩子、凭据管理器与全局 SSH 设置。
pub(super) const STATIC_SAFE_GIT_CONFIG_ARGS: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.pager=",
    "-c",
    "core.askPass=",
    "-c",
    "core.gitProxy=",
    "-c",
    "core.alternateRefsCommand=",
    "-c",
    "diff.external=",
    "-c",
    "core.editor=",
    "-c",
    "protocol.ext.allow=never",
];

const MAX_ANCESTOR_SEARCH_DEPTH: usize = 64;
const MAX_INCLUDE_DEPTH: usize = 16;
const MAX_CONFIG_FILE_BYTES: u64 = 1024 * 1024;
const MAX_CACHED_WORKTREES: usize = 64;

type LocalOverrideArgs = Arc<Vec<(String, String)>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileFingerprint {
    len: u64,
    modified: Option<SystemTime>,
}

impl FileFingerprint {
    fn from_metadata(meta: &fs::Metadata) -> Self {
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
        }
    }
}

type ConfigProbes = HashMap<PathBuf, Option<FileFingerprint>>;

/// 按工作树缓存仓库本地危险配置的扫描结果。
///
/// 每次复用前都会核对扫描期间接触过的路径元数据（含缺失路径、`.git` 链接与 `commondir`），
/// 任一文件增删或变化都会触发重新扫描，避免在安全配置上留下过期缓存。
#[derive(Debug, Default)]
pub(super) struct LocalOverrideConfigCache {
    entries: Mutex<HashMap<PathBuf, Arc<CachedLocalOverrides>>>,
}

#[derive(Debug)]
struct CachedLocalOverrides {
    overrides: LocalOverrideArgs,
    probes: ConfigProbes,
    home: Option<OsString>,
}

impl LocalOverrideConfigCache {
    pub(super) fn collect(&self, cwd: &Path) -> LocalOverrideArgs {
        let home = current_home();
        let cached = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(cwd)
            .cloned();
        if let Some(entry) = cached {
            if entry.home == home && probes_are_fresh(&entry.probes) {
                return Arc::clone(&entry.overrides);
            }
        }

        let mut probes = HashMap::new();
        let overrides = Arc::new(build_local_override_configs(
            cwd,
            home.as_deref(),
            &mut probes,
        ));
        let entry = Arc::new(CachedLocalOverrides {
            overrides: Arc::clone(&overrides),
            probes,
            home,
        });
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !entries.contains_key(cwd) && entries.len() >= MAX_CACHED_WORKTREES {
            entries.clear();
        }
        entries.insert(cwd.to_path_buf(), entry);
        overrides
    }
}

fn current_home() -> Option<OsString> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
}

fn probes_are_fresh(probes: &ConfigProbes) -> bool {
    probes.iter().all(|(path, expected)| {
        let current = fs::metadata(path)
            .ok()
            .map(|meta| FileFingerprint::from_metadata(&meta));
        current == *expected
    })
}

fn probe_path(path: &Path, probes: &mut ConfigProbes) -> Option<fs::Metadata> {
    let meta = fs::metadata(path).ok();
    let fingerprint = meta.as_ref().map(FileFingerprint::from_metadata);
    probes.insert(path.to_path_buf(), fingerprint);
    meta
}

#[derive(Default)]
struct LocalDangerousConfig {
    filter_names: BTreeSet<String>,
    diff_drivers: BTreeSet<String>,
    merge_drivers: BTreeSet<String>,
    remote_uploadpack: BTreeSet<String>,
    remote_receivepack: BTreeSet<String>,
    remote_proxy: BTreeSet<String>,
    credential_subsections: BTreeSet<Option<String>>,
    has_ssh_command: bool,
}

/// 扫描 `cwd` 所在仓库的本地配置文件（含 `commondir/config`、`config.worktree` 及 `include`/`includeIf`），
/// 生成用于覆盖仓库级危险命令配置的 `(key, value)` 列表。
///
/// 仅扫描仓库本地配置，不触碰用户全局或系统 Git 配置（如全局 Git LFS 过滤器）。
fn build_local_override_configs(
    cwd: &Path,
    home: Option<&OsStr>,
    probes: &mut ConfigProbes,
) -> Vec<(String, String)> {
    let Some((git_dir, git_common_dir)) = discover_local_git_dirs(cwd, probes) else {
        return Vec::new();
    };

    let mut found = LocalDangerousConfig::default();
    let mut visited = HashSet::new();

    let mut roots = vec![
        git_common_dir.join("config"),
        git_common_dir.join("config.worktree"),
    ];
    if git_dir != git_common_dir {
        roots.push(git_dir.join("config"));
        roots.push(git_dir.join("config.worktree"));
    }

    for config_path in roots {
        scan_config_file(&config_path, 0, home, &mut visited, &mut found, probes);
    }

    let mut overrides = Vec::new();
    for name in found.filter_names {
        overrides.push((format!("filter.{name}.clean"), String::new()));
        overrides.push((format!("filter.{name}.smudge"), String::new()));
        overrides.push((format!("filter.{name}.process"), String::new()));
        overrides.push((format!("filter.{name}.required"), "false".to_owned()));
    }
    for name in found.diff_drivers {
        overrides.push((format!("diff.{name}.textconv"), String::new()));
        overrides.push((format!("diff.{name}.command"), String::new()));
    }
    for name in found.merge_drivers {
        overrides.push((format!("merge.{name}.driver"), String::new()));
    }
    for name in found.remote_uploadpack {
        overrides.push((
            format!("remote.{name}.uploadpack"),
            "git-upload-pack".to_owned(),
        ));
    }
    for name in found.remote_receivepack {
        overrides.push((
            format!("remote.{name}.receivepack"),
            "git-receive-pack".to_owned(),
        ));
    }
    for name in found.remote_proxy {
        overrides.push((format!("remote.{name}.proxy"), String::new()));
    }
    for sub in found.credential_subsections {
        match sub {
            Some(url) => overrides.push((format!("credential.{url}.helper"), String::new())),
            None => overrides.push(("credential.helper".to_owned(), String::new())),
        }
    }
    if found.has_ssh_command {
        overrides.push(("core.sshCommand".to_owned(), "ssh".to_owned()));
    }
    overrides
}

fn discover_local_git_dirs(cwd: &Path, probes: &mut ConfigProbes) -> Option<(PathBuf, PathBuf)> {
    let mut current = Some(cwd);
    let mut depth = 0usize;
    let mut resolved_git_dir = None;

    while let Some(dir) = current {
        if depth >= MAX_ANCESTOR_SEARCH_DEPTH {
            break;
        }
        depth += 1;

        let dot_git = dir.join(".git");
        if let Some(meta) = probe_path(&dot_git, probes) {
            if meta.is_dir() {
                resolved_git_dir = Some(dot_git);
                break;
            }
            if meta.is_file() {
                if let Some(target) = parse_gitdir_file(&dot_git, dir) {
                    resolved_git_dir = Some(target);
                    break;
                }
            }
        }
        if depth == 1 {
            let head_is_file =
                probe_path(&dir.join("HEAD"), probes).is_some_and(|meta| meta.is_file());
            let config_is_file =
                probe_path(&dir.join("config"), probes).is_some_and(|meta| meta.is_file());
            if head_is_file && config_is_file {
                resolved_git_dir = Some(dir.to_path_buf());
                break;
            }
        }
        current = dir.parent();
    }

    let git_dir = resolved_git_dir?;
    let common_dir = resolve_common_dir(&git_dir, probes);
    Some((git_dir, common_dir))
}

fn parse_gitdir_file(dot_git_file: &Path, base_dir: &Path) -> Option<PathBuf> {
    let raw = fs::read(dot_git_file).ok()?;
    let text = String::from_utf8_lossy(&raw);
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("gitdir:") {
            let target = rest.trim();
            if target.is_empty() {
                return None;
            }
            let target_path = Path::new(target);
            return Some(if target_path.is_absolute() {
                target_path.to_path_buf()
            } else {
                base_dir.join(target_path)
            });
        }
    }
    None
}

fn resolve_common_dir(git_dir: &Path, probes: &mut ConfigProbes) -> PathBuf {
    let commondir_file = git_dir.join("commondir");
    if probe_path(&commondir_file, probes).is_none() {
        return git_dir.to_path_buf();
    }
    let Ok(raw) = fs::read(&commondir_file) else {
        return git_dir.to_path_buf();
    };
    let text = String::from_utf8_lossy(&raw);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return git_dir.to_path_buf();
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        git_dir.join(path)
    }
}

fn scan_config_file(
    path: &Path,
    depth: usize,
    home: Option<&OsStr>,
    visited: &mut HashSet<PathBuf>,
    found: &mut LocalDangerousConfig,
    probes: &mut ConfigProbes,
) {
    if depth > MAX_INCLUDE_DEPTH {
        return;
    }
    let Some(meta) = probe_path(path, probes) else {
        return;
    };
    if !meta.is_file() || meta.len() > MAX_CONFIG_FILE_BYTES {
        return;
    }
    let visit_key = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visited.insert(visit_key) {
        return;
    }
    let Ok(bytes) = fs::read(path) else {
        return;
    };
    let text = String::from_utf8_lossy(&bytes);
    let includes = parse_config_text(&text, found);

    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    for include_raw in includes {
        if let Some(include_path) = resolve_include_path(base_dir, &include_raw, home) {
            scan_config_file(&include_path, depth + 1, home, visited, found, probes);
        }
    }
}

fn resolve_include_path(base_dir: &Path, raw: &str, home: Option<&OsStr>) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        return Some(PathBuf::from(home?).join(rest));
    }
    let path = Path::new(trimmed);
    Some(if path.is_absolute() {
        path.to_path_buf()
    } else {
        base_dir.join(path)
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SectionHeader {
    section: String,
    subsection: Option<String>,
}

fn parse_config_text(text: &str, found: &mut LocalDangerousConfig) -> Vec<String> {
    let mut current_section: Option<SectionHeader> = None;
    let mut includes = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    let mut index = 0usize;

    while index < lines.len() {
        let mut line = lines[index].trim_start();
        index += 1;

        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }

        if line.starts_with('[') {
            if let Some((header, remainder)) = parse_section_header(line) {
                record_section(&header, found);
                current_section = Some(header);
                line = remainder.trim_start();
                if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
                    continue;
                }
            } else {
                continue;
            }
        }

        let Some(section) = current_section.as_ref() else {
            continue;
        };

        let mut logical_line = line.to_owned();
        while ends_with_unescaped_backslash(&logical_line) && index < lines.len() {
            logical_line.pop();
            logical_line.push_str(lines[index]);
            index += 1;
        }

        if let Some((key, value)) = parse_key_value(&logical_line) {
            record_key_value(section, &key, &value, found, &mut includes);
        }
    }

    includes
}

fn record_section(header: &SectionHeader, found: &mut LocalDangerousConfig) {
    let Some(sub) = header.subsection.as_ref().filter(|s| !s.is_empty()) else {
        return;
    };
    match header.section.as_str() {
        "filter" => {
            found.filter_names.insert(sub.clone());
        }
        "diff" => {
            found.diff_drivers.insert(sub.clone());
        }
        "merge" => {
            found.merge_drivers.insert(sub.clone());
        }
        _ => {}
    }
}

fn record_key_value(
    header: &SectionHeader,
    key: &str,
    value: &str,
    found: &mut LocalDangerousConfig,
    includes: &mut Vec<String>,
) {
    match header.section.as_str() {
        "include" | "includeif" if key == "path" => {
            if !value.is_empty() {
                includes.push(value.to_owned());
            }
        }
        "core" if header.subsection.is_none() && key == "sshcommand" => {
            found.has_ssh_command = true;
        }
        "credential" if key == "helper" => {
            found
                .credential_subsections
                .insert(header.subsection.clone());
        }
        "remote" => {
            if let Some(sub) = header.subsection.as_ref().filter(|s| !s.is_empty()) {
                match key {
                    "uploadpack" => {
                        found.remote_uploadpack.insert(sub.clone());
                    }
                    "receivepack" => {
                        found.remote_receivepack.insert(sub.clone());
                    }
                    "proxy" => {
                        found.remote_proxy.insert(sub.clone());
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

fn parse_section_header(line: &str) -> Option<(SectionHeader, &str)> {
    let bytes = line.as_bytes();
    if bytes.first() != Some(&b'[') {
        return None;
    }
    let mut i = 1usize;
    let sec_start = i;
    while i < bytes.len()
        && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-')
    {
        i += 1;
    }
    if i == sec_start || i >= bytes.len() {
        return None;
    }
    let section = line[sec_start..i].to_ascii_lowercase();

    match bytes[i] {
        b']' => Some((
            SectionHeader {
                section,
                subsection: None,
            },
            &line[i + 1..],
        )),
        b'.' => {
            // 兼容旧式 `[section.subsection]` 语法（Git 会将子节名转为小写）。
            i += 1;
            let sub_start = i;
            while i < bytes.len() && bytes[i] != b']' {
                i += 1;
            }
            if i >= bytes.len() {
                return None;
            }
            let subsection = line[sub_start..i].to_ascii_lowercase();
            Some((
                SectionHeader {
                    section,
                    subsection: Some(subsection),
                },
                &line[i + 1..],
            ))
        }
        b' ' | b'\t' => {
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b'"' {
                return None;
            }
            i += 1;
            let mut subsection = String::new();
            let mut closed = false;
            while i < bytes.len() {
                let ch = line[i..].chars().next()?;
                i += ch.len_utf8();
                match ch {
                    '"' => {
                        closed = true;
                        break;
                    }
                    '\\' => {
                        let escaped = line[i..].chars().next()?;
                        i += escaped.len_utf8();
                        subsection.push(escaped);
                    }
                    other => subsection.push(other),
                }
            }
            if !closed {
                return None;
            }
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b']' {
                return None;
            }
            Some((
                SectionHeader {
                    section,
                    subsection: Some(subsection),
                },
                &line[i + 1..],
            ))
        }
        _ => None,
    }
}

fn ends_with_unescaped_backslash(line: &str) -> bool {
    let trimmed = line.strip_suffix('\r').unwrap_or(line);
    let backslashes = trimmed.bytes().rev().take_while(|&b| b == b'\\').count();
    backslashes % 2 == 1
}

fn parse_key_value(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
        return None;
    }
    let key_end = trimmed
        .find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-'))
        .unwrap_or(trimmed.len());
    if key_end == 0 {
        return None;
    }
    let key = trimmed[..key_end].to_ascii_lowercase();
    let rest = trimmed[key_end..].trim_start();
    if rest.is_empty() || rest.starts_with('#') || rest.starts_with(';') {
        return Some((key, "true".to_owned()));
    }
    let Some(after_eq) = rest.strip_prefix('=') else {
        return None;
    };
    let value = parse_config_value(after_eq);
    Some((key, value))
}

fn parse_config_value(raw: &str) -> String {
    let mut out = String::new();
    let mut in_quotes = false;
    let mut chars = raw.trim_start().chars();
    let mut pending_spaces = String::new();

    while let Some(ch) = chars.next() {
        if in_quotes {
            match ch {
                '"' => in_quotes = false,
                '\\' => {
                    if let Some(esc) = chars.next() {
                        match esc {
                            'n' => out.push('\n'),
                            't' => out.push('\t'),
                            'b' => out.push('\u{0008}'),
                            other => out.push(other),
                        }
                    }
                }
                other => out.push(other),
            }
        } else {
            match ch {
                '#' | ';' => break,
                '"' => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    in_quotes = true;
                }
                '\\' => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    if let Some(esc) = chars.next() {
                        match esc {
                            'n' => out.push('\n'),
                            't' => out.push('\t'),
                            'b' => out.push('\u{0008}'),
                            other => out.push(other),
                        }
                    }
                }
                ' ' | '\t' | '\r' => pending_spaces.push(ch),
                other => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    out.push(other);
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quoted_legacy_inline_and_included_dangerous_sections() {
        let mut found = LocalDangerousConfig::default();
        let text = r#"
[core]
    fsmonitor = evil-fsmon
    sshCommand = evil-ssh
[filter "CaNaRy"]
    clean = echo pwned
    required = true
[filter.legacy] clean = echo legacy
[diff "bin"]
    textconv = echo textconv
[merge "custom"]
    driver = echo merge
[remote "origin"]
    uploadpack = evil-upload
    receivepack = evil-receive
    proxy = evil-proxy
[credential]
    helper = !evil-cred
[credential "https://example.com"]
    helper = !evil-cred-2
[include]
    path = extra.gitconfig
[includeIf "onbranch:main"]
    path = "branch-extra.gitconfig"
"#;
        let includes = parse_config_text(text, &mut found);
        assert!(found.filter_names.contains("CaNaRy"));
        assert!(found.filter_names.contains("legacy"));
        assert!(found.diff_drivers.contains("bin"));
        assert!(found.merge_drivers.contains("custom"));
        assert!(found.remote_uploadpack.contains("origin"));
        assert!(found.remote_receivepack.contains("origin"));
        assert!(found.remote_proxy.contains("origin"));
        assert!(found.has_ssh_command);
        assert!(found.credential_subsections.contains(&None));
        assert!(found
            .credential_subsections
            .contains(&Some("https://example.com".to_owned())));
        assert_eq!(includes, vec!["extra.gitconfig", "branch-extra.gitconfig"]);
    }

    #[test]
    fn cache_reuses_unchanged_scan_and_invalidates_on_config_changes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");
        let included = git_dir.join("included.gitconfig");
        fs::write(
            &config,
            "[filter \"first\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n",
        )
        .expect("write config");

        let cache = LocalOverrideConfigCache::default();
        let first = cache.collect(repo);
        assert!(first.iter().any(|(key, _)| key == "filter.first.clean"));
        assert!(!first.iter().any(|(key, _)| key == "filter.included.clean"));
        assert!(Arc::ptr_eq(&first, &cache.collect(repo)));

        fs::write(&included, "[filter \"included\"]\n\tclean = echo pwn\n")
            .expect("write included config");
        let after_include = cache.collect(repo);
        assert!(after_include
            .iter()
            .any(|(key, _)| key == "filter.included.clean"));

        fs::write(
            &config,
            "[filter \"replaced\"]\n\tclean = echo pwn\n[core]\n\tsshCommand = evil-ssh\n",
        )
        .expect("rewrite config");
        let after_rewrite = cache.collect(repo);
        assert!(!after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.first.clean"));
        assert!(after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.replaced.clean"));
        assert!(after_rewrite
            .iter()
            .any(|(key, value)| key == "core.sshCommand" && value == "ssh"));
    }
}
