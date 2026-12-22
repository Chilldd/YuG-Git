mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    AheadBehind, DiffComparison, ErrorKind, FileState, GitCli, Head, OngoingOperation, StatusCode,
    UpstreamTracking, WorkspaceService,
};

fn settings_path(sandbox: &TestSandbox) -> std::path::PathBuf {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    dir.join("settings.json")
}

#[test]
fn reads_chinese_repository_from_subdirectory_and_keeps_reads_clean() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("仓库 项目");
    sandbox.init_repo(&repo);
    let commit = sandbox.commit_file(&repo, "中文 文件.txt", "内容\n", "初始提交");
    let nested = repo.join("子目录").join("深层");
    fs::create_dir_all(&nested).expect("create nested directory");

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let version = service.git_version().expect("read git version");
    assert!(
        version.starts_with("git version "),
        "unexpected version: {version}"
    );

    let from_root = service.open_folder(&repo).expect("open repo root");
    let from_child = service
        .open_folder(&nested)
        .expect("open from subdirectory");
    assert_eq!(from_root.id(), from_child.id());
    assert_eq!(from_root.root(), from_child.root());
    assert!(from_root.root().ends_with("仓库 项目"));
    assert!(from_root.root().join("中文 文件.txt").is_file());
    assert_eq!(service.repositories().len(), 1);

    let index_path = repo.join(".git").join("index");
    let index_before = fs::read(&index_path).expect("read index before overview");
    let overview = service.overview(&from_child).expect("read overview");
    let index_after = fs::read(&index_path).expect("read index after overview");
    assert_eq!(index_before, index_after);
    assert!(!repo.join(".git").join("index.lock").exists());

    assert!(overview.is_clean());
    assert_eq!(overview.current_branch(), Some("main"));
    assert_eq!(
        overview.head,
        Head::Branch {
            name: "main".to_owned(),
            commit: commit.clone(),
            upstream: None,
        }
    );
    assert_eq!(overview.branches.len(), 1);
    assert_eq!(overview.branches[0].name, "main");
    assert_eq!(overview.branches[0].commit, commit);
    assert!(overview.branches[0].is_current);
    assert_eq!(overview.branches[0].upstream, None);
    assert_eq!(overview.operation, None);
}

#[test]
fn refreshes_unborn_repository_status_on_each_call() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("空仓库");
    sandbox.init_repo(&repo);
    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let worktree = service.open_folder(&repo).expect("open empty repo");

    let clean = service.overview(&worktree).expect("read empty overview");
    assert!(clean.is_clean());
    assert_eq!(
        clean.head,
        Head::Unborn {
            branch: "main".to_owned()
        }
    );
    assert!(clean.branches.is_empty());

    fs::write(repo.join("预备 文件.txt"), "待提交").expect("write untracked file");
    let dirty = service.overview(&worktree).expect("refresh overview");
    assert!(!dirty.is_clean());
    assert_eq!(dirty.files.len(), 1);
    assert_eq!(dirty.files[0].path, "预备 文件.txt");
    assert_eq!(dirty.files[0].state, FileState::Untracked);
}

#[test]
fn reports_local_branches_upstream_tracking_and_detached_head() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("分支仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "根.txt", "one\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "feature"]);
    sandbox.git_ok(&repo, &["branch", "--set-upstream-to=main", "feature"]);
    sandbox.git_ok(&repo, &["checkout", "feature"]);
    let feature_commit = sandbox.commit_file(&repo, "根.txt", "feature change\n", "分支提交");
    sandbox.git_ok(&repo, &["checkout", "main"]);
    sandbox.commit_file(&repo, "根.txt", "main change\n", "主分支提交");
    sandbox.git_ok(&repo, &["checkout", "feature"]);

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("read overview");
    let expected_upstream = Some(UpstreamTracking {
        name: "main".to_owned(),
        ahead_behind: Some(AheadBehind {
            ahead: 1,
            behind: 1,
        }),
    });
    assert_eq!(
        overview.head,
        Head::Branch {
            name: "feature".to_owned(),
            commit: feature_commit,
            upstream: expected_upstream.clone(),
        }
    );
    assert_eq!(overview.branches.len(), 2);
    let feature = overview
        .branches
        .iter()
        .find(|branch| branch.name == "feature")
        .expect("feature branch listed");
    assert!(feature.is_current);
    assert_eq!(feature.upstream, expected_upstream);
    let main = overview
        .branches
        .iter()
        .find(|branch| branch.name == "main")
        .expect("main branch listed");
    assert!(!main.is_current);
    assert_eq!(main.upstream, None);

    let detached_commit = sandbox
        .git_ok(&repo, &["rev-parse", "HEAD"])
        .trim()
        .to_owned();
    sandbox.git_ok(&repo, &["checkout", "--detach", "HEAD"]);
    let detached = service.overview(&worktree).expect("read detached overview");
    assert_eq!(
        detached.head,
        Head::Detached {
            commit: detached_commit
        }
    );
    assert!(detached.branches.iter().all(|branch| !branch.is_current));
}

#[test]
fn linked_worktree_has_independent_identity_and_overview() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("主仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "共享.txt", "base\n", "初始提交");
    let linked_path = sandbox.path("关联 工作树");
    sandbox.git_ok(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            "linked-branch",
            linked_path.to_str().expect("utf-8 temp path"),
        ],
    );
    let linked_child = linked_path.join("子目录");
    fs::create_dir_all(&linked_child).expect("create linked child dir");

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let main_tree = service.open_folder(&repo).expect("open main worktree");
    let linked_tree = service
        .open_folder(&linked_child)
        .expect("open linked worktree child");
    let linked_tree_again = service
        .open_folder(&linked_path)
        .expect("open linked worktree root");
    assert_ne!(main_tree.id(), linked_tree.id());
    assert_eq!(linked_tree.id(), linked_tree_again.id());
    assert!(linked_tree.root().ends_with("关联 工作树"));
    assert_eq!(service.repositories().len(), 2);

    let main_overview = service.overview(&main_tree).expect("main overview");
    let linked_overview = service.overview(&linked_tree).expect("linked overview");
    assert_eq!(main_overview.current_branch(), Some("main"));
    assert_eq!(linked_overview.current_branch(), Some("linked-branch"));
    assert_eq!(
        linked_overview.head.commit(),
        linked_overview
            .branches
            .iter()
            .find(|branch| branch.is_current)
            .map(|branch| branch.commit.as_str())
    );
}

#[test]
fn reports_status_columns_renames_untracked_and_ignores() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("状态仓库");
    sandbox.init_repo(&repo);
    fs::write(repo.join(".gitignore"), "ignored.log\n").expect("write gitignore");
    sandbox.commit_file(&repo, "根.txt", "one\n", "根文件");
    sandbox.commit_file(&repo, "改 名.txt", "rename me\n", "重命名前");
    sandbox.commit_file(&repo, "删除.txt", "delete me\n", "待删除");

    fs::write(repo.join("根.txt"), "two\n").expect("modify root file");
    sandbox.git_ok(&repo, &["add", "--", "根.txt"]);
    fs::write(repo.join("根.txt"), "three\n").expect("modify root file again");
    fs::write(repo.join("未跟踪 文件.txt"), "new\n").expect("write untracked file");
    fs::write(repo.join("ignored.log"), "ignored\n").expect("write ignored file");
    fs::remove_file(repo.join("删除.txt")).expect("delete tracked file");
    sandbox.git_ok(&repo, &["mv", "改 名.txt", "新 名.txt"]);

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("read overview");
    assert!(!overview.is_clean());
    assert_eq!(overview.operation, None);

    let root = overview
        .files
        .iter()
        .find(|file| file.path == "根.txt")
        .expect("root file status");
    assert_eq!(
        root.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Modified,
        }
    );
    let untracked = overview
        .files
        .iter()
        .find(|file| file.path == "未跟踪 文件.txt")
        .expect("untracked status");
    assert_eq!(untracked.state, FileState::Untracked);
    assert_eq!(untracked.state.index_status(), None);
    let deleted = overview
        .files
        .iter()
        .find(|file| file.path == "删除.txt")
        .expect("deleted status");
    assert_eq!(
        deleted.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Deleted,
        }
    );
    let renamed = overview
        .files
        .iter()
        .find(|file| file.path == "新 名.txt")
        .expect("renamed status");
    assert_eq!(renamed.original_path.as_deref(), Some("改 名.txt"));
    assert_eq!(
        renamed.state,
        FileState::Changed {
            index: StatusCode::Renamed,
            worktree: StatusCode::Unchanged,
        }
    );
    assert!(overview.files.iter().all(|file| file.path != "ignored.log"));
}

#[test]
fn reports_conflict_and_merge_operation() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("冲突仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "冲突.txt", "base\n", "共同基础");
    sandbox.git_ok(&repo, &["branch", "other"]);

    sandbox.git_ok(&repo, &["checkout", "other"]);
    sandbox.commit_file(&repo, "冲突.txt", "other\n", "另一分支修改");
    sandbox.git_ok(&repo, &["checkout", "main"]);
    sandbox.commit_file(&repo, "冲突.txt", "main\n", "主分支修改");
    let merge = sandbox.git(&repo, &["merge", "other"]);
    assert!(!merge.status.success(), "merge should conflict");

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("read conflict overview");
    assert_eq!(overview.operation, Some(OngoingOperation::Merge));
    assert!(!overview.is_clean());
    let conflict = overview
        .files
        .iter()
        .find(|file| file.path == "冲突.txt")
        .expect("conflict file");
    assert!(conflict.is_unmerged());
    assert_eq!(
        conflict.state,
        FileState::Unmerged {
            index: StatusCode::Unmerged,
            worktree: StatusCode::Unmerged,
        }
    );
}

#[test]
fn distinguishes_repository_failure_from_clean_workspace() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("失效仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "文件.txt", "ok\n", "初始提交");
    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    assert!(service
        .overview(&worktree)
        .expect("clean overview")
        .is_clean());

    fs::remove_dir_all(repo.join(".git")).expect("remove repository metadata");
    let error = service
        .overview(&worktree)
        .expect_err("removed repository must fail instead of appearing clean");
    assert_eq!(error.kind(), ErrorKind::RepositoryUnavailable);
    assert!(!error.operation().is_empty());
    assert!(!error.target().is_empty());
    assert!(!error.reason().is_empty());
    assert!(!error.next_step().is_empty());
}

#[test]
fn rejects_nested_repository_after_metadata_is_moved_instead_of_reading_parent() {
    let sandbox = TestSandbox::new();
    let parent = sandbox.path("父仓库");
    sandbox.init_repo(&parent);
    sandbox.commit_file(&parent, "父文件.txt", "parent\n", "父初始提交");
    let nested = parent.join("嵌套仓库");
    sandbox.init_repo(&nested);
    sandbox.commit_file(&nested, "子文件.txt", "child\n", "子初始提交");

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let nested_tree = service.open_folder(&nested).expect("open nested repo");
    assert!(nested_tree.root().ends_with("嵌套仓库"));

    fs::rename(nested.join(".git"), nested.join(".git-moved")).expect("move nested metadata");

    let overview_error = service
        .overview(&nested_tree)
        .expect_err("refresh must reject nested repository that now resolves to parent");
    assert_eq!(overview_error.kind(), ErrorKind::RepositoryUnavailable);
    assert!(overview_error.target().ends_with("嵌套仓库"));
    assert!(!overview_error.reason().is_empty());

    let eligibility_error = service
        .file_eligibility(&nested_tree, "子文件.txt")
        .expect_err("eligibility must validate root before reading parent");
    assert_eq!(eligibility_error.kind(), ErrorKind::RepositoryUnavailable);

    let diff_error = service
        .file_diff(
            &nested_tree,
            "子文件.txt",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect_err("diff must validate root before reading parent");
    assert_eq!(diff_error.kind(), ErrorKind::RepositoryUnavailable);

    let activate_error = service
        .activate_repository(nested_tree.id())
        .expect_err("activation must reject nested repository that resolves to parent");
    assert_eq!(activate_error.kind(), ErrorKind::RepositoryUnavailable);

    let parent_tree = service
        .open_folder(&parent)
        .expect("parent repository still opens");
    let parent_overview = service
        .overview(&parent_tree)
        .expect("parent repository overview still reads");
    assert_eq!(parent_overview.current_branch(), Some("main"));
}

#[test]
fn rejects_bare_and_non_repository_directories() {
    let sandbox = TestSandbox::new();
    let bare = sandbox.path("裸仓库.git");
    fs::create_dir_all(&bare).expect("create bare directory");
    sandbox.git_ok(&bare, &["init", "--bare"]);
    let plain = sandbox.path("普通目录");
    fs::create_dir_all(&plain).expect("create plain directory");

    let mut service = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let bare_error = service
        .open_folder(&bare)
        .expect_err("bare repo unsupported");
    assert_eq!(bare_error.kind(), ErrorKind::BareRepositoryUnsupported);
    let plain_error = service.open_folder(&plain).expect_err("plain dir rejected");
    assert_eq!(plain_error.kind(), ErrorKind::RepositoryUnavailable);
    assert!(service.repositories().is_empty());
}

#[test]
fn missing_git_is_reported_as_git_unavailable() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("仓库");
    sandbox.init_repo(&repo);
    let missing = GitCli::with_program("yug-git-program-that-does-not-exist");
    let mut service =
        WorkspaceService::with_git(settings_path(&sandbox), missing).expect("load service");
    assert_eq!(
        service
            .git_version()
            .expect_err("version should fail")
            .kind(),
        ErrorKind::GitUnavailable
    );
    assert_eq!(
        service
            .open_folder(&repo)
            .expect_err("open should fail")
            .kind(),
        ErrorKind::GitUnavailable
    );
}

#[test]
fn detects_ongoing_cherry_pick_and_revert_in_reftable_repo() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("reftable-op-repo");
    fs::create_dir_all(&repo).unwrap();
    let init = sandbox.git(&repo, &["init", "--ref-format=reftable", "-b", "main"]);
    if !init.status.success() {
        // 本机 Git 版本不支持 reftable 后端时跳过。
        return;
    }
    sandbox.git_ok(&repo, &["config", "user.name", "Test User"]);
    sandbox.git_ok(&repo, &["config", "user.email", "test@example.com"]);
    sandbox.git_ok(&repo, &["config", "commit.gpgsign", "false"]);

    sandbox.commit_file(&repo, "file.txt", "line1\n", "base");
    sandbox.git_ok(&repo, &["branch", "side"]);
    sandbox.commit_file(&repo, "file.txt", "main-change\n", "main edit");
    sandbox.git_ok(&repo, &["checkout", "side"]);
    sandbox.commit_file(&repo, "file.txt", "side-change\n", "side edit");
    let side_commit = sandbox.git_ok(&repo, &["rev-parse", "HEAD"]).trim().to_owned();
    sandbox.git_ok(&repo, &["checkout", "main"]);

    // 1. 触发 cherry-pick 冲突
    let cp = sandbox.git(&repo, &["cherry-pick", &side_commit]);
    assert!(!cp.status.success(), "cherry-pick should conflict");

    let mut svc = WorkspaceService::with_git(settings_path(&sandbox), sandbox.git_cli())
        .expect("load service");
    let wt = svc.open_folder(&repo).expect("open reftable repo");
    let ov_cp = svc.overview(&wt).expect("overview during cherry-pick");
    assert_eq!(ov_cp.operation, Some(OngoingOperation::CherryPick));
    // 写前校验应拦截 create_stash
    let stash_err = svc
        .create_stash(&wt, yug_git_core::CreateStashRequest { message: None, include_untracked: false })
        .expect_err("create_stash must be blocked during reftable cherry-pick");
    assert_eq!(stash_err.kind(), ErrorKind::InvalidRequest);

    sandbox.git_ok(&repo, &["cherry-pick", "--abort"]);

    // 2. 触发 revert 冲突：再提交一次覆盖同一行，然后 revert 较早的 main edit
    let main_edit = sandbox.git_ok(&repo, &["rev-parse", "HEAD"]).trim().to_owned();
    sandbox.commit_file(&repo, "file.txt", "main-change-2\n", "main edit 2");
    let rv = sandbox.git(&repo, &["revert", &main_edit]);
    assert!(!rv.status.success(), "revert should conflict");

    let ov_rv = svc.overview(&wt).expect("overview during revert");
    assert_eq!(ov_rv.operation, Some(OngoingOperation::Revert));
    let stash_err_rv = svc
        .create_stash(&wt, yug_git_core::CreateStashRequest { message: None, include_untracked: false })
        .expect_err("create_stash must be blocked during reftable revert");
    assert_eq!(stash_err_rv.kind(), ErrorKind::InvalidRequest);
}
