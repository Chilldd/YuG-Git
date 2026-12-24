use super::*;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileMetaStamp {
    exists: bool,
    len: u64,
    modified_nanos: u64,
}

impl FileMetaStamp {
    fn capture(path: &Path) -> Option<Self> {
        match fs::metadata(path) {
            Ok(meta) => Some(Self {
                exists: true,
                len: meta.len(),
                modified_nanos: modified_nanos(meta.modified().ok()),
            }),
            Err(err) if err.kind() == IoErrorKind::NotFound => Some(Self {
                exists: false,
                len: 0,
                modified_nanos: 0,
            }),
            Err(_) => None,
        }
    }
}

/// 浅克隆边界文件（`git_common_dir/shallow`）的轻量指纹。
///
/// 非浅克隆仓库仅需一次 `stat` 返回 `Absent`；浅克隆仓库读取内容计算双哈希，
/// 确保 `git fetch --unshallow` 或等长改写（`--deepen` 替换边界 OID）均立即使历史缓存失效。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ShallowStamp {
    Absent,
    Present {
        len: u64,
        modified_nanos: u64,
        content_hash: Option<(u64, u64)>,
    },
}

impl ShallowStamp {
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let path = git_common_dir.join("shallow");
        match fs::metadata(&path) {
            Ok(meta) => {
                let len = meta.len();
                let modified_nanos = modified_nanos(meta.modified().ok());
                let content_hash = if len <= PACKED_REFS_HASH_LIMIT_BYTES {
                    let bytes = fs::read(&path).ok()?;
                    let mut hasher = DualHasher::new();
                    hasher.write_bytes(&bytes);
                    Some(hasher.finish())
                } else {
                    None
                };
                Some(Self::Present {
                    len,
                    modified_nanos,
                    content_hash,
                })
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => Some(Self::Absent),
            Err(_) => None,
        }
    }

    fn write_to_hasher(self, hasher: &mut DualHasher) {
        match self {
            Self::Absent => hasher.write_bytes(b"no-shallow\0"),
            Self::Present {
                len,
                modified_nanos,
                content_hash,
            } => {
                hasher.write_bytes(b"shallow\0");
                hasher.write_u64(len);
                hasher.write_u64(modified_nanos);
                if let Some((a, b)) = content_hash {
                    hasher.write_u64(a);
                    hasher.write_u64(b);
                }
            }
        }
    }
}

/// 提交元数据缓存指纹：同时覆盖浅克隆边界（`.git/shallow`）与替换引用（`refs/replace/*`）。
///
/// `git log --no-walk=unsorted` 默认应用 `refs/replace/*`（如 `git replace --graft` 修改父提交），
/// 因此替换引用变更时必须使提交元数据缓存失效。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CommitMetadataStamp {
    pub(super) shallow: ShallowStamp,
    pub(super) replace_hash_a: u64,
    pub(super) replace_hash_b: u64,
}

impl CommitMetadataStamp {
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let shallow = ShallowStamp::capture(git_common_dir)?;
        let mut hasher = DualHasher::new();

        let reftable_list = git_common_dir.join("reftable").join("tables.list");
        let has_reftable = match fs::read(&reftable_list) {
            Ok(bytes) => {
                hasher.write_bytes(b"reftable\0");
                hasher.write_bytes(&bytes);
                true
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => false,
            Err(_) => return None,
        };

        if !has_reftable {
            let packed_path = git_common_dir.join("packed-refs");
            let now = SystemTime::now();
            match fs::metadata(&packed_path) {
                Ok(meta) => {
                    hasher.write_bytes(b"packed\0");
                    hasher.write_u64(meta.len());
                    let modified = meta.modified().ok();
                    hasher.write_u64(modified_nanos(modified));
                    let is_recent = modified
                        .and_then(|mtime| now.duration_since(mtime).ok())
                        .map(|age| age <= RECENT_MTIME_WINDOW)
                        .unwrap_or(true);
                    if meta.len() <= PACKED_REFS_HASH_LIMIT_BYTES && is_recent {
                        let bytes = fs::read(&packed_path).ok()?;
                        hasher.write_bytes(&bytes);
                    }
                }
                Err(err) if err.kind() == IoErrorKind::NotFound => {
                    hasher.write_bytes(b"no-packed\0");
                }
                Err(_) => return None,
            }

            let mut loose_replace = Vec::new();
            collect_loose_refs(
                &git_common_dir.join("refs").join("replace"),
                "replace",
                &mut loose_replace,
            )?;
            loose_replace.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
            let read_all_contents = loose_replace.len() <= LOOSE_REF_CONTENT_THRESHOLD;
            for item in &loose_replace {
                hasher.write_bytes(item.rel_path.as_bytes());
                hasher.write_u64(item.len);
                hasher.write_u64(modified_nanos(item.modified));
                let is_recent = item
                    .modified
                    .and_then(|mtime| now.duration_since(mtime).ok())
                    .map(|age| age <= RECENT_MTIME_WINDOW)
                    .unwrap_or(true);
                if read_all_contents || is_recent {
                    let bytes = fs::read(&item.full_path).ok()?;
                    hasher.write_bytes(&bytes);
                }
            }
        }

        let (replace_hash_a, replace_hash_b) = hasher.finish();
        Some(Self {
            shallow,
            replace_hash_a,
            replace_hash_b,
        })
    }
}

/// 共享元数据目录中 `refs/heads` / `refs/tags` / `packed-refs` 的轻量指纹，用于检测内外引用变更。
/// - 无健康监听或监听已降级时使用 `Full`（递归检查松散引用与 packed-refs/reftable）；
/// - 健康监听期间使用 `Watched`（监听纪元 + O(1) HEAD / packed-refs / reftable / refs 根目录元数据），
///   避免每次分页与详情命中触发全量松散引用递归 stat 遍历。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RefsFingerprint {
    Full {
        hash_a: u64,
        hash_b: u64,
        loose_count: usize,
    },
    Watched {
        epoch: u64,
        packed_refs: FileMetaStamp,
        reftable_list: FileMetaStamp,
        head: FileMetaStamp,
        shallow: ShallowStamp,
        loose_heads_dir: FileMetaStamp,
        loose_tags_dir: FileMetaStamp,
        loose_replace_dir: FileMetaStamp,
    },
}

impl RefsFingerprint {
    /// 健康监听期间的 O(1) 轻量指纹校验：只 stat 关键元数据与引用根目录，跳过全量松散引用遍历。
    pub(crate) fn capture_watched(git_common_dir: &Path, epoch: u64) -> Option<Self> {
        let packed_refs = FileMetaStamp::capture(&git_common_dir.join("packed-refs"))?;
        let reftable_list =
            FileMetaStamp::capture(&git_common_dir.join("reftable").join("tables.list"))?;
        let head = FileMetaStamp::capture(&git_common_dir.join("HEAD"))?;
        let shallow = ShallowStamp::capture(git_common_dir)?;
        let loose_heads_dir = FileMetaStamp::capture(&git_common_dir.join("refs").join("heads"))?;
        let loose_tags_dir = FileMetaStamp::capture(&git_common_dir.join("refs").join("tags"))?;
        let loose_replace_dir =
            FileMetaStamp::capture(&git_common_dir.join("refs").join("replace"))?;
        Some(Self::Watched {
            epoch,
            packed_refs,
            reftable_list,
            head,
            shallow,
            loose_heads_dir,
            loose_tags_dir,
            loose_replace_dir,
        })
    }

    /// 采集共享元数据目录中本地分支/标签引用的完整指纹；
    /// 遇到无法读取的异常 IO 时返回 `None`（调用方直接跳过缓存读取权威数据）。
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let mut hasher = DualHasher::new();
        ShallowStamp::capture(git_common_dir)?.write_to_hasher(&mut hasher);

        let packed_path = git_common_dir.join("packed-refs");
        match fs::metadata(&packed_path) {
            Ok(meta) => {
                hasher.write_bytes(b"packed\0");
                hasher.write_u64(meta.len());
                hasher.write_u64(modified_nanos(meta.modified().ok()));
                if meta.len() <= PACKED_REFS_HASH_LIMIT_BYTES {
                    let bytes = fs::read(&packed_path).ok()?;
                    hasher.write_bytes(&bytes);
                }
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => {
                hasher.write_bytes(b"no-packed\0");
            }
            Err(_) => return None,
        }

        let reftable_list = git_common_dir.join("reftable").join("tables.list");
        let has_reftable = match fs::read(&reftable_list) {
            Ok(bytes) => {
                hasher.write_bytes(b"reftable\0");
                hasher.write_bytes(&bytes);
                true
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => false,
            Err(_) => return None,
        };

        let mut loose_refs = Vec::new();
        if !has_reftable {
            collect_loose_refs(
                &git_common_dir.join("refs").join("heads"),
                "heads",
                &mut loose_refs,
            )?;
            collect_loose_refs(
                &git_common_dir.join("refs").join("tags"),
                "tags",
                &mut loose_refs,
            )?;
            collect_loose_refs(
                &git_common_dir.join("refs").join("replace"),
                "replace",
                &mut loose_refs,
            )?;
            loose_refs.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        }

        let now = SystemTime::now();
        let read_all_contents = loose_refs.len() <= LOOSE_REF_CONTENT_THRESHOLD;
        for item in &loose_refs {
            hasher.write_bytes(item.rel_path.as_bytes());
            hasher.write_u64(item.len);
            hasher.write_u64(modified_nanos(item.modified));
            let is_recent = item
                .modified
                .and_then(|mtime| now.duration_since(mtime).ok())
                .map(|age| age <= RECENT_MTIME_WINDOW)
                .unwrap_or(true);
            if read_all_contents || is_recent {
                let bytes = fs::read(&item.full_path).ok()?;
                hasher.write_bytes(&bytes);
            }
        }

        let (hash_a, hash_b) = hasher.finish();
        Some(Self::Full {
            hash_a,
            hash_b,
            loose_count: loose_refs.len(),
        })
    }
}

struct LooseRefMeta {
    rel_path: String,
    full_path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

fn collect_loose_refs(dir: &Path, prefix: &str, out: &mut Vec<LooseRefMeta>) -> Option<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == IoErrorKind::NotFound => return Some(()),
        Err(_) => return None,
    };
    for entry in entries {
        let entry = entry.ok()?;
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        let rel_path = format!("{prefix}/{name}");
        let full_path = entry.path();
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(err) if err.kind() == IoErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        if meta.is_dir() {
            collect_loose_refs(&full_path, &rel_path, out)?;
        } else if meta.is_file() {
            out.push(LooseRefMeta {
                rel_path,
                full_path,
                len: meta.len(),
                modified: meta.modified().ok(),
            });
        }
    }
    Some(())
}

fn modified_nanos(time: Option<SystemTime>) -> u64 {
    time.and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0)
}

struct DualHasher {
    a: u64,
    b: u64,
}

impl DualHasher {
    fn new() -> Self {
        Self {
            a: 0xcbf2_9ce4_8422_2325,
            b: 0x9e37_79b9_7f4a_7c15,
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.a ^= u64::from(byte);
            self.a = self.a.wrapping_mul(0x0000_0100_0000_01b3);
            self.b = self
                .b
                .rotate_left(5)
                .wrapping_add(u64::from(byte))
                .wrapping_mul(0x517c_c1b7_2722_0a95);
        }
        self.write_u64(bytes.len() as u64);
    }

    fn write_u64(&mut self, value: u64) {
        self.a ^= value;
        self.a = self.a.wrapping_mul(0x0000_0100_0000_01b3);
        self.b = self
            .b
            .wrapping_add(value ^ 0x9e37_79b9_7f4a_7c15)
            .rotate_left(13);
    }

    fn finish(self) -> (u64, u64) {
        (self.a, self.b)
    }
}
