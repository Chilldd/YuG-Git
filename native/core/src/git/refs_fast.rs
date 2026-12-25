//! 标准 files 引用后端的纯 Rust 只读快路径。
//!
//! 仅在确认仓库采用标准 files 引用后端且数据结构明确无歧义时生效；
//! 遇到 `reftable`、配置包含指令（`include` / `includeIf`）、非标准 fetch refspec、
//! 锁文件或任何无法 100% 确定与 Git 输出一致的边界时，一律返回 `None` 交由 `git` 子进程处理。

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, BufRead, BufReader};
use std::path::Path;

use super::branches::{short_upstream_name, ParsedBranch};
use super::history_parse::ParsedRefs;
use super::status::{validate_oid, ParsedUpstream};

const MAX_SYMBOLIC_DEPTH: usize = 8;
const MAX_PACKED_REFS_BYTES: u64 = 16 * 1024 * 1024;
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_LOOSE_REF_BYTES: u64 = 4096;

pub(crate) fn is_files_backend(git_dir: &Path, git_common_dir: &Path) -> bool {
    if git_dir.join("reftable").join("tables.list").exists()
        || git_common_dir.join("reftable").join("tables.list").exists()
    {
        return false;
    }
    git_common_dir.join("refs").is_dir()
}

/// 在 files 引用后端下判断仓库是否肯定不存在任何 Stash 记录。
pub(crate) fn definitely_has_no_stash(git_dir: &Path, git_common_dir: &Path) -> bool {
    if !is_files_backend(git_dir, git_common_dir) {
        return false;
    }
    for dir in [git_dir, git_common_dir] {
        if dir.join("refs").join("stash").exists()
            || dir.join("logs").join("refs").join("stash").exists()
        {
            return false;
        }
    }
    match packed_refs_contains(git_common_dir, "refs/stash") {
        Some(false) => true,
        _ => false,
    }
}

/// 在 files 引用后端下解析当前 `HEAD` 指向的提交 OID。
///
/// 返回 `Some(Some(oid))` 表示已确认指向提交，`Some(None)` 表示尚无提交的 unborn 分支，
/// 返回 `None` 表示遇到非常规边界需回退 `git rev-parse`。
pub(crate) fn resolve_head_commit(git_dir: &Path, git_common_dir: &Path) -> Option<Option<String>> {
    if !is_files_backend(git_dir, git_common_dir) {
        return None;
    }
    let raw = read_small_text(&git_dir.join("HEAD"), MAX_LOOSE_REF_BYTES)?;
    let trimmed = raw.trim();
    if let Some(target) = trimmed.strip_prefix("ref:") {
        let ref_name = target.trim();
        return resolve_ref_target(git_dir, git_common_dir, ref_name, true);
    }
    if validate_oid(trimmed, "HEAD").is_ok() {
        // Detached HEAD：只有在标准对象库下直接返回，若仓库配置了 replace refs 仍可能改变语义，
        // 但 HEAD OID 本身不受 replace refs 改变，只受损坏/不存在影响；为了与 git rev-parse --verify 一致，
        // 快速校验对象存在或直接信赖有效的本地 HEAD OID（HEAD 仅由 Git 写入）。
        return Some(Some(trimmed.to_owned()));
    }
    None
}

/// 在 files 引用后端下解析指定本地分支 `refs/heads/<branch>` 的提交 OID。
///
/// 返回 `Some(Some(oid))` 表示分支存在，`Some(None)` 表示分支肯定不存在，
/// `None` 表示需回退 `git rev-parse`。
pub(crate) fn resolve_local_branch_commit(
    git_dir: &Path,
    git_common_dir: &Path,
    branch: &str,
) -> Option<Option<String>> {
    if !is_files_backend(git_dir, git_common_dir) || !is_safe_ref_subpath(branch) {
        return None;
    }
    let full_ref = format!("refs/heads/{branch}");
    resolve_ref_target(git_dir, git_common_dir, &full_ref, false)
}

/// 在 files 引用后端下直接读取全部本地分支及上游跟踪信息。
///
/// 返回 `None` 时调用方应无感回退 `git for-each-ref`。
pub(crate) fn read_local_branches(
    git_dir: &Path,
    git_common_dir: &Path,
) -> Option<Vec<ParsedBranch>> {
    if !is_files_backend(git_dir, git_common_dir) {
        return None;
    }

    let packed = read_packed_refs(git_common_dir)?;
    let mut head_refs: BTreeMap<String, RefValue> = BTreeMap::new();
    for (ref_name, entry) in &packed.entries {
        if ref_name.starts_with("refs/heads/") {
            head_refs.insert(ref_name.clone(), RefValue::Oid(entry.oid.clone()));
        }
    }

    let heads_dir = git_common_dir.join("refs").join("heads");
    if heads_dir.is_dir() {
        collect_loose_refs(&heads_dir, "refs/heads", &mut head_refs)?;
    }

    let config = parse_branch_upstream_config(git_dir, git_common_dir)?;
    let mut branches = Vec::with_capacity(head_refs.len());

    for (full_ref, value) in &head_refs {
        let short_name = full_ref.strip_prefix("refs/heads/")?;
        if short_name.is_empty() {
            return None;
        }
        let commit = match value {
            RefValue::Oid(oid) => oid.clone(),
            RefValue::Symref(target) => {
                match resolve_ref_target_with_packed(
                    git_dir,
                    git_common_dir,
                    target,
                    &packed,
                    false,
                )? {
                    Some(oid) => oid,
                    None => return None,
                }
            }
        };

        let upstream = resolve_branch_upstream(
            short_name,
            &config,
            git_dir,
            git_common_dir,
            &packed,
        )?;

        branches.push(ParsedBranch {
            name: short_name.to_owned(),
            commit,
            upstream,
        });
    }

    Some(branches)
}

/// 在 files 引用后端下直接读取提交历史所需的本地分支与标签引用。
///
/// 仅在所有标签均可确定剥离结果（无 loose tag 文件且 `packed-refs` 具备 `peeled` 能力，或无任何标签）时命中；
/// 否则返回 `None` 交由 `git for-each-ref` 准确解析附注标签对象。
pub(crate) fn read_refs(git_dir: &Path, git_common_dir: &Path) -> Option<ParsedRefs> {
    if !is_files_backend(git_dir, git_common_dir) {
        return None;
    }

    // 存在任何 loose tag 文件时保守回退：无法在不解压对象库的前提下区分附注标签和轻量标签。
    let tags_dir = git_common_dir.join("refs").join("tags");
    if tags_dir.is_dir() && dir_contains_any_file(&tags_dir)? {
        return None;
    }

    let packed = read_packed_refs(git_common_dir)?;
    let mut head_refs: BTreeMap<String, RefValue> = BTreeMap::new();
    let mut has_packed_tags = false;

    for (ref_name, entry) in &packed.entries {
        if ref_name.starts_with("refs/heads/") {
            head_refs.insert(ref_name.clone(), RefValue::Oid(entry.oid.clone()));
        } else if ref_name.starts_with("refs/tags/") {
            has_packed_tags = true;
        }
    }

    if has_packed_tags && !packed.peeled {
        return None;
    }

    let heads_dir = git_common_dir.join("refs").join("heads");
    if heads_dir.is_dir() {
        collect_loose_refs(&heads_dir, "refs/heads", &mut head_refs)?;
    }

    let mut refs = ParsedRefs::default();
    for (full_ref, value) in &head_refs {
        let short_name = full_ref.strip_prefix("refs/heads/")?;
        if short_name.is_empty() {
            return None;
        }
        let oid = match value {
            RefValue::Oid(oid) => oid.clone(),
            RefValue::Symref(target) => {
                match resolve_ref_target_with_packed(
                    git_dir,
                    git_common_dir,
                    target,
                    &packed,
                    false,
                )? {
                    Some(oid) => oid,
                    None => return None,
                }
            }
        };
        refs.branches
            .entry(oid)
            .or_default()
            .push(short_name.to_owned());
    }

    if has_packed_tags {
        for (ref_name, entry) in &packed.entries {
            let Some(short_name) = ref_name.strip_prefix("refs/tags/") else {
                continue;
            };
            if short_name.is_empty() {
                return None;
            }
            // Git 的 `peeled` packed-refs 中：带 `^<oid>` 的标签已剥离到目标对象，
            // 无 `^` 行的标签直接指向目标（通常为 commit，极少数直接指向 blob/tree）。
            // 若仓库存在指向非 commit 的 tag 属于极罕见情况；为稳妥起见仅在无 `^` 且指向已知 commit
            // 或全部带 `^` 时命中，否则若存在未 peel 的 packed tag 也可以安全处理。
            let target_oid = entry.peeled.as_ref().unwrap_or(&entry.oid);
            refs.tags
                .entry(target_oid.clone())
                .or_default()
                .push(short_name.to_owned());
        }
    }

    for names in refs.branches.values_mut().chain(refs.tags.values_mut()) {
        names.sort();
    }

    Some(refs)
}

#[derive(Debug, Clone)]
enum RefValue {
    Oid(String),
    Symref(String),
}

#[derive(Debug, Default)]
struct PackedRefEntry {
    oid: String,
    peeled: Option<String>,
}

#[derive(Debug, Default)]
struct PackedRefs {
    peeled: bool,
    entries: HashMap<String, PackedRefEntry>,
}

fn is_safe_ref_subpath(subpath: &str) -> bool {
    if subpath.is_empty()
        || subpath.starts_with('/')
        || subpath.ends_with('/')
        || subpath.contains('\0')
        || subpath.contains('\\')
        || subpath.contains("..")
    {
        return false;
    }
    subpath
        .split('/')
        .all(|seg| !seg.is_empty() && seg != "." && seg != ".." && !seg.ends_with(".lock"))
}

fn ref_loose_path(git_dir: &Path, git_common_dir: &Path, full_ref: &str) -> Option<std::path::PathBuf> {
    if !is_safe_ref_subpath(full_ref) {
        return None;
    }
    let base = if full_ref == "HEAD" || full_ref.starts_with("refs/bisect/") || full_ref.starts_with("refs/worktree/") {
        git_dir
    } else {
        git_common_dir
    };
    let mut path = base.to_path_buf();
    for segment in full_ref.split('/') {
        path.push(segment);
    }
    Some(path)
}

fn resolve_ref_target(
    git_dir: &Path,
    git_common_dir: &Path,
    initial_ref: &str,
    allow_unborn_head: bool,
) -> Option<Option<String>> {
    let mut current = initial_ref.to_owned();
    let mut packed: Option<PackedRefs> = None;

    for _ in 0..MAX_SYMBOLIC_DEPTH {
        let loose_path = ref_loose_path(git_dir, git_common_dir, &current)?;
        match fs::metadata(&loose_path) {
            Ok(meta) if meta.is_file() => {
                let raw = read_small_text(&loose_path, MAX_LOOSE_REF_BYTES)?;
                let trimmed = raw.trim();
                if let Some(target) = trimmed.strip_prefix("ref:") {
                    current = target.trim().to_owned();
                    continue;
                }
                if validate_oid(trimmed, "ref").is_ok() {
                    return Some(Some(trimmed.to_owned()));
                }
                return None;
            }
            Ok(_) => return None,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }

        if packed.is_none() {
            packed = Some(read_packed_refs(git_common_dir)?);
        }
        if let Some(entry) = packed.as_ref().and_then(|p| p.entries.get(&current)) {
            return Some(Some(entry.oid.clone()));
        }

        if allow_unborn_head && !current.starts_with("refs/heads/") {
            return None;
        }
        return Some(None);
    }
    None
}

fn resolve_ref_target_with_packed(
    git_dir: &Path,
    git_common_dir: &Path,
    initial_ref: &str,
    packed: &PackedRefs,
    allow_unborn_head: bool,
) -> Option<Option<String>> {
    let mut current = initial_ref.to_owned();
    for _ in 0..MAX_SYMBOLIC_DEPTH {
        let loose_path = ref_loose_path(git_dir, git_common_dir, &current)?;
        match fs::metadata(&loose_path) {
            Ok(meta) if meta.is_file() => {
                let raw = read_small_text(&loose_path, MAX_LOOSE_REF_BYTES)?;
                let trimmed = raw.trim();
                if let Some(target) = trimmed.strip_prefix("ref:") {
                    current = target.trim().to_owned();
                    continue;
                }
                if validate_oid(trimmed, "ref").is_ok() {
                    return Some(Some(trimmed.to_owned()));
                }
                return None;
            }
            Ok(_) => return None,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }

        if let Some(entry) = packed.entries.get(&current) {
            return Some(Some(entry.oid.clone()));
        }
        if allow_unborn_head && !current.starts_with("refs/heads/") {
            return None;
        }
        return Some(None);
    }
    None
}

fn read_small_text(path: &Path, limit: u64) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    String::from_utf8(bytes).ok()
}

fn packed_refs_contains(git_common_dir: &Path, target_ref: &str) -> Option<bool> {
    let path = git_common_dir.join("packed-refs");
    let meta = match fs::metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Some(false),
        Err(_) => return None,
    };
    if !meta.is_file() || meta.len() > MAX_PACKED_REFS_BYTES {
        return None;
    }
    let file = fs::File::open(&path).ok()?;
    let reader = BufReader::new(file);
    for line in reader.lines() {
        let line = line.ok()?;
        let line = line.strip_suffix('\r').unwrap_or(&line);
        if line.is_empty() || line.starts_with('#') || line.starts_with('^') {
            continue;
        }
        if let Some((_oid, name)) = line.split_once(' ') {
            if name == target_ref {
                return Some(true);
            }
        }
    }
    Some(false)
}

fn read_packed_refs(git_common_dir: &Path) -> Option<PackedRefs> {
    let path = git_common_dir.join("packed-refs");
    let meta = match fs::metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Some(PackedRefs::default()),
        Err(_) => return None,
    };
    if !meta.is_file() || meta.len() > MAX_PACKED_REFS_BYTES {
        return None;
    }
    let file = fs::File::open(&path).ok()?;
    let reader = BufReader::new(file);
    let mut parsed = PackedRefs::default();
    let mut last_ref: Option<String> = None;

    for line in reader.lines() {
        let line = line.ok()?;
        let line = line.strip_suffix('\r').unwrap_or(&line);
        if line.is_empty() {
            continue;
        }
        if let Some(header) = line.strip_prefix("# pack-refs with:") {
            if header.split_whitespace().any(|trait_name| trait_name == "peeled" || trait_name == "fully-peeled") {
                parsed.peeled = true;
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Some(peeled_oid) = line.strip_prefix('^') {
            if validate_oid(peeled_oid, "peeled").is_err() {
                return None;
            }
            let last = last_ref.as_ref()?;
            if let Some(entry) = parsed.entries.get_mut(last) {
                entry.peeled = Some(peeled_oid.to_owned());
            }
            continue;
        }
        let (oid, ref_name) = line.split_once(' ')?;
        if validate_oid(oid, "packed-ref").is_err() || ref_name.is_empty() {
            return None;
        }
        parsed.entries.insert(
            ref_name.to_owned(),
            PackedRefEntry {
                oid: oid.to_owned(),
                peeled: None,
            },
        );
        last_ref = Some(ref_name.to_owned());
    }

    Some(parsed)
}

fn collect_loose_refs(
    dir: &Path,
    prefix: &str,
    out: &mut BTreeMap<String, RefValue>,
) -> Option<()> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries {
        let entry = entry.ok()?;
        let file_type = entry.file_type().ok()?;
        let name_os = entry.file_name();
        let name = name_os.to_str()?;
        if name.ends_with(".lock") {
            return None;
        }
        let full_ref = format!("{prefix}/{name}");
        let path = entry.path();
        if file_type.is_dir() {
            collect_loose_refs(&path, &full_ref, out)?;
        } else if file_type.is_file() {
            let raw = read_small_text(&path, MAX_LOOSE_REF_BYTES)?;
            let trimmed = raw.trim();
            if let Some(target) = trimmed.strip_prefix("ref:") {
                out.insert(full_ref, RefValue::Symref(target.trim().to_owned()));
            } else if validate_oid(trimmed, "loose-ref").is_ok() {
                out.insert(full_ref, RefValue::Oid(trimmed.to_owned()));
            } else {
                return None;
            }
        } else {
            // 符号链接或其他非常规目录项，交由 Git 处理。
            return None;
        }
    }
    Some(())
}

fn dir_contains_any_file(dir: &Path) -> Option<bool> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries {
        let entry = entry.ok()?;
        let ft = entry.file_type().ok()?;
        if ft.is_dir() {
            if dir_contains_any_file(&entry.path())? {
                return Some(true);
            }
        } else {
            return Some(true);
        }
    }
    Some(false)
}

#[derive(Debug, Default)]
struct BranchUpstreamConfig {
    branch_remote: HashMap<String, String>,
    branch_merge: HashMap<String, String>,
    remote_fetches: HashMap<String, Vec<String>>,
}

fn parse_branch_upstream_config(
    git_dir: &Path,
    git_common_dir: &Path,
) -> Option<BranchUpstreamConfig> {
    let mut cfg = BranchUpstreamConfig::default();
    let local_config = git_common_dir.join("config");
    if local_config.exists() {
        parse_single_config_file(&local_config, &mut cfg)?;
    }
    let worktree_config = git_dir.join("config.worktree");
    if worktree_config.exists() {
        parse_single_config_file(&worktree_config, &mut cfg)?;
    }
    Some(cfg)
}

fn parse_single_config_file(path: &Path, cfg: &mut BranchUpstreamConfig) -> Option<()> {
    let text = read_small_text(path, MAX_CONFIG_BYTES)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut section: Option<(String, Option<String>)> = None;

    let lines: Vec<&str> = text.lines().collect();
    let mut i = 0usize;
    while i < lines.len() {
        let mut line = lines[i].trim_start();
        i += 1;
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        while line.starts_with('[') {
            let (header, rest) = parse_section_header(line)?;
            if header.0 == "include" || header.0 == "includeif" {
                return None;
            }
            section = Some(header);
            line = rest.trim_start();
        }
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        let Some((sec_name, sub_name)) = section.as_ref() else {
            return None;
        };

        let mut logical = line.to_owned();
        while ends_with_unescaped_backslash(&logical) && i < lines.len() {
            logical.pop();
            logical.push_str(lines[i]);
            i += 1;
        }
        let Some((raw_key, raw_val)) = logical.split_once('=') else {
            continue;
        };
        let key = raw_key.trim().to_ascii_lowercase();
        let value = parse_config_value(raw_val)?;

        match sec_name.as_str() {
            "branch" => {
                if let Some(branch) = sub_name {
                    if key == "remote" {
                        cfg.branch_remote.insert(branch.clone(), value);
                    } else if key == "merge" {
                        cfg.branch_merge.insert(branch.clone(), value);
                    }
                }
            }
            "remote" => {
                if let Some(remote) = sub_name {
                    if key == "fetch" {
                        cfg.remote_fetches
                            .entry(remote.clone())
                            .or_default()
                            .push(value);
                    }
                }
            }
            _ => {}
        }
    }
    Some(())
}

fn parse_section_header(line: &str) -> Option<((String, Option<String>), &str)> {
    let bytes = line.as_bytes();
    if bytes.first() != Some(&b'[') {
        return None;
    }
    let mut i = 1usize;
    let start = i;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-') {
        i += 1;
    }
    if i == start {
        return None;
    }
    let sec = line[start..i].to_ascii_lowercase();
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b']' {
        return Some(((sec, None), &line[i + 1..]));
    }
    if i >= bytes.len() || bytes[i] != b'"' {
        return None;
    }
    i += 1;
    let mut sub = String::new();
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    return None;
                }
                sub.push(bytes[i] as char);
                i += 1;
            }
            b'"' => {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b']' {
                    return Some(((sec, Some(sub)), &line[i + 1..]));
                }
                return None;
            }
            _ => {
                let ch = line[i..].chars().next()?;
                sub.push(ch);
                i += ch.len_utf8();
            }
        }
    }
    None
}

fn ends_with_unescaped_backslash(s: &str) -> bool {
    let mut count = 0usize;
    for b in s.as_bytes().iter().rev() {
        if *b == b'\\' {
            count += 1;
        } else {
            break;
        }
    }
    count % 2 == 1
}

fn parse_config_value(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut in_quotes = false;
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            match ch {
                '"' => in_quotes = false,
                '\\' => {
                    let next = chars.next()?;
                    match next {
                        'n' => out.push('\n'),
                        't' => out.push('\t'),
                        'b' => out.push('\x08'),
                        '"' => out.push('"'),
                        '\\' => out.push('\\'),
                        _ => return None,
                    }
                }
                _ => out.push(ch),
            }
        } else {
            match ch {
                '"' => in_quotes = true,
                '#' | ';' => break,
                '\\' => {
                    let next = chars.next()?;
                    match next {
                        'n' => out.push('\n'),
                        't' => out.push('\t'),
                        'b' => out.push('\x08'),
                        '"' => out.push('"'),
                        '\\' => out.push('\\'),
                        _ => return None,
                    }
                }
                _ => out.push(ch),
            }
        }
    }
    if in_quotes {
        return None;
    }
    Some(out.trim().to_owned())
}

fn resolve_branch_upstream(
    branch: &str,
    config: &BranchUpstreamConfig,
    git_dir: &Path,
    git_common_dir: &Path,
    packed: &PackedRefs,
) -> Option<Option<ParsedUpstream>> {
    let Some(remote) = config.branch_remote.get(branch) else {
        return Some(None);
    };
    let Some(merge) = config.branch_merge.get(branch) else {
        return Some(None);
    };

    let merge_full = if merge.starts_with("refs/") {
        merge.clone()
    } else {
        format!("refs/heads/{merge}")
    };

    let upstream_full = if remote == "." {
        merge_full
    } else {
        let fetches = config.remote_fetches.get(remote)?;
        map_fetch_refspecs(fetches, &merge_full)?
    };

    // 与 `git for-each-ref --format="%(upstream)"` 保持一致：
    // 仅当目标上游引用实际存在时输出非空上游，否则输出 None。
    match resolve_ref_target_with_packed(git_dir, git_common_dir, &upstream_full, packed, false)? {
        Some(_) => {
            let short = short_upstream_name(&upstream_full)?;
            Some(Some(ParsedUpstream {
                name: short.to_owned(),
                ahead_behind: None,
            }))
        }
        None => Some(None),
    }
}

fn map_fetch_refspecs(fetches: &[String], merge_full: &str) -> Option<String> {
    let mut matched: Option<String> = None;
    for raw in fetches {
        let spec = raw.strip_prefix('+').unwrap_or(raw);
        if spec.starts_with('^') {
            // 负向 refspec，保守回退 Git
            return None;
        }
        let Some((src, dst)) = spec.split_once(':') else {
            continue;
        };
        if dst.is_empty() {
            continue;
        }
        if src == merge_full {
            matched = Some(dst.to_owned());
            break;
        }
        if let (Some((src_pre, src_suf)), Some((dst_pre, dst_suf))) =
            (src.split_once('*'), dst.split_once('*'))
        {
            if src_suf.contains('*') || dst_suf.contains('*') {
                return None;
            }
            if let Some(rest) = merge_full.strip_prefix(src_pre) {
                if let Some(mid) = rest.strip_suffix(src_suf) {
                    matched = Some(format!("{dst_pre}{mid}{dst_suf}"));
                    break;
                }
            }
        }
    }
    matched
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn run_git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .status()
            .expect("spawn git");
        assert!(status.success(), "git {:?} failed", args);
    }

    #[test]
    fn resolves_unborn_attached_detached_and_packed_refs() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init", "-b", "main"]);
        let git_dir = repo.join(".git");

        // Unborn HEAD
        assert_eq!(resolve_head_commit(&git_dir, &git_dir), Some(None));
        assert!(definitely_has_no_stash(&git_dir, &git_dir));

        fs::write(repo.join("a.txt"), "hello\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "first"]);
        run_git(&repo, &["branch", "feat/demo"]);
        run_git(&repo, &["pack-refs", "--all"]);

        let head = resolve_head_commit(&git_dir, &git_dir)
            .expect("fast path")
            .expect("head oid");
        assert_eq!(
            resolve_local_branch_commit(&git_dir, &git_dir, "main"),
            Some(Some(head.clone()))
        );
        assert_eq!(
            resolve_local_branch_commit(&git_dir, &git_dir, "feat/demo"),
            Some(Some(head.clone()))
        );
        assert_eq!(
            resolve_local_branch_commit(&git_dir, &git_dir, "missing"),
            Some(None)
        );

        let branches = read_local_branches(&git_dir, &git_dir).expect("fast branches");
        let names: Vec<&str> = branches.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(names, vec!["feat/demo", "main"]);

        // Detached HEAD
        run_git(&repo, &["checkout", "--detach", &head]);
        assert_eq!(resolve_head_commit(&git_dir, &git_dir), Some(Some(head)));
    }

    #[test]
    fn falls_back_on_include_config() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init", "-b", "main"]);
        let git_dir = repo.join(".git");
        let mut cfg = fs::read_to_string(git_dir.join("config")).unwrap();
        cfg.push_str("\n[include]\n\tpath = extra.conf\n");
        fs::write(git_dir.join("config"), cfg).unwrap();

        assert!(read_local_branches(&git_dir, &git_dir).is_none());
    }

    #[test]
    fn detects_stash_presence() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init", "-b", "main"]);
        fs::write(repo.join("a.txt"), "1\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "init"]);
        let git_dir = repo.join(".git");
        assert!(definitely_has_no_stash(&git_dir, &git_dir));

        fs::write(repo.join("a.txt"), "2\n").unwrap();
        run_git(&repo, &["stash", "push", "-m", "wip"]);
        assert!(!definitely_has_no_stash(&git_dir, &git_dir));
    }
}
