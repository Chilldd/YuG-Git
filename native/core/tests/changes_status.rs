mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitBlockReason, DiffComparison, DiffContent, ErrorKind, FileCommitEligibility, FileKind,
    FileState, FileStatus, Head, OngoingOperation, StatusCode, WorkspaceOverview, WorkspaceService,
};

fn service_and_settings(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn file<'a>(overview: &'a WorkspaceOverview, path: &str) -> &'a FileStatus {
    overview
        .files
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("missing status for {path}"))
}

fn blocked(file: &FileStatus, reason: CommitBlockReason) {
    assert_eq!(
        file.eligibility,
        FileCommitEligibility::Blocked(reason),
        "unexpected eligibility for {}",
        file.path
    );
    assert!(file.eligibility.reason_message().is_some());
}

#[test]
fn reports_dual_columns_and_commit_eligibility_for_regular_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("状态与资格");
    sandbox.init_repo(&repo);
    fs::write(repo.join(".gitignore"), "ignored.log\n").expect("write gitignore");
    for (path, content) in [
        ("仅暂存.txt", "base\n"),
        ("仅工作区.txt", "base\n"),
        ("暂存删除.txt", "old\n"),
        ("删除工作区.txt", "old\n"),
        ("两层.txt", "base\n"),
        ("暂存删除同名.txt", "old deleted\n"),
        ("旧 名.txt", "rename content\n"),
        ("根文件.txt", "root\n"),
    ] {
        sandbox.commit_file(&repo, path, content, &format!("提交 {path}"));
    }

    fs::write(repo.join("仅暂存.txt"), "staged\n").expect("write staged");
    sandbox.git_ok(&repo, &["add", "--", "仅暂存.txt"]);
    fs::write(repo.join("新增暂存.txt"), "added\n").expect("write added");
    sandbox.git_ok(&repo, &["add", "--", "新增暂存.txt"]);
    sandbox.git_ok(&repo, &["rm", "-q", "--", "暂存删除.txt"]);
    fs::write(repo.join("仅工作区.txt"), "worktree\n").expect("write worktree");
    fs::remove_file(repo.join("删除工作区.txt")).expect("delete worktree file");
    fs::write(repo.join("两层.txt"), "staged layer\n").expect("write first layer");
    sandbox.git_ok(&repo, &["add", "--", "两层.txt"]);
    fs::write(repo.join("两层.txt"), "worktree layer\n").expect("write second layer");
    sandbox.git_ok(&repo, &["rm", "-q", "--", "暂存删除同名.txt"]);
    fs::write(repo.join("暂存删除同名.txt"), "untracked replacement\n").expect("write replacement");
    sandbox.git_ok(&repo, &["mv", "--", "旧 名.txt", "新 名.txt"]);
    fs::write(repo.join("根文件.txt"), "root changed\n").expect("modify root file");
    fs::write(repo.join("未跟踪.txt"), "new\n").expect("write untracked");
    fs::write(repo.join("ignored.log"), "ignored\n").expect("write ignored");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_before = fs::read(repo.join(".git/index")).expect("read index");
    let overview = service.overview(&worktree).expect("read overview");
    assert_eq!(overview.operation, None);
    assert!(overview.files.iter().all(|file| file.path != "ignored.log"));

    let staged_only = file(&overview, "仅暂存.txt");
    assert_eq!(
        staged_only.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Unchanged,
        }
    );
    assert_eq!(staged_only.kind, FileKind::Regular);
    assert_eq!(staged_only.eligibility, FileCommitEligibility::Allowed);
    assert!(staged_only.is_committable());

    let worktree_only = file(&overview, "仅工作区.txt");
    assert_eq!(
        worktree_only.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Modified,
        }
    );
    assert_eq!(worktree_only.eligibility, FileCommitEligibility::Allowed);

    let added = file(&overview, "新增暂存.txt");
    assert_eq!(
        added.state,
        FileState::Changed {
            index: StatusCode::Added,
            worktree: StatusCode::Unchanged,
        }
    );
    assert_eq!(added.eligibility, FileCommitEligibility::Allowed);

    let staged_delete = file(&overview, "暂存删除.txt");
    assert_eq!(
        staged_delete.state,
        FileState::Changed {
            index: StatusCode::Deleted,
            worktree: StatusCode::Unchanged,
        }
    );
    assert_eq!(staged_delete.eligibility, FileCommitEligibility::Allowed);

    let worktree_delete = file(&overview, "删除工作区.txt");
    assert_eq!(
        worktree_delete.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Deleted,
        }
    );
    assert_eq!(worktree_delete.eligibility, FileCommitEligibility::Allowed);

    let root = file(&overview, "根文件.txt");
    assert_eq!(
        root.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Modified,
        }
    );
    assert_eq!(root.eligibility, FileCommitEligibility::Allowed);

    let untracked = file(&overview, "未跟踪.txt");
    assert_eq!(untracked.state, FileState::Untracked);
    assert_eq!(untracked.state.index_status(), None);
    assert_eq!(untracked.state.worktree_status(), None);
    assert_eq!(untracked.eligibility, FileCommitEligibility::Allowed);

    let two_layer = file(&overview, "两层.txt");
    assert_eq!(
        two_layer.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Modified,
        }
    );
    blocked(two_layer, CommitBlockReason::TwoLayerChanges);

    let delete_then_untracked = file(&overview, "暂存删除同名.txt");
    assert_eq!(
        delete_then_untracked.state,
        FileState::Changed {
            index: StatusCode::Deleted,
            worktree: StatusCode::Untracked,
        }
    );
    assert_eq!(
        delete_then_untracked.state.index_status(),
        Some(StatusCode::Deleted)
    );
    assert_eq!(
        delete_then_untracked.state.worktree_status(),
        Some(StatusCode::Untracked)
    );
    blocked(delete_then_untracked, CommitBlockReason::TwoLayerChanges);

    let renamed = file(&overview, "新 名.txt");
    assert_eq!(renamed.original_path.as_deref(), Some("旧 名.txt"));
    assert_eq!(
        renamed.state,
        FileState::Changed {
            index: StatusCode::Renamed,
            worktree: StatusCode::Unchanged,
        }
    );
    assert_eq!(renamed.eligibility, FileCommitEligibility::Allowed);
    assert!(overview.files.iter().all(|file| file.path != "旧 名.txt"));
    assert_eq!(
        overview
            .files
            .iter()
            .filter(|file| file.path == "暂存删除同名.txt")
            .count(),
        1
    );

    assert_eq!(
        service
            .file_eligibility(&worktree, "两层.txt")
            .expect("eligibility by path"),
        FileCommitEligibility::Blocked(CommitBlockReason::TwoLayerChanges)
    );
    let unknown = service
        .file_eligibility(&worktree, "不存在.txt")
        .expect_err("unknown path rejected");
    assert_eq!(unknown.kind(), ErrorKind::InvalidRequest);
    let empty = service
        .file_eligibility(&worktree, "")
        .expect_err("empty path rejected");
    assert_eq!(empty.kind(), ErrorKind::InvalidRequest);
    let unknown_diff = service
        .file_diff(
            &worktree,
            "不存在.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect_err("unknown diff path rejected");
    assert_eq!(unknown_diff.kind(), ErrorKind::InvalidRequest);

    assert_eq!(
        fs::read(repo.join(".git/index")).expect("read index after"),
        index_before
    );
    assert!(!repo.join(".git/index.lock").exists());
}

#[test]
fn blocks_entire_worktree_for_conflicts_ongoing_operations_and_detached_head() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("只读仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "冲突.txt", "base\n", "基础");
    sandbox.commit_file(&repo, "其他.txt", "other base\n", "其他文件");
    sandbox.git_ok(&repo, &["branch", "other"]);
    sandbox.git_ok(&repo, &["checkout", "-q", "other"]);
    sandbox.commit_file(&repo, "冲突.txt", "other change\n", "另一分支");
    sandbox.git_ok(&repo, &["checkout", "-q", "main"]);
    sandbox.commit_file(&repo, "冲突.txt", "main change\n", "主分支");
    let merge = sandbox.git(&repo, &["merge", "other"]);
    assert!(!merge.status.success(), "merge should conflict");
    fs::write(repo.join("其他.txt"), "modified\n").expect("modify other file");
    fs::write(repo.join("未跟踪.txt"), "untracked\n").expect("write untracked");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let conflict_overview = service.overview(&worktree).expect("conflict overview");
    assert_eq!(conflict_overview.operation, Some(OngoingOperation::Merge));
    assert!(conflict_overview.files.len() >= 3);
    for item in &conflict_overview.files {
        blocked(item, CommitBlockReason::UnresolvedConflict);
    }

    fs::write(repo.join("冲突.txt"), "resolved\n").expect("resolve conflict");
    sandbox.git_ok(&repo, &["add", "--", "冲突.txt"]);
    let operation_overview = service.overview(&worktree).expect("ongoing merge overview");
    assert_eq!(operation_overview.operation, Some(OngoingOperation::Merge));
    assert!(operation_overview
        .files
        .iter()
        .all(|item| !item.is_unmerged()));
    for item in &operation_overview.files {
        blocked(item, CommitBlockReason::OngoingOperation);
    }

    let detached_repo = sandbox.path("分离仓库");
    sandbox.init_repo(&detached_repo);
    sandbox.commit_file(&detached_repo, "文件.txt", "base\n", "基础");
    sandbox.git_ok(&detached_repo, &["checkout", "-q", "--detach", "HEAD"]);
    fs::write(detached_repo.join("文件.txt"), "changed\n").expect("modify detached file");
    fs::write(detached_repo.join("未跟踪.txt"), "new\n").expect("write detached untracked");
    let detached_tree = service
        .open_folder(&detached_repo)
        .expect("open detached repo");
    let detached_overview = service.overview(&detached_tree).expect("detached overview");
    assert!(matches!(detached_overview.head, Head::Detached { .. }));
    assert_eq!(detached_overview.files.len(), 2);
    for item in &detached_overview.files {
        blocked(item, CommitBlockReason::DetachedHead);
    }
}

#[test]
fn blocks_submodule_type_change_and_overlapping_paths() {
    let sandbox = TestSandbox::new();
    let sub_source = sandbox.path("子仓库源");
    sandbox.init_repo(&sub_source);
    sandbox.commit_file(&sub_source, "子文件.txt", "sub\n", "子模块初始");

    let repo = sandbox.path("子模块仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "普通.txt", "base\n", "普通文件");
    let sub_path = sub_source.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(
        &repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "-q",
            &sub_path,
            "子模块",
        ],
    );
    sandbox.git_ok(&repo, &["commit", "-qm", "添加子模块"]);
    let submodule_dir = repo.join("子模块");
    fs::write(submodule_dir.join("子文件.txt"), "sub changed\n").expect("modify submodule");
    fs::write(submodule_dir.join("子未跟踪.txt"), "new\n").expect("untracked submodule file");
    fs::write(repo.join("普通.txt"), "changed\n").expect("modify regular");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open submodule repo");
    let overview = service.overview(&worktree).expect("submodule overview");
    let submodule = file(&overview, "子模块");
    assert_eq!(submodule.kind, FileKind::Submodule);
    assert!(submodule.is_submodule());
    blocked(submodule, CommitBlockReason::Submodule);
    let diff = service
        .file_diff(&worktree, "子模块", DiffComparison::HeadToWorktree, false)
        .expect("submodule diff limited");
    match diff.content {
        yug_git_core::DiffContent::Limited { reason } => assert!(reason.contains("子模块")),
        other => panic!("expected limited submodule diff, got {other:?}"),
    }
    assert_eq!(
        file(&overview, "普通.txt").eligibility,
        FileCommitEligibility::Allowed
    );

    let type_repo = sandbox.path("类型变化仓库");
    sandbox.init_repo(&type_repo);
    sandbox.commit_file(&type_repo, "类型变化.txt", "target\n", "初始");
    let blob = sandbox
        .git_ok(&type_repo, &["rev-parse", "HEAD:类型变化.txt"])
        .trim()
        .to_owned();
    sandbox.git_ok(
        &type_repo,
        &[
            "update-index",
            "--cacheinfo",
            &format!("120000,{blob},类型变化.txt"),
        ],
    );
    let type_tree = service.open_folder(&type_repo).expect("open type repo");
    let type_overview = service.overview(&type_tree).expect("type overview");
    let type_change = file(&type_overview, "类型变化.txt");
    assert_eq!(
        type_change.state.index_status(),
        Some(StatusCode::TypeChanged)
    );
    assert_eq!(type_change.kind, FileKind::Regular);
    blocked(type_change, CommitBlockReason::TypeChanged);

    let overlap_repo = sandbox.path("重叠路径仓库");
    sandbox.init_repo(&overlap_repo);
    sandbox.commit_file(&overlap_repo, "旧源.txt", "unique rename content\n", "初始");
    sandbox.git_ok(&overlap_repo, &["mv", "--", "旧源.txt", "新目标.txt"]);
    fs::write(overlap_repo.join("旧源.txt"), "recreated\n").expect("recreate old path");
    let overlap_tree = service
        .open_folder(&overlap_repo)
        .expect("open overlap repo");
    let overlap_overview = service.overview(&overlap_tree).expect("overlap overview");
    let renamed = file(&overlap_overview, "新目标.txt");
    assert_eq!(renamed.original_path.as_deref(), Some("旧源.txt"));
    blocked(renamed, CommitBlockReason::OverlappingPath);
    let recreated = file(&overlap_overview, "旧源.txt");
    assert_eq!(recreated.state, FileState::Untracked);
    blocked(recreated, CommitBlockReason::OverlappingPath);
}

#[test]
fn shows_unrecognized_rename_as_separate_delete_and_untracked_items() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("未识别重命名");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "未识别旧.txt", "rename unique\n", "初始");
    let old_path = repo.join("未识别旧.txt");
    let new_path = repo.join("未识别新.txt");
    fs::rename(&old_path, &new_path).expect("rename on disk only");
    assert!(!old_path.exists() && new_path.exists());

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("overview");
    let deleted = file(&overview, "未识别旧.txt");
    assert_eq!(deleted.original_path, None);
    assert_eq!(
        deleted.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Deleted,
        }
    );
    assert_eq!(deleted.eligibility, FileCommitEligibility::Allowed);
    let added = file(&overview, "未识别新.txt");
    assert_eq!(added.original_path, None);
    assert_eq!(added.state, FileState::Untracked);
    assert_eq!(added.eligibility, FileCommitEligibility::Allowed);
    assert_eq!(overview.files.len(), 2);

    let deleted_diff = service
        .file_diff(
            &worktree,
            "未识别旧.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("deleted diff");
    assert!(text_patch(&deleted_diff.content).contains("-rename unique"));
    let added_diff = service
        .file_diff(
            &worktree,
            "未识别新.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("added diff");
    assert!(text_patch(&added_diff.content).contains("+rename unique"));
}

fn text_patch(content: &yug_git_core::DiffContent) -> &str {
    match content {
        yug_git_core::DiffContent::Text { patch, .. } => patch,
        other => panic!("expected text diff, got {other:?}"),
    }
}

#[test]
fn staged_rename_preview_tracks_included_config_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("切换重命名配置");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old.txt", "rename me\n", "初始");
    let config = repo.join(".git/rename.conf");
    fs::write(&config, "[status]\nrenames = true\n").unwrap();
    sandbox.git_ok(&repo, &["config", "include.path", "rename.conf"]);
    sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);
    let service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).unwrap();
    let preview = |path| service.file_diff(&worktree, path, DiffComparison::HeadToIndex, false);
    preview("new.txt").expect("预览重命名目标");
    fs::write(&config, "[status]\nrenames = false\n").unwrap();
    let overview = service.overview(&worktree).unwrap();
    assert_eq!(overview.files.len(), 2);
    let deleted = preview("old.txt").expect("关闭重命名识别后可预览删除项");
    assert!(text_patch(&deleted.content).contains("-rename me"));
    let added = preview("new.txt").expect("新增项单独展示");
    assert!(text_patch(&added.content).contains("+rename me"));
}

#[test]
fn previews_split_staged_rename_entries_when_rename_detection_disabled() {
    for (key, value) in [("diff.renames", "false"), ("status.renames", "false")] {
        let sandbox = TestSandbox::new();
        let repo = sandbox.path(&format!("禁用重命名-{key}"));
        sandbox.init_repo(&repo);
        sandbox.commit_file(&repo, "旧源.txt", "唯一重命名内容\n", "初始");
        sandbox.git_ok(&repo, &["config", key, value]);
        sandbox.git_ok(&repo, &["mv", "--", "旧源.txt", "新目标.txt"]);

        let service = service_and_settings(&sandbox);
        let worktree = service.open_folder(&repo).expect("open repo");
        let overview = service.overview(&worktree).expect("overview");
        assert_eq!(
            overview.files.len(),
            2,
            "unexpected overview for {key}={value}"
        );
        let deleted = file(&overview, "旧源.txt");
        assert_eq!(deleted.original_path, None);
        assert_eq!(
            deleted.state,
            FileState::Changed {
                index: StatusCode::Deleted,
                worktree: StatusCode::Unchanged,
            }
        );
        let added = file(&overview, "新目标.txt");
        assert_eq!(added.original_path, None);
        assert_eq!(
            added.state,
            FileState::Changed {
                index: StatusCode::Added,
                worktree: StatusCode::Unchanged,
            }
        );

        for comparison in [DiffComparison::HeadToWorktree, DiffComparison::HeadToIndex] {
            let deleted_diff = service
                .file_diff(&worktree, "旧源.txt", comparison, false)
                .expect("deleted source diff");
            assert!(text_patch(&deleted_diff.content).contains("-唯一重命名内容"));
            let added_diff = service
                .file_diff(&worktree, "新目标.txt", comparison, false)
                .expect("added target diff");
            assert!(text_patch(&added_diff.content).contains("+唯一重命名内容"));
        }
    }
}

#[test]
fn blocks_untracked_nested_repository_directory_from_selection_and_diff() {
    let sandbox = TestSandbox::new();
    let parent = sandbox.path("父仓库");
    sandbox.init_repo(&parent);
    sandbox.commit_file(&parent, "父 文件.txt", "parent\n", "父仓库初始提交");
    let nested = parent.join("嵌套仓库");
    sandbox.init_repo(&nested);
    sandbox.commit_file(&nested, "子文件.txt", "child\n", "嵌套仓库初始提交");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&parent).expect("open parent repo");
    let overview = service.overview(&worktree).expect("parent overview");
    let nested_item = file(&overview, "嵌套仓库/");
    assert_eq!(nested_item.state, FileState::Untracked);
    assert_eq!(nested_item.kind, FileKind::Directory);
    assert!(!nested_item.is_committable());
    blocked(nested_item, CommitBlockReason::UntrackedDirectory);
    assert!(nested_item
        .eligibility
        .reason_message()
        .expect("reason message")
        .contains("嵌套 Git 仓库"));
    assert!(overview
        .files
        .iter()
        .all(|item| item.path != "嵌套仓库/子文件.txt"));

    assert_eq!(
        service
            .file_eligibility(&worktree, "嵌套仓库/")
            .expect("directory eligibility"),
        FileCommitEligibility::Blocked(CommitBlockReason::UntrackedDirectory)
    );
    assert_eq!(
        service
            .file_eligibility(&worktree, "嵌套仓库/子文件.txt")
            .expect_err("nested file is not listed")
            .kind(),
        ErrorKind::InvalidRequest
    );
    for comparison in [
        DiffComparison::HeadToWorktree,
        DiffComparison::HeadToIndex,
        DiffComparison::IndexToWorktree,
    ] {
        let diff = service
            .file_diff(&worktree, "嵌套仓库/", comparison, false)
            .expect("directory diff is limited");
        match diff.content {
            DiffContent::Limited { reason } => {
                assert!(
                    reason.contains("嵌套 Git 仓库"),
                    "unexpected reason: {reason}"
                );
            }
            other => panic!("expected limited directory diff, got {other:?}"),
        }
    }
    let missing_slash = service
        .file_diff(&worktree, "嵌套仓库", DiffComparison::HeadToWorktree, false)
        .expect_err("directory path must match status path");
    assert_eq!(missing_slash.kind(), ErrorKind::InvalidRequest);
    let nested_file_diff = service
        .file_diff(
            &worktree,
            "嵌套仓库/子文件.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect_err("nested repo content must not be read as parent file diff");
    assert_eq!(nested_file_diff.kind(), ErrorKind::InvalidRequest);
}
