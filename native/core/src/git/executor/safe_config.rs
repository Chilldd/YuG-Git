use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(any(unix, test))]
use std::time::Duration;
use std::time::SystemTime;

/// 每次调用 Git 子进程时静态注入的安全 `-c` 参数，阻断仓库级 `.git/config` 中常见的命令执行入口。
///
/// `core.hooksPath` 由动态安全扫描层始终显式注入（未配置受信任全局 hooks 目录时固定为系统空设备，
/// 以同时阻断默认 `.git/hooks` 脚本与仓库级 `core.hooksPath`）；`credential.helper`、`core.sshCommand`
/// 与 `gpg.*` 仅在仓库本地配置显式定义时覆盖，以保留用户全局安全配置。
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

#[cfg(windows)]
const NULL_HOOKS_PATH: &str = "NUL";
#[cfg(not(windows))]
const NULL_HOOKS_PATH: &str = "/dev/null";

const MAX_ANCESTOR_SEARCH_DEPTH: usize = 64;
const MAX_INCLUDE_DEPTH: usize = 16;
const MAX_CONFIG_FILE_BYTES: u64 = 1024 * 1024;
const MAX_GITDIR_POINTER_BYTES: u64 = 64 * 1024;
const MAX_CACHED_WORKTREES: usize = 64;

type LocalOverrideArgs = Arc<Vec<(String, String)>>;

#[derive(Debug, Clone)]
pub(super) struct SafeConfigError {
    pub path: PathBuf,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct EnvConfigContext {
    home: Option<OsString>,
    git_config_global: Option<OsString>,
    xdg_config_home: Option<OsString>,
}

impl EnvConfigContext {
    pub(super) fn resolve(cli_env: &[(OsString, OsString)], extra_env: &[(&str, &str)]) -> Self {
        let lookup = |name: &str| -> Option<OsString> {
            if let Some((_, value)) = extra_env.iter().rev().find(|(k, _)| *k == name) {
                return Some(OsString::from(value));
            }
            if let Some((_, value)) = cli_env
                .iter()
                .rev()
                .find(|(k, _)| k.as_os_str() == OsStr::new(name))
            {
                return Some(value.clone());
            }
            std::env::var_os(name)
        };
        let home = lookup("HOME").or_else(|| lookup("USERPROFILE"));
        Self {
            home,
            git_config_global: lookup("GIT_CONFIG_GLOBAL"),
            xdg_config_home: lookup("XDG_CONFIG_HOME"),
        }
    }

    #[cfg(test)]
    fn from_process_env() -> Self {
        Self::resolve(&[], &[])
    }
}

#[cfg(unix)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct FileMetaStamp {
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

    pub(super) fn capture_path(path: &Path) -> Option<Option<Self>> {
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
mod win_meta {
    use std::ffi::c_void;
    use std::fs::File;
    use std::mem::MaybeUninit;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, RawHandle};
    use std::path::Path;
    use std::time::{Duration, SystemTime};

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = (-1_isize) as Handle;
    const FILE_READ_ATTRIBUTES: u32 = 0x0000_0080;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_SHARE_DELETE: u32 = 0x0000_0004;
    const OPEN_EXISTING: u32 = 3;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
    const FILE_ATTRIBUTE_DEVICE: u32 = 0x0000_0040;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_BASIC_INFO_CLASS: i32 = 0;
    // Windows FILETIME 纪元（1601-01-01）到 Unix 纪元（1970-01-01）的 100ns 刻度差。
    const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    struct ByHandleFileInformation {
        dw_file_attributes: u32,
        ft_creation_time: FileTime,
        ft_last_access_time: FileTime,
        ft_last_write_time: FileTime,
        dw_volume_serial_number: u32,
        n_file_size_high: u32,
        n_file_size_low: u32,
        n_number_of_links: u32,
        n_file_index_high: u32,
        n_file_index_low: u32,
    }

    #[repr(C)]
    struct FileBasicInfo {
        creation_time: i64,
        last_access_time: i64,
        last_write_time: i64,
        change_time: i64,
        file_attributes: u32,
    }

    extern "system" {
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *mut c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: Handle,
        ) -> Handle;
        fn CloseHandle(h_object: Handle) -> i32;
        fn GetFileInformationByHandle(
            h_file: Handle,
            lp_file_information: *mut ByHandleFileInformation,
        ) -> i32;
        fn GetFileInformationByHandleEx(
            h_file: Handle,
            file_information_class: i32,
            lp_file_information: *mut c_void,
            dw_buffer_size: u32,
        ) -> i32;
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(super) struct WinFileMetaStamp {
        volume_serial: u32,
        file_index: u64,
        len: u64,
        creation_time: i64,
        last_write_time: i64,
        change_time: i64,
        is_regular_file: bool,
        trusted: bool,
    }

    impl WinFileMetaStamp {
        fn from_handle(handle: RawHandle) -> Option<Self> {
            let h = handle as Handle;
            let mut info = MaybeUninit::<ByHandleFileInformation>::uninit();
            if unsafe { GetFileInformationByHandle(h, info.as_mut_ptr()) } == 0 {
                return None;
            }
            let info = unsafe { info.assume_init() };

            let mut basic = MaybeUninit::<FileBasicInfo>::uninit();
            let ok_basic = unsafe {
                GetFileInformationByHandleEx(
                    h,
                    FILE_BASIC_INFO_CLASS,
                    basic.as_mut_ptr().cast::<c_void>(),
                    std::mem::size_of::<FileBasicInfo>() as u32,
                )
            };
            if ok_basic == 0 {
                return None;
            }
            let basic = unsafe { basic.assume_init() };

            let file_index =
                (u64::from(info.n_file_index_high) << 32) | u64::from(info.n_file_index_low);
            let len = (u64::from(info.n_file_size_high) << 32) | u64::from(info.n_file_size_low);
            let is_regular_file =
                (info.dw_file_attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_DEVICE)) == 0;
            // 仅在文件系统提供有效卷序列号、文件索引与 NTFS ChangeTime 时启用元数据快路径；
            // FAT32 或不支持独立 ChangeTime 的网络文件系统自动回退至内容哈希。
            let trusted = is_regular_file
                && info.dw_volume_serial_number != 0
                && file_index != 0
                && basic.change_time > WINDOWS_TO_UNIX_EPOCH_100NS;
            Some(Self {
                volume_serial: info.dw_volume_serial_number,
                file_index,
                len,
                creation_time: basic.creation_time,
                last_write_time: basic.last_write_time,
                change_time: basic.change_time,
                is_regular_file,
                trusted,
            })
        }

        pub(super) fn from_file(file: &File) -> Option<Self> {
            Self::from_handle(file.as_raw_handle())
        }

        pub(super) fn from_path(path: &Path) -> Option<Self> {
            let wide: Vec<u16> = path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    FILE_READ_ATTRIBUTES,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    std::ptr::null_mut(),
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL | FILE_FLAG_BACKUP_SEMANTICS,
                    std::ptr::null_mut(),
                )
            };
            if handle == INVALID_HANDLE_VALUE || handle.is_null() {
                return None;
            }
            let stamp = Self::from_handle(handle as RawHandle);
            unsafe {
                CloseHandle(handle);
            }
            stamp
        }

        pub(super) fn is_trusted(&self) -> bool {
            self.trusted
        }

        pub(super) fn len(&self) -> u64 {
            self.len
        }

        pub(super) fn is_regular_file(&self) -> bool {
            self.is_regular_file
        }

        pub(super) fn racy_until(&self) -> Option<SystemTime> {
            if !self.trusted {
                return None;
            }
            let ticks_since_unix = self.change_time.checked_sub(WINDOWS_TO_UNIX_EPOCH_100NS)?;
            if ticks_since_unix < 0 {
                return None;
            }
            let secs = (ticks_since_unix / 10_000_000) as u64;
            let subsec_100ns = (ticks_since_unix % 10_000_000) as u32;
            let nanos = subsec_100ns * 100;
            let window = if subsec_100ns != 0 {
                Duration::from_millis(50)
            } else {
                Duration::from_secs(2)
            };
            SystemTime::UNIX_EPOCH
                .checked_add(Duration::new(secs, nanos))?
                .checked_add(window)
        }
    }
}

#[cfg(windows)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct FileMetaStamp(Option<win_meta::WinFileMetaStamp>);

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

    pub(super) fn capture_path(path: &Path) -> Option<Option<Self>> {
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
pub(super) struct FileMetaStamp;

#[cfg(not(any(unix, windows)))]
impl FileMetaStamp {
    pub(super) fn capture_path(_path: &Path) -> Option<Option<Self>> {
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

type ConfigProbes = HashMap<PathBuf, Option<PathFingerprint>>;

/// 按工作树缓存仓库本地危险配置的扫描结果。
///
/// 每次复用前都会核对扫描期间接触过的路径状态（含缺失路径、`.git` 链接、`commondir`、全局 hooks 配置及实际读取文件）。
/// Unix 与 Windows NTFS 在文件越过时间戳竞态窗口后通过强元数据指纹（Unix `(dev, ino, len, mtime, ctime)` /
/// Windows `(volume_serial, file_index, len, creation_time, last_write_time, change_time)`）走 O(1) 纯元数据快路径；
/// 处于竞态窗口、时钟异常或不支持独立 `ChangeTime` 的文件系统保守回退至内容哈希校验，
/// 确保等长改写并恢复 `mtime` 或原子替换都会触发重新扫描。
#[derive(Debug, Default)]
pub(super) struct LocalOverrideConfigCache {
    entries: Mutex<HashMap<PathBuf, Arc<CachedLocalOverrides>>>,
}

#[derive(Debug)]
struct CachedLocalOverrides {
    overrides: LocalOverrideArgs,
    probes: ConfigProbes,
    env_ctx: EnvConfigContext,
}

impl LocalOverrideConfigCache {
    pub(super) fn collect(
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

fn probe_path(path: &Path, probes: &mut ConfigProbes) -> Option<fs::Metadata> {
    let meta = fs::metadata(path).ok();
    let fingerprint = meta.as_ref().map(PathFingerprint::from_metadata_only);
    probes.insert(path.to_path_buf(), fingerprint);
    meta
}

enum ReadBoundedOutcome {
    Missing,
    TooLarge(u64),
    NotRegularFile,
    IoError(std::io::Error),
    Ok(Vec<u8>),
}

fn read_probed_file_bounded(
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

#[derive(Default)]
struct LocalDangerousConfig {
    filter_names: BTreeSet<String>,
    diff_drivers: BTreeSet<String>,
    merge_drivers: BTreeSet<String>,
    remote_uploadpack: BTreeSet<String>,
    remote_receivepack: BTreeSet<String>,
    remote_proxy: BTreeSet<String>,
    remote_vcs: BTreeSet<String>,
    credential_subsections: BTreeSet<Option<String>>,
    has_ssh_command: bool,
    has_gpg_program: bool,
    gpg_format_programs: BTreeSet<String>,
    gpg_default_key_commands: BTreeSet<String>,
    last_hooks_path: Option<String>,
}

/// 扫描 `cwd` 所在仓库的本地配置文件（含 `commondir/config`、`config.worktree` 及 `include`/`includeIf`），
/// 生成用于覆盖仓库级危险命令配置的 `(key, value)` 列表。
///
/// 对超限或无法安全读取的仓库本地配置采用 fail-closed 策略直接报错；
/// 同时始终显式注入 `core.hooksPath`（受信任全局绝对路径或系统空设备），阻断 `.git/hooks` 与仓库级 hooks 配置。
fn build_local_override_configs(
    cwd: &Path,
    env_ctx: &EnvConfigContext,
    probes: &mut ConfigProbes,
) -> Result<Vec<(String, String)>, SafeConfigError> {
    let home = env_ctx.home.as_deref();
    let discovered = discover_local_git_dirs(cwd, probes);

    let mut found = LocalDangerousConfig::default();
    let mut repo_boundaries: Vec<PathBuf> = vec![cwd.to_path_buf()];

    if let Some((ref worktree_root, ref git_dir, ref git_common_dir)) = discovered {
        if let Some(root) = worktree_root {
            repo_boundaries.push(root.clone());
        }
        repo_boundaries.push(git_dir.clone());
        repo_boundaries.push(git_common_dir.clone());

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
            scan_config_file(
                &config_path,
                0,
                home,
                true,
                &mut visited,
                &mut found,
                probes,
            )?;
        }
    }

    let trusted_global_hooks = resolve_trusted_global_hooks_path(env_ctx, &repo_boundaries, probes);

    let mut overrides = Vec::new();
    overrides.push((
        "core.hooksPath".to_owned(),
        trusted_global_hooks.unwrap_or_else(|| NULL_HOOKS_PATH.to_owned()),
    ));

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
    for name in found.remote_vcs {
        overrides.push((format!("remote.{name}.vcs"), String::new()));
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
    if found.has_gpg_program {
        overrides.push(("gpg.program".to_owned(), String::new()));
    }
    for format in found.gpg_format_programs {
        overrides.push((format!("gpg.{format}.program"), String::new()));
    }
    for format in found.gpg_default_key_commands {
        overrides.push((format!("gpg.{format}.defaultKeyCommand"), String::new()));
    }
    Ok(overrides)
}

fn resolve_trusted_global_hooks_path(
    env_ctx: &EnvConfigContext,
    repo_boundaries: &[PathBuf],
    probes: &mut ConfigProbes,
) -> Option<String> {
    let home = env_ctx.home.as_deref();
    let mut candidates = Vec::new();
    if let Some(explicit) = env_ctx.git_config_global.as_deref() {
        if explicit.is_empty() {
            return None;
        }
        candidates.push(PathBuf::from(explicit));
    } else {
        if let Some(xdg) = env_ctx.xdg_config_home.as_deref().filter(|v| !v.is_empty()) {
            candidates.push(PathBuf::from(xdg).join("git").join("config"));
        } else if let Some(home_dir) = home {
            candidates.push(
                PathBuf::from(home_dir)
                    .join(".config")
                    .join("git")
                    .join("config"),
            );
        }
        if let Some(home_dir) = home {
            candidates.push(PathBuf::from(home_dir).join(".gitconfig"));
        }
    }

    let mut global_found = LocalDangerousConfig::default();
    let mut visited = HashSet::new();
    for path in candidates {
        // 全局配置扫描失败时保守降级为禁用 hooks，不阻断仓库操作。
        let _ = scan_config_file(
            &path,
            0,
            home,
            false,
            &mut visited,
            &mut global_found,
            probes,
        );
    }

    let raw = global_found.last_hooks_path?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let resolved = if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        PathBuf::from(home?).join(rest)
    } else {
        let p = PathBuf::from(trimmed);
        if !p.is_absolute() {
            // 拒绝相对路径，防止全局相对 hooksPath 解析到不可信仓库目录内。
            return None;
        }
        p
    };
    if !resolved.is_absolute() {
        return None;
    }
    let canonical_hooks = fs::canonicalize(&resolved).ok();
    for boundary in repo_boundaries {
        if path_is_inside_boundary(&resolved, boundary) {
            return None;
        }
        if let (Some(ref ch), Ok(cb)) = (&canonical_hooks, fs::canonicalize(boundary)) {
            if path_is_inside_boundary(ch, &cb) {
                return None;
            }
        }
    }
    Some(resolved.to_string_lossy().into_owned())
}

fn path_is_inside_boundary(candidate: &Path, boundary: &Path) -> bool {
    #[cfg(windows)]
    {
        let c = candidate.to_string_lossy().to_lowercase();
        let b = boundary.to_string_lossy().to_lowercase();
        let c_norm = c.trim_end_matches(['\\', '/']);
        let b_norm = b.trim_end_matches(['\\', '/']);
        if c_norm == b_norm {
            return true;
        }
        c_norm.starts_with(b_norm)
            && matches!(
                c_norm.as_bytes().get(b_norm.len()),
                Some(b'\\') | Some(b'/')
            )
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(boundary)
    }
}

fn discover_local_git_dirs(
    cwd: &Path,
    probes: &mut ConfigProbes,
) -> Option<(Option<PathBuf>, PathBuf, PathBuf)> {
    let mut current = Some(cwd);
    let mut depth = 0usize;
    let mut resolved: Option<(Option<PathBuf>, PathBuf)> = None;

    while let Some(dir) = current {
        if depth >= MAX_ANCESTOR_SEARCH_DEPTH {
            break;
        }
        depth += 1;

        let dot_git = dir.join(".git");
        if let Some(meta) = probe_path(&dot_git, probes) {
            if meta.is_dir() {
                resolved = Some((Some(dir.to_path_buf()), dot_git));
                break;
            }
            if meta.is_file() {
                if let Some(target) = parse_gitdir_file(&dot_git, dir, probes) {
                    resolved = Some((Some(dir.to_path_buf()), target));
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
                resolved = Some((None, dir.to_path_buf()));
                break;
            }
        }
        current = dir.parent();
    }

    let (worktree_root, git_dir) = resolved?;
    let common_dir = resolve_common_dir(&git_dir, probes);
    Some((worktree_root, git_dir, common_dir))
}

fn parse_gitdir_file(
    dot_git_file: &Path,
    base_dir: &Path,
    probes: &mut ConfigProbes,
) -> Option<PathBuf> {
    let ReadBoundedOutcome::Ok(raw) =
        read_probed_file_bounded(dot_git_file, MAX_GITDIR_POINTER_BYTES, probes)
    else {
        return None;
    };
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
    let ReadBoundedOutcome::Ok(raw) =
        read_probed_file_bounded(&commondir_file, MAX_GITDIR_POINTER_BYTES, probes)
    else {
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
    strict: bool,
    visited: &mut HashSet<PathBuf>,
    found: &mut LocalDangerousConfig,
    probes: &mut ConfigProbes,
) -> Result<(), SafeConfigError> {
    let Some(meta) = probe_path(path, probes) else {
        return Ok(());
    };
    if depth > MAX_INCLUDE_DEPTH {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: format!("include 嵌套层级超过安全上限（{MAX_INCLUDE_DEPTH} 层）"),
            })
        } else {
            Ok(())
        };
    }
    if !meta.is_file() {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: "配置文件不是普通文件，无法安全扫描".to_owned(),
            })
        } else {
            Ok(())
        };
    }
    if meta.len() > MAX_CONFIG_FILE_BYTES {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: format!(
                    "配置文件体积超过安全扫描上限（{} 字节 > {} 字节）",
                    meta.len(),
                    MAX_CONFIG_FILE_BYTES
                ),
            })
        } else {
            Ok(())
        };
    }
    let visit_key = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visited.insert(visit_key) {
        return Ok(());
    }
    let bytes = match read_probed_file_bounded(path, MAX_CONFIG_FILE_BYTES, probes) {
        ReadBoundedOutcome::Ok(bytes) => bytes,
        ReadBoundedOutcome::Missing => return Ok(()),
        ReadBoundedOutcome::TooLarge(size) => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: format!(
                        "配置文件体积超过安全扫描上限（{size} 字节 > {MAX_CONFIG_FILE_BYTES} 字节）"
                    ),
                })
            } else {
                Ok(())
            };
        }
        ReadBoundedOutcome::NotRegularFile => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: "配置文件不是普通文件，无法安全扫描".to_owned(),
                })
            } else {
                Ok(())
            };
        }
        ReadBoundedOutcome::IoError(error) => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: format!("读取配置文件失败：{error}"),
                })
            } else {
                Ok(())
            };
        }
    };
    let text = String::from_utf8_lossy(&bytes);
    let includes = parse_config_text(&text, found);
    // 本地风险排查需要覆盖所有条件分支。全局钩子只信任直接声明，
    // 不能把未判断条件的 includeIf 当作当前仓库已启用的配置。
    if !strict {
        return Ok(());
    }

    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    for include_raw in includes {
        if let Some(include_path) = resolve_include_path(base_dir, &include_raw, home) {
            scan_config_file(
                &include_path,
                depth + 1,
                home,
                strict,
                visited,
                found,
                probes,
            )?;
        }
    }
    Ok(())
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
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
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

        let mut invalid_header = false;
        while line.starts_with('[') {
            if let Some((header, remainder)) = parse_section_header(line) {
                record_section(&header, found);
                current_section = Some(header);
                line = remainder.trim_start();
            } else {
                invalid_header = true;
                break;
            }
        }
        if invalid_header || line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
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
        "core" if header.subsection.is_none() && key == "hookspath" => {
            found.last_hooks_path = Some(value.to_owned());
        }
        "gpg" => match (&header.subsection, key) {
            (None, "program") => {
                found.has_gpg_program = true;
            }
            (Some(sub), "program") if !sub.is_empty() => {
                found.gpg_format_programs.insert(sub.clone());
            }
            (Some(sub), "defaultkeycommand") if !sub.is_empty() => {
                found.gpg_default_key_commands.insert(sub.clone());
            }
            _ => {}
        },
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
                    "vcs" => {
                        found.remote_vcs.insert(sub.clone());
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
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-') {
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
    fn global_hooks_do_not_follow_unmatched_conditional_includes() {
        let dir = tempfile::tempdir().unwrap();
        let global = dir.path().join("global");
        fs::write(
            &global,
            "[includeIf \"onbranch:other\"]\n path = other.cfg\n",
        )
        .unwrap();
        fs::write(
            dir.path().join("other.cfg"),
            "[core]\n hooksPath = ~/other-hooks\n",
        )
        .unwrap();
        let env = EnvConfigContext {
            home: Some(dir.path().as_os_str().to_owned()),
            git_config_global: Some(global.into_os_string()),
            xdg_config_home: None,
        };
        assert_eq!(
            resolve_trusted_global_hooks_path(&env, &[], &mut ConfigProbes::new()),
            None
        );
    }

    #[test]
    fn parses_quoted_legacy_inline_and_included_dangerous_sections() {
        let mut found = LocalDangerousConfig::default();
        let text = "\u{feff}[core][filter \"CaNaRy\"]\n    clean = echo pwned\n    required = true\n[core]\n    fsmonitor = evil-fsmon\n    sshCommand = evil-ssh\n[filter.legacy] clean = echo legacy\n[diff \"bin\"]\n    textconv = echo textconv\n[merge \"custom\"]\n    driver = echo merge\n[remote \"origin\"]\n    uploadpack = evil-upload\n    receivepack = evil-receive\n    proxy = evil-proxy\n    vcs = customvcs\n[gpg]\n    program = evil-gpg\n[gpg \"ssh\"]\n    program = evil-ssh-sign\n    defaultKeyCommand = evil-key-cmd\n[gpg.x509]\n    program = evil-x509\n[credential]\n    helper = !evil-cred\n[credential \"https://example.com\"]\n    helper = !evil-cred-2\n[include]\n    path = extra.gitconfig\n[includeIf \"onbranch:main\"]\n    path = \"branch-extra.gitconfig\"\n";
        let includes = parse_config_text(text, &mut found);
        assert!(found.filter_names.contains("CaNaRy"));
        assert!(found.filter_names.contains("legacy"));
        assert!(found.diff_drivers.contains("bin"));
        assert!(found.merge_drivers.contains("custom"));
        assert!(found.remote_uploadpack.contains("origin"));
        assert!(found.remote_receivepack.contains("origin"));
        assert!(found.remote_proxy.contains("origin"));
        assert!(found.remote_vcs.contains("origin"));
        assert!(found.has_ssh_command);
        assert!(found.has_gpg_program);
        assert!(found.gpg_format_programs.contains("ssh"));
        assert!(found.gpg_format_programs.contains("x509"));
        assert!(found.gpg_default_key_commands.contains("ssh"));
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
        let env_ctx = EnvConfigContext::from_process_env();
        let first = cache.collect(repo, &env_ctx).expect("first collect");
        assert!(first.iter().any(|(key, _)| key == "filter.first.clean"));
        assert!(!first.iter().any(|(key, _)| key == "filter.included.clean"));
        assert!(Arc::ptr_eq(
            &first,
            &cache.collect(repo, &env_ctx).expect("cached collect")
        ));

        fs::write(&included, "[filter \"included\"]\n\tclean = echo pwn\n")
            .expect("write included config");
        let after_include = cache.collect(repo, &env_ctx).expect("after include");
        assert!(after_include
            .iter()
            .any(|(key, _)| key == "filter.included.clean"));

        fs::write(
            &config,
            "[filter \"replaced\"]\n\tclean = echo pwn\n[core]\n\tsshCommand = evil-ssh\n",
        )
        .expect("rewrite config");
        let after_rewrite = cache.collect(repo, &env_ctx).expect("after rewrite");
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
    fn scanner_fails_closed_on_oversized_config_and_excessive_include_depth() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");

        let mut oversized = vec![b'#'; (MAX_CONFIG_FILE_BYTES as usize) + 64];
        oversized.extend_from_slice(b"\n[filter \"hidden\"]\n\tclean = echo hidden\n");
        fs::write(&config, &oversized).expect("write oversized config");

        let cache = LocalOverrideConfigCache::default();
        let env_ctx = EnvConfigContext::from_process_env();
        let err = cache
            .collect(repo, &env_ctx)
            .expect_err("oversized repo-local config must fail closed");
        assert!(err.reason.contains("安全扫描上限"));

        // 构造超过 MAX_INCLUDE_DEPTH 层的嵌套 include 链，同样必须 fail-closed。
        fs::write(&config, "[include]\n\tpath = inc_0.cfg\n").expect("write root include");
        for i in 0..=(MAX_INCLUDE_DEPTH + 1) {
            let inc_path = git_dir.join(format!("inc_{i}.cfg"));
            let body = if i <= MAX_INCLUDE_DEPTH {
                format!("[include]\n\tpath = inc_{}.cfg\n", i + 1)
            } else {
                "[filter \"deep\"]\n\tclean = echo deep\n".to_owned()
            };
            fs::write(&inc_path, body).expect("write include level");
        }
        let depth_err = cache
            .collect(repo, &env_ctx)
            .expect_err("include chain exceeding limit must fail closed");
        assert!(depth_err.reason.contains("嵌套层级"));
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
        let env_ctx = EnvConfigContext::from_process_env();
        let first = cache.collect(repo, &env_ctx).expect("first collect");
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

        let after_config = cache.collect(repo, &env_ctx).expect("after config");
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

        let after_included = cache.collect(repo, &env_ctx).expect("after included");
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
