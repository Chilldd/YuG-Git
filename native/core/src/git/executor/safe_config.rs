use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::time::Duration;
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

#[cfg(unix)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileMetaStamp {
    dev: u64,
    ino: u64,
    len: u64,
    mtime_sec: i64,
    mtime_nsec: i64,
    ctime_sec: i64,
    ctime_nsec: i64,
}

#[cfg(unix)]
impl FileMetaStamp {
    fn from_metadata(meta: &fs::Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self {
            dev: meta.dev(),
            ino: meta.ino(),
            len: meta.len(),
            mtime_sec: meta.mtime(),
            mtime_nsec: meta.mtime_nsec(),
            ctime_sec: meta.ctime(),
            ctime_nsec: meta.ctime_nsec(),
        }
    }

    fn matches(&self, meta: &fs::Metadata) -> bool {
        *self == Self::from_metadata(meta)
    }

    fn racy_until(&self) -> Option<SystemTime> {
        // 亚秒级时间戳保留 50ms 窗口以覆盖粗粒度内核时钟延迟；秒级精度保留 2s 窗口。
        let window = if self.ctime_nsec != 0 {
            Duration::from_millis(50)
        } else {
            Duration::from_secs(2)
        };
        if self.ctime_sec < 0 {
            return None;
        }
        let base = SystemTime::UNIX_EPOCH.checked_add(Duration::new(
            self.ctime_sec as u64,
            self.ctime_nsec.clamp(0, 999_999_999) as u32,
        ))?;
        base.checked_add(window)
    }

    fn can_trust_metadata() -> bool {
        true
    }
}

#[cfg(not(unix))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileMetaStamp;

#[cfg(not(unix))]
impl FileMetaStamp {
    fn from_metadata(_meta: &fs::Metadata) -> Self {
        Self
    }

    fn matches(&self, _meta: &fs::Metadata) -> bool {
        true
    }

    fn racy_until(&self) -> Option<SystemTime> {
        None
    }

    fn can_trust_metadata() -> bool {
        false
    }
}

#[derive(Debug)]
struct FileContentProbe {
    hash: (u64, u64),
    stamp: FileMetaStamp,
    racy_until: Option<SystemTime>,
    settled: AtomicBool,
}

#[derive(Debug)]
enum PathFingerprint {
    Dir,
    File {
        len: u64,
        content: Option<FileContentProbe>,
    },
    Other,
}

impl PathFingerprint {
    fn from_metadata_only(meta: &fs::Metadata) -> Self {
        if meta.is_dir() {
            Self::Dir
        } else if meta.is_file() {
            Self::File {
                len: meta.len(),
                content: None,
            }
        } else {
            Self::Other
        }
    }

    fn from_file_read(meta: &fs::Metadata, bytes: &[u8]) -> Self {
        let len = bytes.len() as u64;
        let stamp = FileMetaStamp::from_metadata(meta);
        let racy_until = stamp.racy_until();
        let settled = FileMetaStamp::can_trust_metadata()
            && len == meta.len()
            && racy_until.is_some_and(|until| SystemTime::now() >= until);
        Self::File {
            len,
            content: Some(FileContentProbe {
                hash: hash_bytes(bytes),
                stamp,
                racy_until,
                settled: AtomicBool::new(settled),
            }),
        }
    }
}

fn hash_bytes(bytes: &[u8]) -> (u64, u64) {
    let mut a: u64 = 0xcbf2_9ce4_8422_2325;
    let mut b: u64 = 0x9e37_79b9_7f4a_7c15;
    for &byte in bytes {
        a ^= u64::from(byte);
        a = a.wrapping_mul(0x0000_0100_0000_01b3);
        b = b
            .rotate_left(5)
            .wrapping_add(u64::from(byte))
            .wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    let len = bytes.len() as u64;
    a ^= len;
    a = a.wrapping_mul(0x0000_0100_0000_01b3);
    b = b.wrapping_add(len ^ 0x9e37_79b9_7f4a_7c15).rotate_left(13);
    (a, b)
}

type ConfigProbes = HashMap<PathBuf, Option<PathFingerprint>>;

/// 按工作树缓存仓库本地危险配置的扫描结果。
///
/// 每次复用前都会核对扫描期间接触过的路径状态（含缺失路径、`.git` 链接、`commondir` 及实际读取文件）。
/// Unix 平台在文件越过时间戳竞态窗口后通过 `(dev, ino, len, mtime, ctime)` 走 O(1) 纯元数据快路径；
/// 处于竞态窗口、时钟异常或非 Unix 平台（如未暴露 `ChangeTime`/`file_index` 的 Windows）保守回退至内容哈希校验，
/// 确保等长改写并恢复 `mtime` 或原子替换都会触发重新扫描。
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
    probes.iter().all(|(path, expected)| match expected {
        None => fs::metadata(path).is_err(),
        Some(PathFingerprint::Dir) => fs::metadata(path).is_ok_and(|meta| meta.is_dir()),
        Some(PathFingerprint::Other) => {
            fs::metadata(path).is_ok_and(|meta| !meta.is_dir() && !meta.is_file())
        }
        Some(PathFingerprint::File { len, content: None }) => {
            fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == *len)
        }
        Some(PathFingerprint::File {
            len,
            content: Some(probe),
        }) => {
            let Ok(meta) = fs::metadata(path) else {
                return false;
            };
            if !meta.is_file() || meta.len() != *len {
                return false;
            }
            if FileMetaStamp::can_trust_metadata() {
                if !probe.stamp.matches(&meta) {
                    return false;
                }
                if probe.settled.load(Ordering::Relaxed) {
                    return true;
                }
            }
            // 竞态窗口、时钟异常或非 Unix 平台保守回退到基于同一句柄的内容哈希校验。
            let Ok(mut file) = fs::File::open(path) else {
                return false;
            };
            let Ok(open_meta) = file.metadata() else {
                return false;
            };
            if !open_meta.is_file() || open_meta.len() != *len {
                return false;
            }
            if FileMetaStamp::can_trust_metadata() && !probe.stamp.matches(&open_meta) {
                return false;
            }
            let mut bytes = Vec::new();
            if file.read_to_end(&mut bytes).is_err() {
                return false;
            }
            if bytes.len() as u64 != *len || hash_bytes(&bytes) != probe.hash {
                return false;
            }
            if FileMetaStamp::can_trust_metadata()
                && probe
                    .racy_until
                    .is_some_and(|until| SystemTime::now() >= until)
            {
                probe.settled.store(true, Ordering::Relaxed);
            }
            true
        }
    })
}

fn probe_path(path: &Path, probes: &mut ConfigProbes) -> Option<fs::Metadata> {
    let meta = fs::metadata(path).ok();
    let fingerprint = meta.as_ref().map(PathFingerprint::from_metadata_only);
    probes.insert(path.to_path_buf(), fingerprint);
    meta
}

fn read_probed_file(path: &Path, probes: &mut ConfigProbes) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    probes.insert(
        path.to_path_buf(),
        Some(PathFingerprint::from_file_read(&meta, &bytes)),
    );
    Some(bytes)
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
                if let Some(target) = parse_gitdir_file(&dot_git, dir, probes) {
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

fn parse_gitdir_file(
    dot_git_file: &Path,
    base_dir: &Path,
    probes: &mut ConfigProbes,
) -> Option<PathBuf> {
    let raw = read_probed_file(dot_git_file, probes)?;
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
    let Some(raw) = read_probed_file(&commondir_file, probes) else {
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
    let Some(bytes) = read_probed_file(path, probes) else {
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

    #[test]
    fn cache_invalidates_when_config_changes_with_same_length_and_preserved_mtime() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");
        let included = git_dir.join("included.gitconfig");

        let config_v1 =
            "[filter \"first\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n";
        let config_v2 =
            "[filter \"other\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n";
        assert_eq!(config_v1.len(), config_v2.len());

        let inc_v1 = "[filter \"alpha\"]\n\tclean = echo inc\n";
        let inc_v2 = "[filter \"bravo\"]\n\tclean = echo inc\n";
        assert_eq!(inc_v1.len(), inc_v2.len());

        fs::write(&config, config_v1).expect("write config v1");
        fs::write(&included, inc_v1).expect("write included v1");
        let orig_config_mtime = fs::metadata(&config).unwrap().modified().unwrap();
        let orig_inc_mtime = fs::metadata(&included).unwrap().modified().unwrap();

        let cache = LocalOverrideConfigCache::default();
        let first = cache.collect(repo);
        assert!(first.iter().any(|(key, _)| key == "filter.first.clean"));
        assert!(first.iter().any(|(key, _)| key == "filter.alpha.clean"));

        // 等长改写主配置文件并恢复原始 mtime，必须失效并重新扫描。
        fs::write(&config, config_v2).expect("write config v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&config)
            .unwrap()
            .set_modified(orig_config_mtime)
            .expect("restore config mtime");

        let after_config = cache.collect(repo);
        assert!(!after_config
            .iter()
            .any(|(key, _)| key == "filter.first.clean"));
        assert!(after_config
            .iter()
            .any(|(key, _)| key == "filter.other.clean"));

        // 等长改写 included 配置文件并恢复原始 mtime，同样必须失效并重新扫描。
        fs::write(&included, inc_v2).expect("write included v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&included)
            .unwrap()
            .set_modified(orig_inc_mtime)
            .expect("restore included mtime");

        let after_included = cache.collect(repo);
        assert!(!after_included
            .iter()
            .any(|(key, _)| key == "filter.alpha.clean"));
        assert!(after_included
            .iter()
            .any(|(key, _)| key == "filter.bravo.clean"));
    }

    #[test]
    fn read_probed_file_records_content_hash_and_platform_settlement() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("config");
        let bytes = b"[filter \"demo\"]\n\tclean = echo ok\n";
        fs::write(&path, bytes).expect("write config");

        let mut probes = HashMap::new();
        let read = read_probed_file(&path, &mut probes).expect("read config");
        assert_eq!(read, bytes);
        match probes.get(&path) {
            Some(Some(PathFingerprint::File {
                len,
                content: Some(probe),
            })) => {
                assert_eq!(*len, bytes.len() as u64);
                assert_eq!(probe.hash, hash_bytes(bytes));
                if cfg!(not(unix)) {
                    assert!(probe.racy_until.is_none());
                    assert!(!probe.settled.load(Ordering::Relaxed));
                }
            }
            other => panic!("unexpected fingerprint: {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_fast_path_settles_and_invalidates_on_ctime_or_rename() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");
        let v1 = "[filter \"first\"]\n\tclean = echo pwn\n";
        let v2 = "[filter \"other\"]\n\tclean = echo pwn\n";
        let v3 = "[filter \"third\"]\n\tclean = echo pwn\n";
        assert_eq!(v1.len(), v2.len());
        assert_eq!(v1.len(), v3.len());

        fs::write(&config, v1).expect("write v1");
        let orig_mtime = fs::metadata(&config).unwrap().modified().unwrap();

        let cache = LocalOverrideConfigCache::default();
        let first = cache.collect(repo);
        // 等待越过亚秒级竞态窗口（50ms），确认缓存进入 O(1) 纯元数据稳态。
        std::thread::sleep(Duration::from_millis(80));
        assert!(Arc::ptr_eq(&first, &cache.collect(repo)));
        let entry = cache.entries.lock().unwrap().get(repo).cloned().unwrap();
        match entry.probes.get(&config) {
            Some(Some(PathFingerprint::File {
                content: Some(probe),
                ..
            })) => assert!(probe.settled.load(Ordering::Relaxed)),
            other => panic!("unexpected fingerprint: {other:?}"),
        }

        // 等长改写并恢复 mtime，Unix 上应通过 ctime 变化立即失效。
        fs::write(&config, v2).expect("write v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&config)
            .unwrap()
            .set_modified(orig_mtime)
            .expect("restore mtime");
        let after_rewrite = cache.collect(repo);
        assert!(after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.other.clean"));

        // 原子 rename 替换同长同 mtime 文件，Unix 上应通过 ino/ctime 变化立即失效。
        let tmp = git_dir.join("config.tmp");
        fs::write(&tmp, v3).expect("write tmp");
        fs::OpenOptions::new()
            .write(true)
            .open(&tmp)
            .unwrap()
            .set_modified(orig_mtime)
            .expect("restore tmp mtime");
        fs::rename(&tmp, &config).expect("rename config");
        let after_rename = cache.collect(repo);
        assert!(after_rename
            .iter()
            .any(|(key, _)| key == "filter.third.clean"));
    }
}
