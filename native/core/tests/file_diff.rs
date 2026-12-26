mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitBlockReason, DiffComparison, DiffContent, ErrorKind, FileCommitEligibility, FileState,
    Head, StatusCode, WorkspaceService, DIFF_PREVIEW_LIMIT_BYTES,
};

fn service_and_settings(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn text(content: &DiffContent) -> &str {
    match content {
        DiffContent::Text { patch, .. } => patch,
        other => panic!("expected text diff, got {other:?}"),
    }
}

fn text_state(content: &DiffContent) -> (String, bool) {
    match content {
        DiffContent::Text { patch, truncated } => (patch.clone(), *truncated),
        other => panic!("expected text diff, got {other:?}"),
    }
}

#[test]
fn reads_on_demand_diffs_with_literal_paths_and_keeps_index_unchanged() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("差异仓库");
    sandbox.init_repo(&repo);
    let long_relative = format!("长目录/{}/{}/目标 文件.txt", "a".repeat(50), "b".repeat(50));
    let fixtures = [
        ("普通.txt", "base line\n"),
        ("待删除.txt", "original content\n"),
        ("旧[名] 空格.txt", "rename unique content\n"),
        ("a[1].txt", "bracket base\n"),
        ("a1.txt", "plain base\n"),
        ("-选项.txt", "option base\n"),
        (long_relative.as_str(), "long base\n"),
    ];
    for (path, content) in fixtures {
        sandbox.commit_file(&repo, path, content, &format!("提交 {path}"));
    }

    fs::write(repo.join("普通.txt"), "changed line\n").expect("modify ordinary");
    fs::remove_file(repo.join("待删除.txt")).expect("delete tracked file");
    sandbox.git_ok(&repo, &["mv", "--", "旧[名] 空格.txt", "新[名] 空格.txt"]);
    fs::write(repo.join("a[1].txt"), "bracket changed\n").expect("modify bracket file");
    fs::write(repo.join("a1.txt"), "plain changed\n").expect("modify plain file");
    fs::write(repo.join("-选项.txt"), "option changed\n").expect("modify option-like name");
    let long_full = repo.join(&long_relative);
    fs::write(&long_full, "long changed\n").expect("modify long path");
    fs::write(repo.join("未跟踪 新.txt"), "new content line1\nline2\n").expect("write untracked");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_before = fs::read(repo.join(".git/index")).expect("read index");
    let overview = service.overview(&worktree).expect("overview");
    assert!(overview.files.iter().any(|file| file.path == "普通.txt"));
    assert!(overview.files.iter().any(|file| file.path == long_relative));
    assert!(overview.files.iter().any(|file| file.path == "-选项.txt"));
    assert!(overview
        .files
        .iter()
        .any(|file| file.path == "新[名] 空格.txt"));

    let ordinary = service
        .file_diff(&worktree, "普通.txt", DiffComparison::HeadToWorktree, false)
        .expect("ordinary diff");
    assert_eq!(ordinary.path, "普通.txt");
    assert_eq!(ordinary.original_path, None);
    assert!(text(&ordinary.content).contains("-base line"));
    assert!(text(&ordinary.content).contains("+changed line"));
    assert!(!text_state(&ordinary.content).1);
    let ordinary_staged = service
        .file_diff(&worktree, "普通.txt", DiffComparison::HeadToIndex, false)
        .expect("ordinary staged diff");
    assert_eq!(text(&ordinary_staged.content), "");
    let ordinary_worktree = service
        .file_diff(
            &worktree,
            "普通.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("ordinary index diff");
    assert!(text(&ordinary_worktree.content).contains("+changed line"));

    let deleted = service
        .file_diff(
            &worktree,
            "待删除.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("deleted diff");
    assert!(text(&deleted.content).contains("-original content"));
    assert!(!text(&deleted.content).contains("+original content"));
    let deleted_staged = service
        .file_diff(&worktree, "待删除.txt", DiffComparison::HeadToIndex, false)
        .expect("deleted staged diff");
    assert_eq!(text(&deleted_staged.content), "");
    let deleted_worktree = service
        .file_diff(
            &worktree,
            "待删除.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("deleted index diff");
    assert!(text(&deleted_worktree.content).contains("-original content"));

    let untracked = service
        .file_diff(
            &worktree,
            "未跟踪 新.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("untracked diff");
    assert!(text(&untracked.content).contains("+new content line1"));
    assert!(text(&untracked.content).contains("+line2"));
    let untracked_staged = service
        .file_diff(
            &worktree,
            "未跟踪 新.txt",
            DiffComparison::HeadToIndex,
            false,
        )
        .expect("untracked staged diff");
    assert_eq!(text(&untracked_staged.content), "");
    let untracked_worktree = service
        .file_diff(
            &worktree,
            "未跟踪 新.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("untracked index diff");
    assert!(text(&untracked_worktree.content).contains("+new content line1"));

    let renamed = service
        .file_diff(
            &worktree,
            "新[名] 空格.txt",
            DiffComparison::HeadToIndex,
            false,
        )
        .expect("rename diff");
    assert_eq!(renamed.original_path.as_deref(), Some("旧[名] 空格.txt"));
    let renamed_patch = text(&renamed.content);
    assert!(renamed_patch.contains("rename from"));
    assert!(renamed_patch.contains("rename to"));
    assert!(renamed_patch.contains("旧[名] 空格.txt"));
    assert!(renamed_patch.contains("新[名] 空格.txt"));
    let old_path_error = service
        .file_diff(
            &worktree,
            "旧[名] 空格.txt",
            DiffComparison::HeadToIndex,
            false,
        )
        .expect_err("stale rename path rejected");
    assert_eq!(old_path_error.kind(), ErrorKind::InvalidRequest);

    let bracket = service
        .file_diff(&worktree, "a[1].txt", DiffComparison::HeadToWorktree, false)
        .expect("bracket diff");
    let bracket_patch = text(&bracket.content);
    assert!(bracket_patch.contains("a[1].txt"));
    assert!(bracket_patch.contains("+bracket changed"));
    assert!(!bracket_patch.contains("a1.txt"));
    assert!(!bracket_patch.contains("plain changed"));

    let option_like = service
        .file_diff(
            &worktree,
            "-选项.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("option-like path diff");
    assert!(text(&option_like.content).contains("+option changed"));

    let long_diff = service
        .file_diff(
            &worktree,
            &long_relative,
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("long path diff");
    assert!(text(&long_diff.content).contains("+long changed"));

    assert_eq!(
        fs::read(repo.join(".git/index")).expect("read index after"),
        index_before
    );
    assert!(!repo.join(".git/index.lock").exists());
}

#[test]
fn keeps_both_layers_visible_even_when_worktree_reverts_to_head() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("两层差异");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "两层.txt", "base\n", "初始");
    fs::write(repo.join("两层.txt"), "staged\n").expect("write staged");
    sandbox.git_ok(&repo, &["add", "--", "两层.txt"]);
    fs::write(repo.join("两层.txt"), "worktree\n").expect("write worktree");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_before = fs::read(repo.join(".git/index")).expect("read index");
    let overview = service.overview(&worktree).expect("overview");
    let item = overview
        .files
        .iter()
        .find(|file| file.path == "两层.txt")
        .expect("two layer item");
    assert_eq!(
        item.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Modified,
        }
    );
    assert_eq!(
        item.eligibility,
        FileCommitEligibility::Blocked(CommitBlockReason::TwoLayerChanges)
    );

    let head_to_index = service
        .file_diff(&worktree, "两层.txt", DiffComparison::HeadToIndex, false)
        .expect("head to index");
    let head_to_index_patch = text(&head_to_index.content);
    assert!(head_to_index_patch.contains("-base"));
    assert!(head_to_index_patch.contains("+staged"));
    assert!(!head_to_index_patch.contains("+worktree"));
    let index_to_worktree = service
        .file_diff(
            &worktree,
            "两层.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("index to worktree");
    let index_patch = text(&index_to_worktree.content);
    assert!(index_patch.contains("-staged"));
    assert!(index_patch.contains("+worktree"));
    let head_to_worktree = service
        .file_diff(&worktree, "两层.txt", DiffComparison::HeadToWorktree, false)
        .expect("head to worktree");
    let combined_patch = text(&head_to_worktree.content);
    assert!(combined_patch.contains("-base"));
    assert!(combined_patch.contains("+worktree"));

    fs::write(repo.join("两层.txt"), "base\n").expect("revert worktree to HEAD");
    let reverted_overview = service.overview(&worktree).expect("reverted overview");
    let reverted = reverted_overview
        .files
        .iter()
        .find(|file| file.path == "两层.txt")
        .expect("two layer item after revert");
    assert_eq!(
        reverted.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Modified,
        }
    );
    assert_eq!(
        reverted.eligibility,
        FileCommitEligibility::Blocked(CommitBlockReason::TwoLayerChanges)
    );
    let staged_after_revert = service
        .file_diff(&worktree, "两层.txt", DiffComparison::HeadToIndex, false)
        .expect("staged diff after revert");
    assert!(text(&staged_after_revert.content).contains("+staged"));
    let reverse_diff = service
        .file_diff(
            &worktree,
            "两层.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("reverse diff after revert");
    assert!(text(&reverse_diff.content).contains("-staged"));
    assert!(text(&reverse_diff.content).contains("+base"));
    let combined_after_revert = service
        .file_diff(&worktree, "两层.txt", DiffComparison::HeadToWorktree, false)
        .expect("head to worktree after revert");
    assert_eq!(text(&combined_after_revert.content), "");

    sandbox.commit_file(&repo, "删除同名.txt", "old deleted\n", "旧文件");
    sandbox.git_ok(&repo, &["rm", "-q", "--", "删除同名.txt"]);
    fs::write(repo.join("删除同名.txt"), "new replacement\n").expect("write replacement");
    let overview_after = service.overview(&worktree).expect("overview after delete");
    let merged = overview_after
        .files
        .iter()
        .find(|file| file.path == "删除同名.txt")
        .expect("merged delete item");
    assert_eq!(
        merged.state,
        FileState::Changed {
            index: StatusCode::Deleted,
            worktree: StatusCode::Untracked,
        }
    );
    assert_eq!(
        merged.eligibility,
        FileCommitEligibility::Blocked(CommitBlockReason::TwoLayerChanges)
    );
    let staged_delete = service
        .file_diff(
            &worktree,
            "删除同名.txt",
            DiffComparison::HeadToIndex,
            false,
        )
        .expect("staged delete diff");
    assert!(text(&staged_delete.content).contains("-old deleted"));
    let added_worktree = service
        .file_diff(
            &worktree,
            "删除同名.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("replacement addition diff");
    assert!(text(&added_worktree.content).contains("+new replacement"));
    let combined_limited = service
        .file_diff(
            &worktree,
            "删除同名.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("combined limited");
    match combined_limited.content {
        DiffContent::Limited { reason } => {
            assert!(reason.contains("暂存区已删除"));
            assert!(reason.contains("同名未跟踪"));
        }
        other => panic!("expected limited diff, got {other:?}"),
    }
    assert_eq!(
        fs::read(repo.join(".git/index")).expect("read index after"),
        index_before
    );
}

#[test]
fn previews_initial_commit_from_empty_directory_without_touching_index() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("首次提交");
    sandbox.init_repo(&repo);
    fs::write(repo.join("首次.txt"), "first line\nsecond line\n").expect("write untracked");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("unborn overview");
    assert!(matches!(overview.head, Head::Unborn { .. }));
    let item = overview
        .files
        .iter()
        .find(|file| file.path == "首次.txt")
        .expect("untracked item");
    assert_eq!(item.state, FileState::Untracked);
    assert_eq!(item.eligibility, FileCommitEligibility::Allowed);

    let initial_diff = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToWorktree, false)
        .expect("initial head to worktree diff");
    assert!(text(&initial_diff.content).contains("+first line"));
    assert!(text(&initial_diff.content).contains("+second line"));
    let staged_empty = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToIndex, false)
        .expect("untracked head to index");
    assert_eq!(text(&staged_empty.content), "");
    let worktree_from_index = service
        .file_diff(
            &worktree,
            "首次.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("untracked index to worktree");
    assert!(text(&worktree_from_index.content).contains("+first line"));

    sandbox.git_ok(&repo, &["add", "--", "首次.txt"]);
    let index_before = fs::read(repo.join(".git/index")).expect("read index");
    let staged_overview = service.overview(&worktree).expect("staged overview");
    let staged_item = staged_overview
        .files
        .iter()
        .find(|file| file.path == "首次.txt")
        .expect("staged item");
    assert_eq!(
        staged_item.state,
        FileState::Changed {
            index: StatusCode::Added,
            worktree: StatusCode::Unchanged,
        }
    );
    assert_eq!(staged_item.eligibility, FileCommitEligibility::Allowed);
    let initial_staged = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToIndex, false)
        .expect("initial head to index diff");
    assert!(text(&initial_staged.content).contains("+first line"));
    assert!(text(&initial_staged.content).contains("+second line"));
    let initial_worktree = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToWorktree, false)
        .expect("initial head to worktree staged diff");
    assert!(text(&initial_worktree.content).contains("+first line"));
    assert!(text(&initial_worktree.content).contains("+second line"));
    let index_clean = service
        .file_diff(
            &worktree,
            "首次.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("index to worktree clean");
    assert_eq!(text(&index_clean.content), "");

    fs::write(
        repo.join("首次.txt"),
        "first line\nsecond line\nthird line\n",
    )
    .expect("modify staged file");
    let changed_overview = service.overview(&worktree).expect("changed overview");
    let changed = changed_overview
        .files
        .iter()
        .find(|file| file.path == "首次.txt")
        .expect("changed item");
    assert_eq!(
        changed.state,
        FileState::Changed {
            index: StatusCode::Added,
            worktree: StatusCode::Modified,
        }
    );
    assert_eq!(
        changed.eligibility,
        FileCommitEligibility::Blocked(CommitBlockReason::TwoLayerChanges)
    );
    let staged_layer = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToIndex, false)
        .expect("staged layer");
    assert!(text(&staged_layer.content).contains("+second line"));
    assert!(!text(&staged_layer.content).contains("+third line"));
    let worktree_layer = service
        .file_diff(
            &worktree,
            "首次.txt",
            DiffComparison::IndexToWorktree,
            false,
        )
        .expect("worktree layer");
    assert!(text(&worktree_layer.content).contains("+third line"));
    let combined = service
        .file_diff(&worktree, "首次.txt", DiffComparison::HeadToWorktree, false)
        .expect("combined initial diff");
    assert!(text(&combined.content).contains("+first line"));
    assert!(text(&combined.content).contains("+third line"));
    assert_eq!(
        fs::read(repo.join(".git/index")).expect("read index after"),
        index_before
    );
    assert!(!repo.join(".git/index.lock").exists());
}

#[test]
fn reports_binary_and_truncated_large_file_previews() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("二进制与大文件");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "占位.txt", "placeholder\n", "初始");
    let binary = repo.join("二进制.bin");
    fs::write(&binary, [0u8, 1, 2, 3, 0, 255, 254, 65]).expect("write binary");
    sandbox.git_ok(&repo, &["add", "--", "二进制.bin"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "提交二进制"]);
    fs::write(&binary, [0u8, 9, 8, 7, 0, 66, 67, 68]).expect("modify binary");
    fs::write(repo.join("新增二进制.bin"), [0u8, 1, 0, 2, 3]).expect("write untracked binary");
    let mut large = String::from("HEAD_SENTINEL\n");
    large.push_str(&"x".repeat(DIFF_PREVIEW_LIMIT_BYTES + 4096));
    large.push_str("\nTAIL_SENTINEL\n");
    fs::write(repo.join("大文件.txt"), large).expect("write large file");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("overview");
    let binary_item = overview
        .files
        .iter()
        .find(|file| file.path == "二进制.bin")
        .expect("binary item");
    assert_eq!(binary_item.eligibility, FileCommitEligibility::Allowed);

    let binary_diff = service
        .file_diff(
            &worktree,
            "二进制.bin",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("binary diff");
    match binary_diff.content {
        DiffContent::Binary { summary } => assert!(summary.contains("二进制")),
        other => panic!("expected binary diff, got {other:?}"),
    }
    let binary_untracked = service
        .file_diff(
            &worktree,
            "新增二进制.bin",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("untracked binary diff");
    assert!(matches!(
        binary_untracked.content,
        DiffContent::Binary { .. }
    ));

    let large_diff = service
        .file_diff(
            &worktree,
            "大文件.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("large diff");
    match large_diff.content {
        DiffContent::Text { patch, truncated } => {
            assert!(truncated);
            assert!(patch.len() <= DIFF_PREVIEW_LIMIT_BYTES);
            assert!(patch.contains("HEAD_SENTINEL"));
            assert!(!patch.contains("TAIL_SENTINEL"));
        }
        other => panic!("expected truncated text diff, got {other:?}"),
    }

    sandbox.git_ok(&repo, &["add", "--", "二进制.bin"]);
    let index_before = fs::read(repo.join(".git/index")).expect("read index");
    let staged_binary = service
        .file_diff(&worktree, "二进制.bin", DiffComparison::HeadToIndex, false)
        .expect("staged binary diff");
    assert!(matches!(staged_binary.content, DiffContent::Binary { .. }));
    assert_eq!(
        fs::read(repo.join(".git/index")).expect("read index after"),
        index_before
    );
    assert!(!repo.join(".git/index.lock").exists());
}

#[test]
fn large_tracked_and_untracked_diffs_truncate_at_preview_limit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("大文件截断");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "OLD_HEAD\n", "初始");

    let mut tracked_body = String::from("TRACKED_HEAD_SENTINEL\n");
    tracked_body.push_str(&"a".repeat(DIFF_PREVIEW_LIMIT_BYTES * 2));
    tracked_body.push_str("\nTRACKED_TAIL_SENTINEL\n");
    fs::write(repo.join("tracked.txt"), &tracked_body).expect("write large tracked");

    let mut untracked_body = String::from("UNTRACKED_HEAD_SENTINEL\n");
    untracked_body.push_str(&"b".repeat(DIFF_PREVIEW_LIMIT_BYTES * 2));
    untracked_body.push_str("\nUNTRACKED_TAIL_SENTINEL\n");
    fs::write(repo.join("untracked.txt"), &untracked_body).expect("write large untracked");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    for comparison in [
        DiffComparison::HeadToWorktree,
        DiffComparison::IndexToWorktree,
    ] {
        let diff = service
            .file_diff(&worktree, "tracked.txt", comparison, false)
            .expect("large tracked diff");
        let (patch, truncated) = text_state(&diff.content);
        assert!(truncated);
        assert_eq!(patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
        assert!(patch.contains("TRACKED_HEAD_SENTINEL"));
        assert!(!patch.contains("TRACKED_TAIL_SENTINEL"));

        let untracked = service
            .file_diff(&worktree, "untracked.txt", comparison, false)
            .expect("large untracked diff");
        let (untracked_patch, untracked_truncated) = text_state(&untracked.content);
        assert!(untracked_truncated);
        assert_eq!(untracked_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
        assert!(untracked_patch.contains("UNTRACKED_HEAD_SENTINEL"));
        assert!(!untracked_patch.contains("UNTRACKED_TAIL_SENTINEL"));

        for (path, tail) in [("tracked.txt", "TRACKED_TAIL_SENTINEL"), ("untracked.txt", "UNTRACKED_TAIL_SENTINEL")] {
            let expanded = service.file_diff_for_preview(&worktree, path, comparison, false, true).unwrap();
            let (text, cut) = text_state(&expanded.content);
            assert!(!cut);
            assert!(text.contains(tail));
            let normal = service.file_diff(&worktree, path, comparison, false).unwrap();
            assert!(text_state(&normal.content).1, "扩大预览不得污染默认缓存");
        }
    }

    sandbox.git_ok(&repo, &["add", "--", "tracked.txt"]);
    let staged = service
        .file_diff(&worktree, "tracked.txt", DiffComparison::HeadToIndex, false)
        .expect("large staged tracked diff");
    let (staged_patch, staged_truncated) = text_state(&staged.content);
    assert!(staged_truncated);
    assert_eq!(staged_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
    assert!(staged_patch.contains("TRACKED_HEAD_SENTINEL"));
    assert!(!staged_patch.contains("TRACKED_TAIL_SENTINEL"));
}

#[test]
fn handles_exact_limit_plus_one_and_split_utf8_boundaries() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("边界截断");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "boundary.txt", "a\n", "初始");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    // Measure exact diff header + hunk wrapper overhead for a single-line replacement.
    fs::write(repo.join("boundary.txt"), "x\n").expect("write probe");
    let probe = service
        .file_diff(
            &worktree,
            "boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("probe tracked diff");
    let (probe_patch, probe_truncated) = text_state(&probe.content);
    assert!(!probe_truncated);
    let tracked_overhead = probe_patch.len() - 1;

    // Exact DIFF_PREVIEW_LIMIT_BYTES: must NOT be truncated.
    let exact_payload = format!(
        "{}\n",
        "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - tracked_overhead)
    );
    fs::write(repo.join("boundary.txt"), &exact_payload).expect("write exact tracked");
    let exact = service
        .file_diff(
            &worktree,
            "boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("exact tracked diff");
    let (exact_patch, exact_truncated) = text_state(&exact.content);
    assert!(!exact_truncated);
    assert_eq!(exact_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);

    // DIFF_PREVIEW_LIMIT_BYTES + 1: MUST be truncated to DIFF_PREVIEW_LIMIT_BYTES.
    let plus_one_payload = format!(
        "{}\n",
        "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - tracked_overhead + 1)
    );
    fs::write(repo.join("boundary.txt"), &plus_one_payload).expect("write plus-one tracked");
    let plus_one = service
        .file_diff(
            &worktree,
            "boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("plus-one tracked diff");
    let (plus_one_patch, plus_one_truncated) = text_state(&plus_one.content);
    assert!(plus_one_truncated);
    assert_eq!(plus_one_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);

    // Multi-byte UTF-8 character ('中', 3 bytes) split across DIFF_PREVIEW_LIMIT_BYTES.
    // `tracked_overhead` includes the trailing `\n` from the `"x\n"` probe, so the prefix before
    // the payload is `tracked_overhead - 1` bytes. Placing `DIFF_PREVIEW_LIMIT_BYTES - tracked_overhead`
    // `'x'` bytes puts `'中'` starting at byte index `DIFF_PREVIEW_LIMIT_BYTES - 1`.
    let split_utf8_payload = format!(
        "{}中tail\n",
        "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - tracked_overhead)
    );
    fs::write(repo.join("boundary.txt"), &split_utf8_payload).expect("write split utf8 tracked");
    let split_utf8 = service
        .file_diff(
            &worktree,
            "boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("split utf8 tracked diff");
    let (split_patch, split_truncated) = text_state(&split_utf8.content);
    assert!(split_truncated);
    assert_eq!(split_patch.len(), DIFF_PREVIEW_LIMIT_BYTES - 1);
    assert!(split_patch.ends_with('x'));
    assert!(!split_patch.contains('中'));

    // Repeat exact / +1 / split-UTF-8 checks for untracked (--no-index) diffs.
    fs::write(repo.join("untracked_boundary.txt"), "x\n").expect("write untracked probe");
    let untracked_probe = service
        .file_diff(
            &worktree,
            "untracked_boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("probe untracked diff");
    let (untracked_probe_patch, _) = text_state(&untracked_probe.content);
    let untracked_overhead = untracked_probe_patch.len() - 1;

    fs::write(
        repo.join("untracked_boundary.txt"),
        format!(
            "{}\n",
            "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - untracked_overhead)
        ),
    )
    .expect("write exact untracked");
    let untracked_exact = service
        .file_diff(
            &worktree,
            "untracked_boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("exact untracked diff");
    let (untracked_exact_patch, untracked_exact_truncated) = text_state(&untracked_exact.content);
    assert!(!untracked_exact_truncated);
    assert_eq!(untracked_exact_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);

    fs::write(
        repo.join("untracked_boundary.txt"),
        format!(
            "{}\n",
            "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - untracked_overhead + 1)
        ),
    )
    .expect("write plus-one untracked");
    let untracked_plus_one = service
        .file_diff(
            &worktree,
            "untracked_boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("plus-one untracked diff");
    let (untracked_plus_one_patch, untracked_plus_one_truncated) =
        text_state(&untracked_plus_one.content);
    assert!(untracked_plus_one_truncated);
    assert_eq!(untracked_plus_one_patch.len(), DIFF_PREVIEW_LIMIT_BYTES);

    fs::write(
        repo.join("untracked_boundary.txt"),
        format!(
            "{}中tail\n",
            "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - untracked_overhead)
        ),
    )
    .expect("write split utf8 untracked");
    let untracked_split = service
        .file_diff(
            &worktree,
            "untracked_boundary.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("split utf8 untracked diff");
    let (untracked_split_patch, untracked_split_truncated) = text_state(&untracked_split.content);
    assert!(untracked_split_truncated);
    assert_eq!(untracked_split_patch.len(), DIFF_PREVIEW_LIMIT_BYTES - 1);
    assert!(untracked_split_patch.ends_with('x'));
    assert!(!untracked_split_patch.contains('中'));
}

#[cfg(unix)]
#[test]
fn reports_git_command_failed_with_stderr_when_bounded_diff_fails() {
    use std::os::unix::fs::PermissionsExt;
    use yug_git_core::GitCli;

    let sandbox = TestSandbox::new();
    let repo = sandbox.path("差异失败");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "base\n", "初始");
    fs::write(repo.join("file.txt"), "changed\n").expect("modify file");

    let wrapper = sandbox.path("failing-git.sh");
    fs::write(
        &wrapper,
        "#!/bin/sh\n\
         is_diff=0\n\
         is_numstat=0\n\
         for arg in \"$@\"; do\n\
           if [ \"$arg\" = \"diff\" ]; then is_diff=1; fi\n\
           if [ \"$arg\" = \"--numstat\" ]; then is_numstat=1; fi\n\
         done\n\
         if [ \"$is_diff\" = \"1\" ] && [ \"$is_numstat\" = \"0\" ]; then\n\
           printf 'synthetic diff failure\\n' >&2\n\
           exit 128\n\
         fi\n\
         exec git \"$@\"\n",
    )
    .expect("write git wrapper");
    let mut perms = fs::metadata(&wrapper).expect("wrapper meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&wrapper, perms).expect("chmod wrapper");

    let dir = sandbox.path("appdata-fail");
    fs::create_dir_all(&dir).expect("create appdata");
    let mut service =
        WorkspaceService::with_git(dir.join("settings.json"), GitCli::with_program(&wrapper))
            .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");

    let error = service
        .file_diff(&worktree, "file.txt", DiffComparison::HeadToWorktree, false)
        .expect_err("non-zero git diff must fail");
    assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
    assert!(error
        .diagnostics()
        .unwrap_or_default()
        .contains("synthetic diff failure"));
}

#[test]
fn file_diff_full_context_expands_lines_and_respects_128kib_truncation_limit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("full-ctx-diff");
    sandbox.init_repo(&repo);

    let mut lines: Vec<String> = (1..=40).map(|i| format!("row-{i:02}")).collect();
    sandbox.commit_file(&repo, "ctx.txt", &format!("{}\n", lines.join("\n")), "init");
    lines[20] = "row-21-edited".to_owned();
    fs::write(repo.join("ctx.txt"), format!("{}\n", lines.join("\n"))).unwrap();

    let mut big_lines: Vec<String> = (0..2200)
        .map(|i| format!("payload-{i:04}-{}", "x".repeat(64)))
        .collect();
    sandbox.commit_file(
        &repo,
        "large.txt",
        &format!("{}\n", big_lines.join("\n")),
        "init large",
    );
    big_lines[10] = "payload-0010-edited".to_owned();
    fs::write(
        repo.join("large.txt"),
        format!("{}\n", big_lines.join("\n")),
    )
    .unwrap();

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    let compact = service
        .file_diff(&wt, "ctx.txt", DiffComparison::HeadToWorktree, false)
        .expect("compact diff");
    let full = service
        .file_diff(&wt, "ctx.txt", DiffComparison::HeadToWorktree, true)
        .expect("full diff");

    match (&compact.content, &full.content) {
        (
            DiffContent::Text {
                patch: compact_patch,
                ..
            },
            DiffContent::Text {
                patch: full_patch,
                truncated,
            },
        ) => {
            assert!(!truncated);
            assert!(!compact_patch.contains("row-01"));
            assert!(full_patch.contains("row-01"));
            assert!(full_patch.contains("row-40"));
            assert!(full_patch.contains("+row-21-edited"));
        }
        other => panic!("expected text diffs, got {other:?}"),
    }

    let large_full = service
        .file_diff(&wt, "large.txt", DiffComparison::HeadToWorktree, true)
        .expect("large full diff");
    match large_full.content {
        DiffContent::Text { patch, truncated } => {
            assert!(truncated, "full context exceeding 128 KiB must truncate");
            assert!(patch.len() <= DIFF_PREVIEW_LIMIT_BYTES);
        }
        other => panic!("expected truncated text diff, got {other:?}"),
    }
}

#[test]
fn reads_untracked_literal_dash_filename_diff() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("dash-file-diff");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "初始");
    fs::write(repo.join("-"), "dash content\n").expect("write dash file");

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    let diff = service
        .file_diff(&wt, "-", DiffComparison::HeadToWorktree, false)
        .expect("dash file diff");
    assert!(text(&diff.content).contains("+dash content"));
}

#[test]
fn limits_untracked_directory_symlink_diff_without_leaking_nested_null_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("dir-symlink-diff");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "初始");

    let outside = sandbox.path("outside-dir");
    fs::create_dir_all(&outside).expect("create outside dir");
    fs::write(outside.join("null"), "SECRET_OUTSIDE_CONTENT\n").expect("write outside null");

    let link_path = repo.join("dir_link");
    #[cfg(unix)]
    let link_created = std::os::unix::fs::symlink(&outside, &link_path).is_ok();
    #[cfg(windows)]
    let link_created = std::os::windows::fs::symlink_dir(&outside, &link_path).is_ok();
    if !link_created {
        eprintln!("skipping symlink diff test: symlink creation not permitted on this host");
        return;
    }

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    let diff = service
        .file_diff(&wt, "dir_link", DiffComparison::HeadToWorktree, false)
        .expect("symlink dir diff should return limited preview");
    match diff.content {
        DiffContent::Limited { reason } => {
            assert!(reason.contains("符号链接"));
        }
        other => panic!("expected limited diff for untracked symlink, got {other:?}"),
    }
}

#[test]
fn file_diff_excludes_same_name_directory_children_for_worktree_and_staged() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("same-name-dir-diff");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "item", "old-item-line\n", "init");
    sandbox.commit_file(&repo, "中文", "旧中文内容\n", "init zh");

    // 1. 删除 item，创建同名目录并暂存无关子文件。
    fs::remove_file(repo.join("item")).expect("remove item");
    fs::create_dir_all(repo.join("item")).expect("mkdir item");
    fs::write(repo.join("item/other.txt"), "UNRELATED_CHILD_SECRET\n").expect("write child");
    sandbox.git_ok(&repo, &["add", "--", "item/other.txt"]);
    fs::write(repo.join("item/other.txt"), "UNRELATED_CHILD_WT\n").expect("edit child");

    // 2. 纯非 ASCII 路径重命名到同名目录下，并存在无关兄弟文件。
    fs::remove_file(repo.join("中文")).expect("remove zh");
    fs::create_dir_all(repo.join("中文")).expect("mkdir zh");
    fs::write(repo.join("中文/子文件"), "旧中文内容\n").expect("write zh renamed");
    fs::write(repo.join("中文/无关兄弟"), "ZH_SIBLING_NOISE\n").expect("write zh sibling");
    sandbox.git_ok(&repo, &["add", "--", "中文/子文件", "中文/无关兄弟"]);

    let service = service_and_settings(&sandbox);
    let wt = service.open_folder(&repo).expect("open repo");

    for cmp in [
        DiffComparison::HeadToWorktree,
        DiffComparison::HeadToIndex,
    ] {
        let diff = service
            .file_diff(&wt, "item", cmp, false)
            .expect("exact diff for deleted item");
        let patch = text(&diff.content);
        assert!(patch.contains("-old-item-line"), "missing item diff for {cmp:?}: {patch}");
        assert!(
            !patch.contains("item/other.txt")
                && !patch.contains("UNRELATED_CHILD_SECRET")
                && !patch.contains("UNRELATED_CHILD_WT"),
            "same-name directory child leaked into {cmp:?} diff: {patch}"
        );
    }

    let zh_diff = service
        .file_diff(&wt, "中文/子文件", DiffComparison::HeadToIndex, false)
        .expect("exact diff for non-ascii nested rename");
    let zh_patch = text(&zh_diff.content);
    assert!(
        !zh_patch.contains("ZH_SIBLING_NOISE") && !zh_patch.contains("无关兄弟"),
        "non-ascii sibling leaked into staged diff: {zh_patch}"
    );
}
