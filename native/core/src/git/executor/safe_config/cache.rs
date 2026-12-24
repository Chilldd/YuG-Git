use super::*;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
#[cfg(any(unix, test))]
use std::time::Duration;
use std::time::SystemTime;
#[cfg(unix)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::git::executor) struct FileMetaStamp {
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
    fn from_file_and_metadata(_file: &fs::File, meta: &fs::Metadata) -> Self {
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

    fn matches_path(&self, path: &Path, expected_len: u64) -> bool {
        let Ok(meta) = fs::metadata(path) else {
            return false;
        };
        if !meta.is_file() || meta.len() != expected_len {
            return false;
        }
        use std::os::unix::fs::MetadataExt;
        let current = Self {
            dev: meta.dev(),
            ino: meta.ino(),
            len: meta.len(),
            mtime_sec: meta.mtime(),
            mtime_nsec: meta.mtime_nsec(),
            ctime_sec: meta.ctime(),
            ctime_nsec: meta.ctime_nsec(),
        };
        *self == current
    }

    fn matches_open_file(&self, file: &fs::File, meta: &fs::Metadata) -> bool {
        *self == Self::from_file_and_metadata(file, meta)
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

    pub(in crate::git::executor) fn capture_path(path: &Path) -> Option<Option<Self>> {
        match fs::metadata(path) {
            Ok(meta) if meta.is_file() => {
                use std::os::unix::fs::MetadataExt;
                Some(Some(Self {
                    dev: meta.dev(),
                    ino: meta.ino(),
                    len: meta.len(),
                    mtime_sec: meta.mtime(),
                    mtime_nsec: meta.mtime_nsec(),
                    ctime_sec: meta.ctime(),
                    ctime_nsec: meta.ctime_nsec(),
                }))
            }
            Ok(_) => None,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some(None),
            Err(_) => None,
        }
    }

    fn is_trusted(&self) -> bool {
        true
    }
}

#[cfg(windows)]
mod win_meta;

#[cfg(windows)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::git::executor) struct FileMetaStamp(Option<win_meta::WinFileMetaStamp>);

#[cfg(windows)]
impl FileMetaStamp {
    fn from_file_and_metadata(file: &fs::File, _meta: &fs::Metadata) -> Self {
        Self(win_meta::WinFileMetaStamp::from_file(file))
    }

    fn matches_path(&self, path: &Path, expected_len: u64) -> bool {
        let Some(expected) = self.0 else {
            return false;
        };
        if !expected.is_trusted() || expected.len() != expected_len {
            return false;
        }
        let Some(current) = win_meta::WinFileMetaStamp::from_path(path) else {
            return false;
        };
        current.is_regular_file() && current == expected
    }

    fn matches_open_file(&self, file: &fs::File, _meta: &fs::Metadata) -> bool {
        match (self.0, win_meta::WinFileMetaStamp::from_file(file)) {
            (Some(expected), Some(current)) => expected == current,
            _ => false,
        }
    }

    fn racy_until(&self) -> Option<SystemTime> {
        self.0.and_then(|stamp| stamp.racy_until())
    }

    pub(in crate::git::executor) fn capture_path(path: &Path) -> Option<Option<Self>> {
        if let Some(stamp) = win_meta::WinFileMetaStamp::from_path(path) {
            return (stamp.is_regular_file() && stamp.is_trusted())
                .then_some(Some(Self(Some(stamp))));
        }
        match fs::metadata(path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some(None),
            _ => None,
        }
    }

    fn is_trusted(&self) -> bool {
        self.0.is_some_and(|stamp| stamp.is_trusted())
    }
}

#[cfg(not(any(unix, windows)))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::git::executor) struct FileMetaStamp;

#[cfg(not(any(unix, windows)))]
impl FileMetaStamp {
    pub(in crate::git::executor) fn capture_path(_path: &Path) -> Option<Option<Self>> {
        None
    }
    fn from_file_and_metadata(_file: &fs::File, _meta: &fs::Metadata) -> Self {
        Self
    }

    fn matches_path(&self, _path: &Path, _expected_len: u64) -> bool {
        false
    }

    fn matches_open_file(&self, _file: &fs::File, _meta: &fs::Metadata) -> bool {
        true
    }

    fn racy_until(&self) -> Option<SystemTime> {
        None
    }

    fn is_trusted(&self) -> bool {
        false
    }
}

#[derive(Debug)]
pub(super) struct FileContentProbe {
    hash: (u64, u64),
    stamp: FileMetaStamp,
    racy_until: Option<SystemTime>,
    settled: AtomicBool,
}

#[derive(Debug)]
pub(super) enum PathFingerprint {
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

    fn from_file_read(file: &fs::File, meta: &fs::Metadata, bytes: &[u8]) -> Self {
        let len = bytes.len() as u64;
        let stamp = FileMetaStamp::from_file_and_metadata(file, meta);
        let racy_until = stamp.racy_until();
        let settled = stamp.is_trusted()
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

pub(super) type ConfigProbes = HashMap<PathBuf, Option<PathFingerprint>>;

/// 按工作树缓存仓库本地危险配置的扫描结果。
///
/// 每次复用前都会核对扫描期间接触过的路径状态（含缺失路径、`.git` 链接、`commondir`、全局 hooks 配置及实际读取文件）。
/// Unix 与 Windows NTFS 在文件越过时间戳竞态窗口后通过强元数据指纹（Unix `(dev, ino, len, mtime, ctime)` /
/// Windows `(volume_serial, file_index, len, creation_time, last_write_time, change_time)`）走 O(1) 纯元数据快路径；
/// 处于竞态窗口、时钟异常或不支持独立 `ChangeTime` 的文件系统保守回退至内容哈希校验，
/// 确保等长改写并恢复 `mtime` 或原子替换都会触发重新扫描。
#[derive(Debug, Default)]
pub(in crate::git::executor) struct LocalOverrideConfigCache {
    entries: Mutex<HashMap<PathBuf, Arc<CachedLocalOverrides>>>,
}

#[derive(Debug)]
struct CachedLocalOverrides {
    overrides: LocalOverrideArgs,
    probes: ConfigProbes,
    env_ctx: EnvConfigContext,
}

impl LocalOverrideConfigCache {
    pub(in crate::git::executor) fn collect(
        &self,
        cwd: &Path,
        env_ctx: &EnvConfigContext,
    ) -> Result<LocalOverrideArgs, SafeConfigError> {
        let cached = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(cwd)
            .cloned();
        if let Some(entry) = cached {
            if entry.env_ctx == *env_ctx && probes_are_fresh(&entry.probes) {
                return Ok(Arc::clone(&entry.overrides));
            }
        }

        let mut probes = HashMap::new();
        let overrides = Arc::new(build_local_override_configs(cwd, env_ctx, &mut probes)?);
        let entry = Arc::new(CachedLocalOverrides {
            overrides: Arc::clone(&overrides),
            probes,
            env_ctx: env_ctx.clone(),
        });
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !entries.contains_key(cwd) && entries.len() >= MAX_CACHED_WORKTREES {
            entries.clear();
        }
        entries.insert(cwd.to_path_buf(), entry);
        Ok(overrides)
    }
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
            if probe.stamp.is_trusted() && probe.settled.load(Ordering::Relaxed) {
                return probe.stamp.matches_path(path, *len);
            }
            if probe.stamp.is_trusted() && !probe.stamp.matches_path(path, *len) {
                return false;
            }
            // 竞态窗口、时钟异常或不支持强元数据校验的文件系统保守回退到基于同一句柄的内容哈希校验。
            let Ok(mut file) = fs::File::open(path) else {
                return false;
            };
            let Ok(open_meta) = file.metadata() else {
                return false;
            };
            if !open_meta.is_file() || open_meta.len() != *len {
                return false;
            }
            if probe.stamp.is_trusted() && !probe.stamp.matches_open_file(&file, &open_meta) {
                return false;
            }
            let mut bytes = Vec::new();
            if file
                .by_ref()
                .take(len.saturating_add(1))
                .read_to_end(&mut bytes)
                .is_err()
            {
                return false;
            }
            if bytes.len() as u64 != *len || hash_bytes(&bytes) != probe.hash {
                return false;
            }
            if probe.stamp.is_trusted()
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

pub(super) fn probe_path(path: &Path, probes: &mut ConfigProbes) -> Option<fs::Metadata> {
    let meta = fs::metadata(path).ok();
    let fingerprint = meta.as_ref().map(PathFingerprint::from_metadata_only);
    probes.insert(path.to_path_buf(), fingerprint);
    meta
}

pub(super) enum ReadBoundedOutcome {
    Missing,
    TooLarge(u64),
    NotRegularFile,
    IoError(std::io::Error),
    Ok(Vec<u8>),
}

pub(super) fn read_probed_file_bounded(
    path: &Path,
    max_bytes: u64,
    probes: &mut ConfigProbes,
) -> ReadBoundedOutcome {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            probes.insert(path.to_path_buf(), None);
            return ReadBoundedOutcome::Missing;
        }
        Err(error) => return ReadBoundedOutcome::IoError(error),
    };
    let meta = match file.metadata() {
        Ok(meta) => meta,
        Err(error) => return ReadBoundedOutcome::IoError(error),
    };
    if !meta.is_file() {
        probes.insert(
            path.to_path_buf(),
            Some(PathFingerprint::from_metadata_only(&meta)),
        );
        return ReadBoundedOutcome::NotRegularFile;
    }
    if meta.len() > max_bytes {
        return ReadBoundedOutcome::TooLarge(meta.len());
    }
    let mut bytes = Vec::new();
    if let Err(error) = file
        .by_ref()
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
    {
        return ReadBoundedOutcome::IoError(error);
    }
    if bytes.len() as u64 > max_bytes {
        return ReadBoundedOutcome::TooLarge(bytes.len() as u64);
    }
    probes.insert(
        path.to_path_buf(),
        Some(PathFingerprint::from_file_read(&file, &meta, &bytes)),
    );
    ReadBoundedOutcome::Ok(bytes)
}

#[cfg(test)]
fn read_probed_file(path: &Path, probes: &mut ConfigProbes) -> Option<Vec<u8>> {
    match read_probed_file_bounded(path, MAX_CONFIG_FILE_BYTES, probes) {
        ReadBoundedOutcome::Ok(bytes) => Some(bytes),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
                if cfg!(not(any(unix, windows))) {
                    assert!(probe.racy_until.is_none());
                    assert!(!probe.settled.load(Ordering::Relaxed));
                }
            }
            other => panic!("unexpected fingerprint: {other:?}"),
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn metadata_fast_path_settles_and_invalidates_on_change_time_or_rename() {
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
        let env_ctx = EnvConfigContext::from_process_env();
        let first = cache.collect(repo, &env_ctx).expect("first collect");
        // 等待越过亚秒级竞态窗口（50ms），确认缓存进入 O(1) 纯元数据稳态。
        std::thread::sleep(Duration::from_millis(80));
        assert!(Arc::ptr_eq(
            &first,
            &cache.collect(repo, &env_ctx).expect("settled collect")
        ));
        let entry = cache.entries.lock().unwrap().get(repo).cloned().unwrap();
        match entry.probes.get(&config) {
            Some(Some(PathFingerprint::File {
                content: Some(probe),
                ..
            })) => {
                if probe.stamp.is_trusted() {
                    assert!(probe.settled.load(Ordering::Relaxed));
                }
            }
            other => panic!("unexpected fingerprint: {other:?}"),
        }

        // 等长改写并恢复 mtime，Unix ctime / Windows NTFS ChangeTime 变化必须触发立即失效。
        fs::write(&config, v2).expect("write v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&config)
            .unwrap()
            .set_modified(orig_mtime)
            .expect("restore mtime");
        let after_rewrite = cache.collect(repo, &env_ctx).expect("after rewrite");
        assert!(after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.other.clean"));

        // 原子 rename 替换同长同 mtime 文件，ino/file_index 或 ChangeTime 变化必须触发立即失效。
        let tmp = git_dir.join("config.tmp");
        fs::write(&tmp, v3).expect("write tmp");
        fs::OpenOptions::new()
            .write(true)
            .open(&tmp)
            .unwrap()
            .set_modified(orig_mtime)
            .expect("restore tmp mtime");
        fs::rename(&tmp, &config).expect("rename config");
        let after_rename = cache.collect(repo, &env_ctx).expect("after rename");
        assert!(after_rename
            .iter()
            .any(|(key, _)| key == "filter.third.clean"));
    }
}
