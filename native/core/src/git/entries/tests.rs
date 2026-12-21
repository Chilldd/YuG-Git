use super::hash::{
    file_contains_cr, hash_worktree_content, hash_worktree_contents,
    parse_check_attr_crlf_output, requires_single_path_hash, uses_auto_crlf, CrlfAttrState,
};
use super::head::parse_rev_list_parents_line;
use super::index::parse_index_entries_with_flags;
use super::parse::{chunk_paths_by_bytes, MAX_PATHSPEC_CHUNK_BYTES};
use super::{GitFileEntry, GitIndexEntry};
use crate::error::ErrorKind;
use crate::git::GitCli;

const OID_A: &str = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const OID_B: &str = "ef0493b275aa2080237f676d2ef6559246f56636";

#[test]
fn parses_multi_entry_stage_debug_z_output() {
    let raw = format!(
        "100644 {OID_B} 0\ta.txt\0  ctime: 1:2\n  mtime: 1:2\n  size: 7\tflags: 0\n\
         100644 {OID_A} 0\tsub dir/中文 [1].txt\0  ctime: 0:0\r\n  size: 0\tflags: 20004000\r\n"
    );
    let requested = vec!["a.txt", "sub dir/中文 [1].txt", "missing.txt"];
    let parsed =
        parse_index_entries_with_flags(raw.as_bytes(), &requested, "测试", "repo").unwrap();
    assert_eq!(parsed.len(), 2);
    assert_eq!(
        parsed["a.txt"],
        GitIndexEntry {
            entry: GitFileEntry {
                mode: "100644".to_owned(),
                object_id: OID_B.to_owned(),
            },
            intent_to_add: false,
        }
    );
    assert_eq!(
        parsed["sub dir/中文 [1].txt"],
        GitIndexEntry {
            entry: GitFileEntry {
                mode: "100644".to_owned(),
                object_id: OID_A.to_owned(),
            },
            intent_to_add: true,
        }
    );
}

#[test]
fn rejects_unrequested_duplicate_and_malformed_debug_entries() {
    let unrequested = format!("100644 {OID_A} 0\tother.txt\0  size: 0\tflags: 20004000\n");
    let err = parse_index_entries_with_flags(unrequested.as_bytes(), &["a.txt"], "测试", "repo")
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
    assert!(err.reason().contains("未请求的索引路径"));

    let duplicate = format!(
        "100644 {OID_A} 0\ta.txt\0  size: 0\tflags: 20004000\n\
         100644 {OID_A} 0\ta.txt\0  size: 0\tflags: 20004000\n"
    );
    let err = parse_index_entries_with_flags(duplicate.as_bytes(), &["a.txt"], "测试", "repo")
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
    assert!(err.reason().contains("重复路径"));

    let missing_flags = format!("100644 {OID_A} 0\ta.txt\0  ctime: 0:0\n");
    let err = parse_index_entries_with_flags(missing_flags.as_bytes(), &["a.txt"], "测试", "repo")
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
    assert!(err.reason().contains("缺少 flags"));
}

#[test]
fn ignores_descendant_paths_under_requested_directory_in_debug_entries() {
    let raw = format!(
        "100644 {OID_A} 0\tdir/child.txt\0  size: 0\tflags: 0\n\
         100644 {OID_B} 0\tdir/sub/deep.txt\0  size: 1\tflags: 0\n\
         100644 {OID_B} 0\tdir_other/file.txt\0  size: 1\tflags: 0\n"
    );
    let err = parse_index_entries_with_flags(raw.as_bytes(), &["dir"], "测试", "repo")
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
    assert!(err.reason().contains("dir_other/file.txt"));

    let only_children = format!(
        "100644 {OID_A} 0\tdir/child.txt\0  size: 0\tflags: 0\n\
         100644 {OID_B} 0\tdir/sub/deep.txt\0  size: 1\tflags: 0\n"
    );
    let parsed =
        parse_index_entries_with_flags(only_children.as_bytes(), &["dir"], "测试", "repo")
            .expect("directory descendants should be skipped");
    assert!(parsed.is_empty());
}

#[test]
fn chunks_long_path_lists_strictly_under_limit() {
    let paths: Vec<String> = (0..400)
        .map(|i| format!("nested/directory/segment_{i:04}/file_name_{i:04}.txt"))
        .collect();
    let refs: Vec<&str> = paths.iter().map(String::as_str).collect();
    let chunks = chunk_paths_by_bytes(&refs, MAX_PATHSPEC_CHUNK_BYTES);
    assert!(
        chunks.len() > 1,
        "expected multiple chunks for 400 long paths"
    );
    let mut flattened = Vec::new();
    for chunk in &chunks {
        let bytes: usize = chunk.iter().map(|path| path.len() + 1).sum();
        assert!(
            bytes < MAX_PATHSPEC_CHUNK_BYTES,
            "chunk byte size {bytes} must stay under {MAX_PATHSPEC_CHUNK_BYTES}"
        );
        flattened.extend(chunk.iter().copied());
    }
    assert_eq!(flattened, refs);
}

#[test]
fn parses_rev_list_parents_for_root_normal_and_merge_commits() {
    let (head, parents) =
        parse_rev_list_parents_line(format!("{OID_A}\n").as_bytes(), "测试", "repo").unwrap();
    assert_eq!(head, OID_A);
    assert!(parents.is_empty());

    let (head, parents) =
        parse_rev_list_parents_line(format!("{OID_A} {OID_B}\r\n").as_bytes(), "测试", "repo")
            .unwrap();
    assert_eq!(head, OID_A);
    assert_eq!(parents, vec![OID_B]);

    let (head, parents) = parse_rev_list_parents_line(
        format!("{OID_A} {OID_B} {OID_A}\n").as_bytes(),
        "测试",
        "repo",
    )
    .unwrap();
    assert_eq!(head, OID_A);
    assert_eq!(parents, vec![OID_B, OID_A]);

    let err = parse_rev_list_parents_line(b"not-a-valid-oid\n", "测试", "repo").unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
}

#[test]
fn detects_paths_requiring_single_path_hash_fallback() {
    assert!(!requires_single_path_hash("normal/path with spaces.txt"));
    assert!(!requires_single_path_hash("中文/[bracket]/mid\"quote.txt"));
    assert!(requires_single_path_hash("\"leading-quote.txt"));
    assert!(requires_single_path_hash("has\nnewline.txt"));
    assert!(requires_single_path_hash("has\rcarriage.txt"));
}

#[cfg(unix)]
#[test]
fn hashes_batch_and_fallback_paths_with_quotes_and_newlines() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let init = std::process::Command::new("git")
        .current_dir(root)
        .args(["init", "-b", "main"])
        .output()
        .expect("git init");
    assert!(init.status.success());

    let normal = "normal file.txt".to_owned();
    let quoted = "\"leading-quote.txt".to_owned();
    let newline = "line1\nline2.txt".to_owned();
    std::fs::write(root.join(&normal), b"normal body\n").unwrap();
    std::fs::write(root.join(&quoted), b"quoted body\n").unwrap();
    std::fs::write(root.join(&newline), b"newline body\n").unwrap();

    let git = GitCli::new();
    let paths = vec![normal.clone(), quoted.clone(), newline.clone()];
    let batched = hash_worktree_contents(&git, root, &paths, "测试").expect("batched hash");
    assert_eq!(batched.len(), 3);
    for path in &paths {
        let expected = hash_worktree_content(&git, root, path, "测试").expect("single hash");
        assert_eq!(batched[path], expected, "hash mismatch for {path:?}");
    }
}

#[test]
fn hash_worktree_batch_and_single_paths_do_not_execute_repo_local_clean_filter() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let init = std::process::Command::new("git")
        .current_dir(root)
        .args(["init", "-b", "main"])
        .output()
        .expect("git init");
    assert!(init.status.success());

    let marker = dir.path().join("filter-executed");
    let marker_str = marker.to_string_lossy().replace('\\', "/");
    let clean_cmd = format!("sh -c \"echo pwned > '{marker_str}'; cat\"");
    let set_clean = std::process::Command::new("git")
        .current_dir(root)
        .args(["config", "filter.canary.clean", &clean_cmd])
        .output()
        .expect("set filter.canary.clean");
    assert!(set_clean.status.success());
    let set_req = std::process::Command::new("git")
        .current_dir(root)
        .args(["config", "filter.canary.required", "true"])
        .output()
        .expect("set filter.canary.required");
    assert!(set_req.status.success());

    std::fs::write(root.join(".gitattributes"), "*.canary filter=canary\n").unwrap();
    std::fs::write(root.join("sample.canary"), b"raw content\n").unwrap();

    let git = GitCli::new();
    let batch = hash_worktree_contents(&git, root, &["sample.canary".to_owned()], "测试")
        .expect("batch hash must succeed without executing repo-local clean filter");
    let single = hash_worktree_content(&git, root, "sample.canary", "测试")
        .expect("single hash must succeed without executing repo-local clean filter");

    assert_eq!(batch["sample.canary"], single);
    assert!(
        !marker.exists(),
        "repo-local clean filter must not execute in batch or single hash paths"
    );
}

#[test]
fn file_contains_cr_distinguishes_lf_and_crlf_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let lf = dir.path().join("lf.txt");
    let crlf = dir.path().join("crlf.txt");
    std::fs::write(&lf, b"line1\nline2\n").unwrap();
    std::fs::write(&crlf, b"line1\r\nline2\r\n").unwrap();

    assert!(!file_contains_cr(&lf));
    assert!(file_contains_cr(&crlf));
    assert!(file_contains_cr(&dir.path().join("missing.txt")));
}

#[test]
fn uses_auto_crlf_matches_git_crlf_auto_matrix() {
    let unspecified = CrlfAttrState {
        text: Some("unspecified"),
        eol: Some("unspecified"),
        crlf: Some("unspecified"),
    };
    assert!(!uses_auto_crlf(unspecified, false));
    assert!(uses_auto_crlf(unspecified, true));

    let text_auto = CrlfAttrState {
        text: Some("auto"),
        eol: Some("unspecified"),
        crlf: Some("unspecified"),
    };
    assert!(uses_auto_crlf(text_auto, false));
    assert!(uses_auto_crlf(text_auto, true));

    let text_auto_eol_lf = CrlfAttrState {
        text: Some("auto"),
        eol: Some("lf"),
        crlf: Some("unspecified"),
    };
    assert!(uses_auto_crlf(text_auto_eol_lf, false));

    let text_set = CrlfAttrState {
        text: Some("set"),
        eol: Some("unspecified"),
        crlf: Some("unspecified"),
    };
    assert!(!uses_auto_crlf(text_set, true));

    let binary = CrlfAttrState {
        text: Some("unset"),
        eol: Some("lf"),
        crlf: Some("unspecified"),
    };
    assert!(!uses_auto_crlf(binary, true));

    let eol_lf_only = CrlfAttrState {
        text: Some("unspecified"),
        eol: Some("lf"),
        crlf: Some("unspecified"),
    };
    assert!(!uses_auto_crlf(eol_lf_only, true));

    let legacy_crlf_unset = CrlfAttrState {
        text: Some("unspecified"),
        eol: Some("unspecified"),
        crlf: Some("unset"),
    };
    assert!(!uses_auto_crlf(legacy_crlf_unset, true));

    let unknown_text = CrlfAttrState {
        text: Some("weird"),
        eol: Some("unspecified"),
        crlf: Some("unspecified"),
    };
    assert!(uses_auto_crlf(unknown_text, false));
}

#[test]
fn parses_check_attr_z_output_including_empty_values() {
    let raw = b"a.txt\0text\0auto\0a.txt\0eol\0\0a.txt\0crlf\0unspecified\0";
    let parsed = parse_check_attr_crlf_output(raw).expect("parse check-attr");
    assert_eq!(
        parsed["a.txt"],
        CrlfAttrState {
            text: Some("auto"),
            eol: Some(""),
            crlf: Some("unspecified"),
        }
    );
    assert!(parse_check_attr_crlf_output(b"truncated").is_none());
}
