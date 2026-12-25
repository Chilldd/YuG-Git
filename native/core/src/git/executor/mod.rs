use std::collections::{HashMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::ops::ControlFlow;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::{Arc, Mutex};

use crate::changes::{DiffComparison, DiffContent, FileDiff};
use crate::git::history::ParsedCommitFile;
use crate::git::refs_fast;
use crate::git::status::{ParsedFile, ParsedHead};
use crate::git::worktree::GitWorktreePaths;
use crate::paths::path_key;

mod output;
mod safe_config;

pub(crate) use output::{CommandOutput, ExecutorError, StreamCommandOutput};

const MAX_CACHED_WORKTREE_PATHS: usize = 64;
const MAX_CACHED_STAGED_STATUS: usize = 8;
const MAX_CACHED_OVERVIEW_STATUS: usize = 2;
const MAX_OVERVIEW_SNAPSHOT_FILES: usize = 2048;
const MAX_CACHED_WORKTREE_DIFFS: usize = 6;
const MAX_CACHED_WORKTREE_DIFF_TOTAL_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorktreeFileDiffStamp {
    overview: OverviewStatusStamp,
    gitattributes: Option<safe_config::FileMetaStamp>,
    target_file: Option<safe_config::FileMetaStamp>,
}

#[derive(Debug)]
struct CachedWorktreeDiff {
    root_key: String,
    path: String,
    comparison: DiffComparison,
    full_context: bool,
    stamp: WorktreeFileDiffStamp,
    diff: FileDiff,
    approx_bytes: usize,
}

#[derive(Debug, Default)]
struct WorktreeDiffCacheState {
    entries: VecDeque<CachedWorktreeDiff>,
    total_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OverviewStatusStamp {
    head_raw: Vec<u8>,
    head_oid: Option<String>,
    index: Option<safe_config::FileMetaStamp>,
    local_config: Option<safe_config::FileMetaStamp>,
    worktree_config: Option<safe_config::FileMetaStamp>,
    global_config: Option<safe_config::FileMetaStamp>,
    env_ctx: safe_config::EnvConfigContext,
}

#[derive(Debug)]
struct CachedOverviewStatus {
    stamp: OverviewStatusStamp,
    head: ParsedHead,
    files: HashMap<String, ParsedFile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StagedScanStamp {
    head_oid: String,
    index: Option<safe_config::FileMetaStamp>,
    local_config: Option<safe_config::FileMetaStamp>,
    worktree_config: Option<safe_config::FileMetaStamp>,
    env_ctx: safe_config::EnvConfigContext,
}

#[derive(Debug)]
struct CachedStagedScan {
    stamp: StagedScanStamp,
    entries: Arc<Vec<ParsedCommitFile>>,
}

/// Windows 上隐藏控制台子进程窗口，避免桌面 GUI 模式下执行 Git 命令时反复弹出黑窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 限制后台线程捕获的 stderr 最大字节数，避免超长警告占用过多内存，同时继续排空管道防止死锁。
const MAX_CAPTURED_STDERR_BYTES: u64 = 64 * 1024;

/// 这些环境变量会把 Git 指向调用方进程当前的仓库，必须移除，
/// 保证每次调用只使用显式指定的工作目录。
const REPOSITORY_ENV_VARS: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
];

/// 固定 Git 消息语言为英文，避免非英文 locale 下的本地化输出导致错误分类失效。
/// 不修改 `LC_CTYPE` / `LANG`，保留调用方已有的 UTF-8 路径名处理。
const GIT_MESSAGE_ENV_VARS: &[(&str, &str)] = &[("LC_MESSAGES", "C"), ("LANGUAGE", "C")];

fn drain_stderr(mut stderr: ChildStderr) -> std::thread::JoinHandle<io::Result<Vec<u8>>> {
    std::thread::spawn(move || -> io::Result<Vec<u8>> {
        let mut captured = Vec::new();
        stderr
            .by_ref()
            .take(MAX_CAPTURED_STDERR_BYTES)
            .read_to_end(&mut captured)?;
        let _ = io::copy(&mut stderr, &mut io::sink());
        Ok(captured)
    })
}

fn abort_child(child: &mut Child, stderr_reader: std::thread::JoinHandle<io::Result<Vec<u8>>>) {
    let _ = child.kill();
    let _ = child.wait();
    let _ = stderr_reader.join();
}

fn kill_child_if_needed(
    child: &mut Child,
    stderr_reader: std::thread::JoinHandle<io::Result<Vec<u8>>>,
) -> Result<std::thread::JoinHandle<io::Result<Vec<u8>>>, ExecutorError> {
    if let Err(source) = child.kill() {
        if source.kind() != io::ErrorKind::InvalidInput {
            let _ = child.wait();
            let _ = stderr_reader.join();
            return Err(ExecutorError::Kill { source });
        }
    }
    Ok(stderr_reader)
}

fn wait_and_collect_stderr(
    child: &mut Child,
    stderr_reader: std::thread::JoinHandle<io::Result<Vec<u8>>>,
    ignore_stderr_error: bool,
) -> Result<(std::process::ExitStatus, Vec<u8>), ExecutorError> {
    let status = match child.wait() {
        Ok(status) => status,
        Err(source) => {
            let _ = stderr_reader.join();
            return Err(ExecutorError::Wait { source });
        }
    };
    let stderr_join = stderr_reader
        .join()
        .map_err(|_| ExecutorError::StderrReaderPanicked)?;
    let stderr_bytes = if ignore_stderr_error {
        stderr_join.unwrap_or_default()
    } else {
        stderr_join.map_err(|source| ExecutorError::Stderr { source })?
    };
    Ok((status, stderr_bytes))
}

/// 本机 Git CLI 执行器配置。
///
/// 执行器只负责程序、参数、标准输入输出和退出状态，不解析 Git 业务输出。
#[derive(Debug, Clone)]
pub struct GitCli {
    program: OsString,
    env: Vec<(OsString, OsString)>,
    local_config_cache: Arc<safe_config::LocalOverrideConfigCache>,
    worktree_paths_cache: Arc<Mutex<HashMap<String, GitWorktreePaths>>>,
    staged_scan_cache: Arc<Mutex<HashMap<String, CachedStagedScan>>>,
    overview_status_cache: Arc<Mutex<HashMap<String, CachedOverviewStatus>>>,
    worktree_diff_cache: Arc<Mutex<WorktreeDiffCacheState>>,
    #[cfg(test)]
    inject_safe_config: bool,
}

impl Default for GitCli {
    fn default() -> Self {
        Self::new()
    }
}

impl GitCli {
    /// 使用 PATH 中的 `git`。
    pub fn new() -> Self {
        Self {
            program: OsString::from("git"),
            env: Vec::new(),
            local_config_cache: Arc::new(safe_config::LocalOverrideConfigCache::default()),
            worktree_paths_cache: Arc::new(Mutex::new(HashMap::new())),
            staged_scan_cache: Arc::new(Mutex::new(HashMap::new())),
            overview_status_cache: Arc::new(Mutex::new(HashMap::new())),
            worktree_diff_cache: Arc::new(Mutex::new(WorktreeDiffCacheState::default())),
            #[cfg(test)]
            inject_safe_config: true,
        }
    }

    /// 指定 Git 可执行文件，供应用入口定位或测试注入使用，不接收界面输入。
    pub fn with_program(program: impl Into<OsString>) -> Self {
        Self {
            program: program.into(),
            env: Vec::new(),
            local_config_cache: Arc::new(safe_config::LocalOverrideConfigCache::default()),
            worktree_paths_cache: Arc::new(Mutex::new(HashMap::new())),
            staged_scan_cache: Arc::new(Mutex::new(HashMap::new())),
            overview_status_cache: Arc::new(Mutex::new(HashMap::new())),
            worktree_diff_cache: Arc::new(Mutex::new(WorktreeDiffCacheState::default())),
            #[cfg(test)]
            inject_safe_config: true,
        }
    }

    #[cfg(all(test, unix))]
    pub(super) fn with_raw_program_for_test(program: impl Into<OsString>) -> Self {
        Self {
            program: program.into(),
            env: Vec::new(),
            local_config_cache: Arc::new(safe_config::LocalOverrideConfigCache::default()),
            worktree_paths_cache: Arc::new(Mutex::new(HashMap::new())),
            staged_scan_cache: Arc::new(Mutex::new(HashMap::new())),
            overview_status_cache: Arc::new(Mutex::new(HashMap::new())),
            worktree_diff_cache: Arc::new(Mutex::new(WorktreeDiffCacheState::default())),
            inject_safe_config: false,
        }
    }

    /// 为子进程补充环境变量；用于隔离测试配置或保留调用方明确指定的配置。
    pub fn with_env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    pub(crate) fn cached_worktree_paths(&self, root: &Path) -> Option<GitWorktreePaths> {
        let key = path_key(root);
        self.worktree_paths_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&key)
            .cloned()
    }

    pub(crate) fn cache_worktree_paths(&self, request_root: &Path, paths: &GitWorktreePaths) {
        let req_key = path_key(request_root);
        let canon_key = path_key(&paths.root);
        let mut cache = self
            .worktree_paths_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cache.len() >= MAX_CACHED_WORKTREE_PATHS {
            cache.clear();
        }
        cache.insert(req_key, paths.clone());
        if canon_key != path_key(request_root) {
            cache.insert(canon_key, paths.clone());
        }
    }

    pub(crate) fn capture_staged_scan_stamp(
        &self,
        head_oid: &str,
        git_dir: &Path,
        git_common_dir: &Path,
    ) -> Option<StagedScanStamp> {
        let index = safe_config::FileMetaStamp::capture_path(&git_dir.join("index"))?;
        let local_config =
            safe_config::FileMetaStamp::capture_path(&git_common_dir.join("config"))?;
        let worktree_config =
            safe_config::FileMetaStamp::capture_path(&git_dir.join("config.worktree"))?;
        let env_ctx = safe_config::EnvConfigContext::resolve(&self.env, &[]);
        Some(StagedScanStamp {
            head_oid: head_oid.to_owned(),
            index,
            local_config,
            worktree_config,
            env_ctx,
        })
    }

    pub(crate) fn cached_staged_scan(
        &self,
        root: &Path,
        stamp: &StagedScanStamp,
    ) -> Option<Arc<Vec<ParsedCommitFile>>> {
        let key = path_key(root);
        let cache = self
            .staged_scan_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache
            .get(&key)
            .filter(|entry| entry.stamp == *stamp)
            .map(|entry| Arc::clone(&entry.entries))
    }

    pub(crate) fn cache_staged_scan(
        &self,
        root: &Path,
        stamp: StagedScanStamp,
        entries: Arc<Vec<ParsedCommitFile>>,
    ) {
        let key = path_key(root);
        let mut cache = self
            .staged_scan_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !cache.contains_key(&key) && cache.len() >= MAX_CACHED_STAGED_STATUS {
            cache.clear();
        }
        cache.insert(key, CachedStagedScan { stamp, entries });
    }

    pub(crate) fn program_display(&self) -> String {
        self.program.to_string_lossy().into_owned()
    }

    /// 判断当前执行器是否使用标准本机 `git` 可执行文件且未覆写仓库定位环境变量。
    /// 测试注入自定义包装脚本/假程序时自动禁用纯 Rust 直读快路径，保证注入语义完全生效。
    pub(crate) fn allows_direct_git_fast_path(&self) -> bool {
        let raw = self.program.to_string_lossy();
        let file_name = Path::new(raw.as_ref())
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(raw.as_ref());
        if !(file_name.eq_ignore_ascii_case("git") || file_name.eq_ignore_ascii_case("git.exe")) {
            return false;
        }
        for (key, _) in &self.env {
            let k = key.to_string_lossy();
            if REPOSITORY_ENV_VARS
                .iter()
                .any(|blocked| k.eq_ignore_ascii_case(blocked))
            {
                return false;
            }
        }
        true
    }

    pub(crate) fn capture_overview_status_stamp(
        &self,
        git_dir: &Path,
        git_common_dir: &Path,
    ) -> Option<OverviewStatusStamp> {
        if !self.allows_direct_git_fast_path() {
            return None;
        }
        let head_oid = refs_fast::resolve_head_commit(git_dir, git_common_dir)?;
        let head_raw = std::fs::read(git_dir.join("HEAD")).ok()?;
        if head_raw.len() > 4096 {
            return None;
        }
        let index = safe_config::FileMetaStamp::capture_path(&git_dir.join("index"))?;
        let local_config_path = git_common_dir.join("config");
        let worktree_config_path = git_dir.join("config.worktree");
        let global_config_path = self.resolve_global_config_path();
        if Self::config_file_has_includes(&local_config_path)
            || Self::config_file_has_includes(&worktree_config_path)
            || global_config_path
                .as_deref()
                .is_some_and(Self::config_file_has_includes)
        {
            return None;
        }
        let local_config = safe_config::FileMetaStamp::capture_path(&local_config_path)?;
        let worktree_config = safe_config::FileMetaStamp::capture_path(&worktree_config_path)?;
        let global_config = match global_config_path {
            Some(path) => safe_config::FileMetaStamp::capture_path(&path)?,
            None => None,
        };
        let env_ctx = safe_config::EnvConfigContext::resolve(&self.env, &[]);
        Some(OverviewStatusStamp {
            head_raw,
            head_oid,
            index,
            local_config,
            worktree_config,
            global_config,
            env_ctx,
        })
    }

    fn resolve_global_config_path(&self) -> Option<std::path::PathBuf> {
        for (key, value) in self.env.iter().rev() {
            if key.to_string_lossy().eq_ignore_ascii_case("GIT_CONFIG_GLOBAL") {
                return (!value.is_empty()).then(|| std::path::PathBuf::from(value));
            }
        }
        if let Some(val) = std::env::var_os("GIT_CONFIG_GLOBAL") {
            return (!val.is_empty()).then(|| std::path::PathBuf::from(val));
        }
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        Some(std::path::PathBuf::from(home).join(".gitconfig"))
    }

    fn config_file_has_includes(path: &Path) -> bool {
        let Ok(meta) = std::fs::metadata(path) else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        if meta.len() > 256 * 1024 {
            return true;
        }
        let Ok(bytes) = std::fs::read(path) else {
            return true;
        };
        let lower = bytes.to_ascii_lowercase();
        lower.windows(8).any(|w| w == b"[include")
    }

    pub(crate) fn cache_overview_status(
        &self,
        root: &Path,
        stamp: OverviewStatusStamp,
        head: ParsedHead,
        files: &[ParsedFile],
    ) {
        if files.len() > MAX_OVERVIEW_SNAPSHOT_FILES {
            return;
        }
        let key = path_key(root);
        let mut map = HashMap::with_capacity(files.len());
        for file in files {
            map.insert(file.path.clone(), file.clone());
        }
        let mut cache = self
            .overview_status_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let changed = cache
            .get(&key)
            .is_some_and(|prev| prev.head != head || prev.files != map);
        if !cache.contains_key(&key) && cache.len() >= MAX_CACHED_OVERVIEW_STATUS {
            cache.clear();
        }
        cache.insert(
            key.clone(),
            CachedOverviewStatus {
                stamp,
                head,
                files: map,
            },
        );
        drop(cache);
        if changed {
            let mut diff_cache = self
                .worktree_diff_cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut removed_bytes = 0usize;
            diff_cache.entries.retain(|entry| {
                if entry.root_key == key {
                    removed_bytes = removed_bytes.saturating_add(entry.approx_bytes);
                    false
                } else {
                    true
                }
            });
            diff_cache.total_bytes = diff_cache.total_bytes.saturating_sub(removed_bytes);
        }
    }

    pub(crate) fn cached_overview_file(
        &self,
        root: &Path,
        stamp: &OverviewStatusStamp,
        path: &str,
    ) -> Option<(ParsedHead, ParsedFile)> {
        let key = path_key(root);
        let cache = self
            .overview_status_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = cache.get(&key)?;
        if entry.stamp != *stamp {
            return None;
        }
        let file = entry.files.get(path)?.clone();
        Some((entry.head.clone(), file))
    }

    pub(crate) fn capture_worktree_diff_stamp(
        &self,
        root: &Path,
        git_dir: &Path,
        git_common_dir: &Path,
        target_full_path: &Path,
    ) -> Option<WorktreeFileDiffStamp> {
        let overview = self.capture_overview_status_stamp(git_dir, git_common_dir)?;
        let gitattributes = safe_config::FileMetaStamp::capture_path(&root.join(".gitattributes"))?;
        let target_file = safe_config::FileMetaStamp::capture_path(target_full_path)?;
        Some(WorktreeFileDiffStamp {
            overview,
            gitattributes,
            target_file,
        })
    }

    pub(crate) fn cached_worktree_diff(
        &self,
        root: &Path,
        path: &str,
        comparison: DiffComparison,
        full_context: bool,
        stamp: &WorktreeFileDiffStamp,
    ) -> Option<FileDiff> {
        let root_key = path_key(root);
        let mut state = self
            .worktree_diff_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let pos = state.entries.iter().position(|entry| {
            entry.root_key == root_key
                && entry.path == path
                && entry.comparison == comparison
                && entry.full_context == full_context
                && entry.stamp == *stamp
        })?;
        let entry = state.entries.remove(pos)?;
        let cloned = entry.diff.clone();
        state.entries.push_back(entry);
        Some(cloned)
    }

    pub(crate) fn cache_worktree_diff(
        &self,
        root: &Path,
        comparison: DiffComparison,
        full_context: bool,
        stamp: WorktreeFileDiffStamp,
        diff: FileDiff,
    ) {
        let approx_bytes = match &diff.content {
            DiffContent::Text { patch, .. } => patch.len().saturating_add(128),
            DiffContent::Binary { summary } => summary.len().saturating_add(128),
            DiffContent::Limited { reason } => reason.len().saturating_add(128),
        };
        if approx_bytes > MAX_CACHED_WORKTREE_DIFF_TOTAL_BYTES / 2 {
            return;
        }
        let root_key = path_key(root);
        let path = diff.path.clone();
        let mut state = self
            .worktree_diff_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(pos) = state.entries.iter().position(|entry| {
            entry.root_key == root_key
                && entry.path == path
                && entry.comparison == comparison
                && entry.full_context == full_context
        }) {
            if let Some(removed) = state.entries.remove(pos) {
                state.total_bytes = state.total_bytes.saturating_sub(removed.approx_bytes);
            }
        }
        while state.entries.len() >= MAX_CACHED_WORKTREE_DIFFS
            || state.total_bytes.saturating_add(approx_bytes) > MAX_CACHED_WORKTREE_DIFF_TOTAL_BYTES
        {
            let Some(evicted) = state.entries.pop_front() else {
                break;
            };
            state.total_bytes = state.total_bytes.saturating_sub(evicted.approx_bytes);
        }
        state.total_bytes = state.total_bytes.saturating_add(approx_bytes);
        state.entries.push_back(CachedWorktreeDiff {
            root_key,
            path,
            comparison,
            full_context,
            stamp,
            diff,
            approx_bytes,
        });
    }

    pub(crate) fn run<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        stdin: Option<&[u8]>,
    ) -> Result<CommandOutput, ExecutorError> {
        self.run_with_env(cwd, args, stdin, &[])
    }

    fn build_command<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        piped_stdin: bool,
        extra_env: &[(&str, &str)],
    ) -> Result<Command, ExecutorError> {
        if !cwd.is_dir() {
            return Err(ExecutorError::WorkingDirectoryUnavailable {
                path: cwd.to_path_buf(),
            });
        }

        let mut command = Command::new(&self.program);
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        command.current_dir(cwd);
        let apply_safe_config = {
            #[cfg(test)]
            {
                self.inject_safe_config
            }
            #[cfg(not(test))]
            {
                true
            }
        };
        let mut env_config_overrides: Vec<(String, String)> = Vec::new();
        if apply_safe_config {
            command.args(safe_config::STATIC_SAFE_GIT_CONFIG_ARGS);
            let env_ctx = safe_config::EnvConfigContext::resolve(&self.env, extra_env);
            let local_overrides = self
                .local_config_cache
                .collect(cwd, &env_ctx)
                .map_err(|error| ExecutorError::UnsafeLocalConfig {
                    path: error.path,
                    reason: error.reason,
                })?;
            for (key, value) in local_overrides.iter() {
                if key.contains('=') {
                    env_config_overrides.push((key.clone(), value.clone()));
                } else {
                    command.arg("-c").arg(format!("{key}={value}"));
                }
            }
        }
        command
            .args(args)
            .stdin(if piped_stdin {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for name in REPOSITORY_ENV_VARS {
            command.env_remove(name);
        }
        command.envs(self.env.iter().map(|(key, value)| (key, value)));
        for (key, value) in extra_env {
            command.env(key, value);
        }
        if !env_config_overrides.is_empty() {
            command.env("GIT_CONFIG_COUNT", env_config_overrides.len().to_string());
            for (idx, (key, value)) in env_config_overrides.iter().enumerate() {
                command.env(format!("GIT_CONFIG_KEY_{idx}"), key);
                command.env(format!("GIT_CONFIG_VALUE_{idx}"), value);
            }
        }
        // 放在调用方自定义环境之后，确保宿主或调用方 locale 都不会改变 Git 消息语言。
        command.env_remove("LC_ALL");
        for (key, value) in GIT_MESSAGE_ENV_VARS {
            command.env(key, value);
        }
        Ok(command)
    }

    fn spawn_command<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        piped_stdin: bool,
        extra_env: &[(&str, &str)],
    ) -> Result<Child, ExecutorError> {
        let mut command = self.build_command(cwd, args, piped_stdin, extra_env)?;
        command.spawn().map_err(|source| ExecutorError::Spawn {
            program: self.program.clone(),
            source,
        })
    }

    fn spawn_with_draining_stderr<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
    ) -> Result<(Child, std::thread::JoinHandle<io::Result<Vec<u8>>>), ExecutorError> {
        let mut child = self.spawn_command(cwd, args, false, &[])?;
        let stderr = child
            .stderr
            .take()
            .expect("piped stderr must be available on spawned child");
        Ok((child, drain_stderr(stderr)))
    }

    pub(crate) fn run_with_env<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        stdin: Option<&[u8]>,
        extra_env: &[(&str, &str)],
    ) -> Result<CommandOutput, ExecutorError> {
        let mut child = self.spawn_command(cwd, args, stdin.is_some(), extra_env)?;

        let writer = match stdin {
            Some(input) => {
                let mut handle = child
                    .stdin
                    .take()
                    .expect("piped stdin must be available on spawned child");
                let input = input.to_vec();
                Some(std::thread::spawn(move || handle.write_all(&input)))
            }
            None => None,
        };

        let output = child
            .wait_with_output()
            .map_err(|source| ExecutorError::Wait { source })?;
        if let Some(writer) = writer {
            let write_result = writer
                .join()
                .map_err(|_| ExecutorError::StdinWriterPanicked)?;
            if output.status.success() {
                write_result.map_err(|source| ExecutorError::Stdin { source })?;
            }
        }

        Ok(CommandOutput {
            success: output.status.success(),
            exit_code: output.status.code(),
            stdout: output.stdout,
            stderr: output.stderr,
            stdout_truncated: false,
        })
    }

    pub(crate) fn run_with_stdout_limit<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        max_stdout_bytes: usize,
    ) -> Result<CommandOutput, ExecutorError> {
        let (mut child, stderr_reader) = self.spawn_with_draining_stderr(cwd, args)?;
        let mut stdout = child
            .stdout
            .take()
            .expect("piped stdout must be available on spawned child");

        let read_limit = max_stdout_bytes.saturating_add(1) as u64;
        let mut stdout_buf = Vec::new();
        if let Err(source) = stdout
            .by_ref()
            .take(read_limit)
            .read_to_end(&mut stdout_buf)
        {
            drop(stdout);
            abort_child(&mut child, stderr_reader);
            return Err(ExecutorError::Stdout { source });
        }
        let stdout_truncated = stdout_buf.len() > max_stdout_bytes;
        if stdout_truncated {
            stdout_buf.truncate(max_stdout_bytes);
        }
        drop(stdout);

        let stderr_reader = if stdout_truncated {
            kill_child_if_needed(&mut child, stderr_reader)?
        } else {
            stderr_reader
        };
        let (status, stderr_bytes) =
            wait_and_collect_stderr(&mut child, stderr_reader, stdout_truncated)?;
        Ok(CommandOutput {
            success: status.success(),
            exit_code: status.code(),
            stdout: stdout_buf,
            stderr: stderr_bytes,
            stdout_truncated,
        })
    }

    /// 以 NUL (`\0`) 分隔流式读取标准输出记录；使用独立线程排空 stderr 防止管道死锁，
    /// 当回调返回 `ControlFlow::Break(())` 时立即终止子进程并回收句柄。
    pub(crate) fn stream_nul_records<S, F>(
        &self,
        cwd: &Path,
        args: &[S],
        mut on_record: F,
    ) -> Result<StreamCommandOutput, ExecutorError>
    where
        S: AsRef<OsStr>,
        F: FnMut(&[u8]) -> ControlFlow<()>,
    {
        let (mut child, stderr_reader) = self.spawn_with_draining_stderr(cwd, args)?;
        let stdout = child
            .stdout
            .take()
            .expect("piped stdout must be available on spawned child");
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        let mut stopped_early = false;

        loop {
            buf.clear();
            match reader.read_until(0, &mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    let record = buf.strip_suffix(&[0]).unwrap_or(&buf);
                    if let ControlFlow::Break(()) = on_record(record) {
                        stopped_early = true;
                        break;
                    }
                }
                Err(source) => {
                    drop(reader);
                    abort_child(&mut child, stderr_reader);
                    return Err(ExecutorError::Stdout { source });
                }
            }
        }

        drop(reader);
        let stderr_reader = if stopped_early {
            kill_child_if_needed(&mut child, stderr_reader)?
        } else {
            stderr_reader
        };
        let (status, stderr_bytes) =
            wait_and_collect_stderr(&mut child, stderr_reader, stopped_early)?;
        Ok(StreamCommandOutput {
            success: status.success(),
            exit_code: status.code(),
            stderr: stderr_bytes,
            stopped_early,
        })
    }
}

#[cfg(test)]
mod tests;
