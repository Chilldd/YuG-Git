mod common;

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;

use common::TestSandbox;
use yug_git_core::{
    BranchOpRefresh, CommitRequest, CommitSelection, ErrorKind, Head, OngoingOperation,
    WorkspaceService,
};

fn setup_bare_and_two_clones(sandbox: &TestSandbox) -> (PathBuf, PathBuf, PathBuf) {
    let bare = sandbox.path("remote.git");
    fs::create_dir_all(&bare).expect("create bare dir");
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);

    let local = sandbox.path("local");
    sandbox.init_repo(&local);
    sandbox.commit_file(&local, "a.txt", "v1\n", "初始提交");
    let bare_url = bare.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&local, &["remote", "add", "origin", &bare_url]);
    sandbox.git_ok(&local, &["push", "-u", "origin", "main"]);

    let peer = sandbox.path("peer");
    sandbox.git_ok(
        &sandbox.path("."),
        &["clone", "-b", "main", &bare_url, peer.to_str().unwrap()],
    );
    sandbox.configure_repo(&peer);

    (bare, local, peer)
}

#[test]
fn switch_branch_succeeds_and_allows_recovery_from_detached_head() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    let first = sandbox.commit_file(&repo, "a.txt", "v1\n", "首次提交");
    sandbox.git_ok(&repo, &["switch", "-c", "feature"]);
    sandbox.commit_file(&repo, "b.txt", "feat\n", "功能提交");

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    // 从 feature 切换到 main
    let switched = service.switch_branch(&wt, "main").unwrap();
    assert_eq!(switched.branch, "main");
    let BranchOpRefresh::Refreshed(ov) = switched.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov.current_branch(), Some("main"));
    assert!(!repo.join("b.txt").exists());

    // 切换到当前所在分支应被拒绝
    let same_err = service.switch_branch(&wt, "main").unwrap_err();
    assert_eq!(same_err.kind(), ErrorKind::InvalidRequest);

    // 进入分离 HEAD 后允许切回本地分支
    sandbox.git_ok(&repo, &["checkout", "--detach", &first]);
    let detached_ov = service.overview(&wt).unwrap();
    assert!(matches!(detached_ov.head, Head::Detached { .. }));

    let recovered = service.switch_branch(&wt, "feature").unwrap();
    assert_eq!(recovered.branch, "feature");
    let BranchOpRefresh::Refreshed(ov_after) = recovered.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov_after.current_branch(), Some("feature"));
    assert!(repo.join("b.txt").exists());
}

#[test]
fn same_name_branch_and_tag_keep_overview_switch_merge_and_delete_working() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("同名分支标签仓库");
    sandbox.init_repo(&repo);
    let base = sandbox.commit_file(&repo, "base.txt", "base\n", "初始提交");
    sandbox.git_ok(&repo, &["switch", "-c", "release"]);
    let branch_commit = sandbox.commit_file(&repo, "release.txt", "from branch\n", "分支提交");
    sandbox.git_ok(&repo, &["switch", "main"]);
    sandbox.git_ok(&repo, &["tag", "release", &base]);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let overview = service.overview(&wt).unwrap();
    let overview_names: Vec<&str> = overview
        .branches
        .iter()
        .map(|branch| branch.name.as_str())
        .collect();
    assert!(overview_names.contains(&"main"));
    assert!(overview_names.contains(&"release"));
    assert!(overview_names
        .iter()
        .all(|name| !name.starts_with("heads/")));
    assert_eq!(overview.current_branch(), Some("main"));

    let switched = service.switch_branch(&wt, "release").unwrap();
    assert_eq!(switched.branch, "release");
    let BranchOpRefresh::Refreshed(ov_after_switch) = switched.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov_after_switch.current_branch(), Some("release"));
    assert_eq!(
        ov_after_switch
            .branches
            .iter()
            .find(|branch| branch.name == "release")
            .map(|branch| branch.commit.as_str()),
        Some(branch_commit.as_str())
    );

    service.switch_branch(&wt, "main").unwrap();

    let merged = service.merge_branch(&wt, "release").unwrap();
    assert!(!merged.conflicted);
    assert!(merged.fast_forward);
    assert!(!merged.already_up_to_date);
    assert_eq!(
        fs::read_to_string(repo.join("release.txt")).unwrap(),
        "from branch\n"
    );
    let BranchOpRefresh::Refreshed(ov_after_merge) = merged.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov_after_merge.current_branch(), Some("main"));
    assert_eq!(
        ov_after_merge
            .branches
            .iter()
            .find(|branch| branch.name == "release")
            .unwrap()
            .commit,
        branch_commit
    );

    let deleted = service.delete_branch(&wt, "release", false).unwrap();
    assert_eq!(deleted.branch, "release");
    let BranchOpRefresh::Refreshed(ov_after_delete) = deleted.refresh else {
        panic!("expected refreshed overview");
    };
    assert!(!ov_after_delete
        .branches
        .iter()
        .any(|branch| { branch.name == "release" || branch.name == "heads/release" }));
    assert_eq!(
        sandbox
            .git_ok(&repo, &["rev-parse", "refs/tags/release"])
            .trim(),
        base
    );
}

#[test]
fn switch_branch_blocked_by_local_changes_reports_affected_paths() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "shared.txt", "base\n", "基础提交");
    sandbox.git_ok(&repo, &["switch", "-c", "feature"]);
    sandbox.commit_file(&repo, "shared.txt", "feature version\n", "分支修改");
    sandbox.git_ok(&repo, &["switch", "main"]);

    // 制造本地未提交修改，切到 feature 时会被覆盖
    fs::write(repo.join("shared.txt"), "dirty local edit\n").unwrap();

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let err = service.switch_branch(&wt, "feature").unwrap_err();
    assert_eq!(err.kind(), ErrorKind::LocalChangesBlocked);
    assert!(
        err.affected_paths().iter().any(|p| p == "shared.txt"),
        "expected shared.txt in affected_paths, got {:?}",
        err.affected_paths()
    );
    assert!(err.diagnostics().is_some());
    // 原分支与本地改动保持不变
    let ov = service.overview(&wt).unwrap();
    assert_eq!(ov.current_branch(), Some("main"));
    assert_eq!(
        fs::read_to_string(repo.join("shared.txt")).unwrap(),
        "dirty local edit\n"
    );
}

#[test]
fn create_branch_validates_name_duplicates_and_unborn() {
    let sandbox = TestSandbox::new();
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();

    // unborn 仓库禁止分叉新建分支
    let unborn = sandbox.path("unborn");
    sandbox.init_repo(&unborn);
    let unborn_wt = service.open_folder(&unborn).unwrap();
    let unborn_err = service.create_branch(&unborn_wt, "feat/init").unwrap_err();
    assert_eq!(unborn_err.kind(), ErrorKind::InvalidRequest);
    assert!(unborn_err.reason().contains("尚无提交"));

    // 首次提交后可正常创建并切换
    sandbox.commit_file(&unborn, "a.txt", "v1\n", "首次提交");
    let created = service.create_branch(&unborn_wt, "feat/login").unwrap();
    assert_eq!(created.branch, "feat/login");
    let BranchOpRefresh::Refreshed(ov) = created.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov.current_branch(), Some("feat/login"));
    assert!(ov
        .branches
        .iter()
        .any(|b| b.name == "feat/login" && b.is_current));

    // 空名、非法名与重名均被拒绝
    assert_eq!(
        service.create_branch(&unborn_wt, "   ").unwrap_err().kind(),
        ErrorKind::InvalidRequest
    );
    assert_eq!(
        service
            .create_branch(&unborn_wt, "bad name")
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidRequest
    );
    assert_eq!(
        service
            .create_branch(&unborn_wt, "bad..name")
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidRequest
    );
    assert_eq!(
        service
            .create_branch(&unborn_wt, "-leading-dash")
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidRequest
    );
    let dup_err = service.create_branch(&unborn_wt, "feat/login").unwrap_err();
    assert_eq!(dup_err.kind(), ErrorKind::InvalidRequest);
    assert!(dup_err.reason().contains("已存在"));
}

#[test]
fn merge_branch_handles_fast_forward_three_way_conflict_and_dirty_blocker() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "line1\n", "初始提交");
    sandbox.git_ok(&repo, &["switch", "-c", "ff-src"]);
    sandbox.commit_file(&repo, "ff.txt", "fast\n", "快进提交");
    sandbox.git_ok(&repo, &["switch", "main"]);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    // 1. 快进合并
    let ff = service.merge_branch(&wt, "ff-src").unwrap();
    assert!(!ff.conflicted);
    assert!(ff.fast_forward);
    assert!(!ff.already_up_to_date);
    assert!(repo.join("ff.txt").exists());

    // 2. 本地未提交修改会被合并覆盖 -> 前置受阻中止（非冲突）
    sandbox.git_ok(&repo, &["switch", "-c", "side-clean"]);
    sandbox.commit_file(&repo, "side.txt", "from side\n", "侧分支提交");
    sandbox.git_ok(&repo, &["switch", "main"]);
    sandbox.commit_file(&repo, "main-only.txt", "from main\n", "主分支提交");
    // 放一个会被 side-clean 覆盖的未跟踪文件
    fs::write(repo.join("side.txt"), "untracked local\n").unwrap();

    let blocked = service.merge_branch(&wt, "side-clean").unwrap_err();
    assert_eq!(blocked.kind(), ErrorKind::LocalChangesBlocked);
    assert!(
        blocked.affected_paths().iter().any(|p| p == "side.txt"),
        "expected side.txt in affected_paths, got {:?}",
        blocked.affected_paths()
    );
    assert!(blocked.diagnostics().is_some());
    assert_eq!(service.overview(&wt).unwrap().operation, None);

    // 清理未跟踪文件后执行三方合并成功
    fs::remove_file(repo.join("side.txt")).unwrap();
    let three_way = service.merge_branch(&wt, "side-clean").unwrap();
    assert!(!three_way.conflicted);
    assert!(!three_way.fast_forward);
    assert!(repo.join("side.txt").exists());

    // 3. 合并产生冲突 -> 返回结构化冲突结果与最新概览
    sandbox.git_ok(&repo, &["switch", "-c", "conflict-src"]);
    sandbox.commit_file(
        &repo,
        "base.txt",
        "conflict from branch\n",
        "分支改 base.txt",
    );
    sandbox.git_ok(&repo, &["switch", "main"]);
    sandbox.commit_file(&repo, "base.txt", "conflict from main\n", "主干改 base.txt");

    let conflicted = service.merge_branch(&wt, "conflict-src").unwrap();
    assert!(conflicted.conflicted);
    assert_eq!(conflicted.conflicted_paths, vec!["base.txt".to_owned()]);
    let BranchOpRefresh::Refreshed(ov) = conflicted.refresh else {
        panic!("expected refreshed overview on merge conflict");
    };
    assert_eq!(ov.operation, Some(OngoingOperation::Merge));
    assert!(ov
        .files
        .iter()
        .any(|f| f.path == "base.txt" && f.is_unmerged()));
}

#[test]
fn merge_branch_does_not_misread_file_paths_as_merge_status() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "line1\n", "初始提交");
    sandbox.git_ok(&repo, &["switch", "-c", "topic"]);
    sandbox.commit_file(&repo, "fast-forward.txt", "ff\n", "添加快进短语文件");
    sandbox.commit_file(&repo, "already up to date.txt", "utd\n", "添加最新短语文件");
    sandbox.git_ok(&repo, &["switch", "main"]);
    sandbox.commit_file(&repo, "main.txt", "main\n", "主分支提交");

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let merged = service.merge_branch(&wt, "topic").unwrap();
    assert!(!merged.conflicted);
    assert!(!merged.fast_forward);
    assert!(!merged.already_up_to_date);
    assert!(repo.join("fast-forward.txt").exists());
    assert!(repo.join("already up to date.txt").exists());
    let parents = sandbox.git_ok(&repo, &["rev-list", "--parents", "-n", "1", "HEAD"]);
    assert_eq!(
        parents.split_whitespace().count(),
        3,
        "应生成双父合并提交: {parents}"
    );
}

#[test]
fn update_and_merge_branch_updates_target_without_switching_and_handles_conflict_and_errors() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // 本地切到 feature 分支并提交自己的改动
    service.create_branch(&wt, "feature").unwrap();
    sandbox.commit_file(&local, "feature.txt", "feat\n", "功能开发");

    // peer 在远端 main 推送新提交
    let remote_main_head =
        sandbox.commit_file(&peer, "main-new.txt", "from remote main\n", "远端主干提交");
    sandbox.git_ok(&peer, &["push"]);

    // 在 feature 分支不切分支的情况下，更新 main 并合入 feature
    let merged = service.update_and_merge_branch(&wt, "main").unwrap();
    assert!(!merged.conflicted);
    assert!(merged.updated_target);
    assert_eq!(merged.current_branch, "feature");
    assert_eq!(merged.target_branch, "main");
    let BranchOpRefresh::Refreshed(ov) = merged.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov.current_branch(), Some("feature"));
    let local_main = ov.branches.iter().find(|b| b.name == "main").unwrap();
    assert_eq!(local_main.commit, remote_main_head);
    assert_eq!(
        fs::read_to_string(local.join("main-new.txt")).unwrap(),
        "from remote main\n"
    );

    // 无上游的本地分支应被拒绝
    sandbox.git_ok(&local, &["branch", "local-only"]);
    let no_upstream = service
        .update_and_merge_branch(&wt, "local-only")
        .unwrap_err();
    assert_eq!(no_upstream.kind(), ErrorKind::InvalidRequest);
    assert!(no_upstream.reason().contains("上游"));

    // 目标分支与远端分叉无法快进 -> 拒绝更新并保持当前分支不变
    sandbox.git_ok(&local, &["switch", "main"]);
    let diverged_main = sandbox.commit_file(&local, "local-main.txt", "diverged\n", "本地主干分叉");
    sandbox.git_ok(&local, &["switch", "feature"]);
    sandbox.commit_file(&peer, "peer-main.txt", "peer diverged\n", "远端主干分叉");
    sandbox.git_ok(&peer, &["push"]);

    let diverged_err = service.update_and_merge_branch(&wt, "main").unwrap_err();
    assert_eq!(diverged_err.kind(), ErrorKind::GitCommandFailed);
    assert!(diverged_err.reason().contains("分叉") || diverged_err.reason().contains("快进"));
    assert!(diverged_err.diagnostics().is_some());
    let ov_after_err = service.overview(&wt).unwrap();
    assert_eq!(ov_after_err.current_branch(), Some("feature"));
    assert_eq!(
        ov_after_err
            .branches
            .iter()
            .find(|b| b.name == "main")
            .unwrap()
            .commit,
        diverged_main
    );

    // 新建一个有上游的 release 分支，制造更新后合并冲突
    sandbox.git_ok(&peer, &["switch", "-c", "release"]);
    sandbox.commit_file(&peer, "a.txt", "release v1\n", "release 初始");
    sandbox.git_ok(&peer, &["push", "-u", "origin", "release"]);
    sandbox.git_ok(&local, &["fetch", "origin"]);
    sandbox.git_ok(&local, &["branch", "--track", "release", "origin/release"]);

    sandbox.commit_file(&local, "a.txt", "feature conflict\n", "feature 改 a.txt");
    sandbox.commit_file(&peer, "a.txt", "release conflict\n", "release 改 a.txt");
    sandbox.git_ok(&peer, &["push"]);

    let conflict_res = service.update_and_merge_branch(&wt, "release").unwrap();
    assert!(conflict_res.conflicted);
    assert!(conflict_res.updated_target);
    assert!(conflict_res.conflicted_paths.iter().any(|p| p == "a.txt"));
    let BranchOpRefresh::Refreshed(ov_conflict) = conflict_res.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov_conflict.operation, Some(OngoingOperation::Merge));
    assert!(ov_conflict
        .files
        .iter()
        .any(|f| f.path == "a.txt" && f.is_unmerged()));
}

#[test]
fn update_and_merge_resolves_local_branch_when_same_name_tag_exists() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    sandbox.git_ok(&peer, &["switch", "-c", "release"]);
    let release_v1 = sandbox.commit_file(&peer, "release.txt", "release v1\n", "发布 v1");
    sandbox.git_ok(&peer, &["push", "-u", "origin", "release"]);
    sandbox.git_ok(&local, &["fetch", "origin"]);
    sandbox.git_ok(&local, &["branch", "--track", "release", "origin/release"]);

    service.create_branch(&wt, "feature").unwrap();
    sandbox.commit_file(&local, "feature.txt", "feature\n", "功能提交");

    let base = sandbox
        .git_ok(&local, &["rev-parse", "main"])
        .trim()
        .to_owned();
    sandbox.git_ok(&local, &["tag", "release", &base]);
    let release_v2 = sandbox.commit_file(&peer, "release.txt", "release v2\n", "发布 v2");
    sandbox.git_ok(&peer, &["push"]);
    assert_ne!(release_v1, release_v2);

    let merged = service.update_and_merge_branch(&wt, "release").unwrap();
    assert!(!merged.conflicted);
    assert!(merged.updated_target);
    assert_eq!(merged.current_branch, "feature");
    assert_eq!(merged.target_branch, "release");
    assert_eq!(
        fs::read_to_string(local.join("release.txt")).unwrap(),
        "release v2\n"
    );
    let BranchOpRefresh::Refreshed(ov) = merged.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(ov.current_branch(), Some("feature"));
    assert_eq!(
        ov.branches
            .iter()
            .find(|branch| branch.name == "release")
            .unwrap()
            .commit,
        release_v2
    );
    assert_eq!(
        sandbox
            .git_ok(&local, &["rev-parse", "refs/tags/release"])
            .trim(),
        base
    );
}

#[test]
fn update_and_merge_accepts_target_branch_ahead_of_upstream() {
    let sandbox = TestSandbox::new();
    let (_bare, local, _peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // 在 main 上制造领先上游 1 个、落后 0 个的本地提交
    let ahead_main =
        sandbox.commit_file(&local, "local-ahead.txt", "ahead commit\n", "本地超前提交");

    // 切到 feature 分支并提交无关改动，再对 main 执行更新并合入
    service.create_branch(&wt, "feature").unwrap();
    sandbox.commit_file(&local, "feature.txt", "feat\n", "功能提交");

    let merged = service.update_and_merge_branch(&wt, "main").unwrap();
    assert!(!merged.conflicted);
    assert!(!merged.updated_target);
    assert_eq!(merged.current_branch, "feature");
    assert_eq!(merged.target_branch, "main");
    assert_eq!(
        fs::read_to_string(local.join("local-ahead.txt")).unwrap(),
        "ahead commit\n"
    );
    let BranchOpRefresh::Refreshed(ov) = merged.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(
        ov.branches
            .iter()
            .find(|branch| branch.name == "main")
            .unwrap()
            .commit,
        ahead_main
    );
}

#[test]
fn delete_branch_protects_current_and_unmerged_branches_and_allows_explicit_force() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "merged-branch"]);
    sandbox.git_ok(&repo, &["switch", "-c", "unmerged-branch"]);
    sandbox.commit_file(&repo, "u.txt", "only here\n", "未合并提交");
    sandbox.git_ok(&repo, &["switch", "main"]);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    // 禁止删除当前分支
    let cur_err = service.delete_branch(&wt, "main", false).unwrap_err();
    assert_eq!(cur_err.kind(), ErrorKind::InvalidRequest);

    // 正常删除已合并分支
    let deleted = service.delete_branch(&wt, "merged-branch", false).unwrap();
    assert_eq!(deleted.branch, "merged-branch");
    assert!(!deleted.forced);
    let BranchOpRefresh::Refreshed(ov) = deleted.refresh else {
        panic!("expected refreshed overview");
    };
    assert!(!ov.branches.iter().any(|b| b.name == "merged-branch"));

    // 普通删除未合并分支返回 BranchNotMerged，分支仍保留
    let unmerged_err = service
        .delete_branch(&wt, "unmerged-branch", false)
        .unwrap_err();
    assert_eq!(unmerged_err.kind(), ErrorKind::BranchNotMerged);
    assert!(unmerged_err.diagnostics().is_some());
    assert!(service
        .overview(&wt)
        .unwrap()
        .branches
        .iter()
        .any(|b| b.name == "unmerged-branch"));

    // 显式强制删除成功
    let forced = service.delete_branch(&wt, "unmerged-branch", true).unwrap();
    assert_eq!(forced.branch, "unmerged-branch");
    assert!(forced.forced);
    let BranchOpRefresh::Refreshed(ov_after) = forced.refresh else {
        panic!("expected refreshed overview");
    };
    assert!(!ov_after
        .branches
        .iter()
        .any(|b| b.name == "unmerged-branch"));
}

#[test]
fn concurrent_write_lock_rejects_branch_operation_during_commit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "other"]);
    fs::write(repo.join("a.txt"), "v2\n").unwrap();

    let started = sandbox.path("hook-started");
    let release = sandbox.path("hook-release");
    let hooks_dir = sandbox.path("blocking-hooks");
    sandbox.install_hook(
        &hooks_dir,
        "pre-commit",
        &format!(
            "#!/bin/sh\necho ok > \"{}\"\nn=0\nwhile [ ! -f \"{}\" ] && [ \"$n\" -lt 300 ]; do sleep 0.05; n=$((n+1)); done\n",
            started.to_string_lossy().replace('\\', "/"),
            release.to_string_lossy().replace('\\', "/"),
        ),
    );
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "--global",
            "core.hooksPath",
            &hooks_dir.to_string_lossy().replace('\\', "/"),
        ],
    );

    let settings = sandbox.path("settings.json");
    let mut service1 = WorkspaceService::with_git(&settings, sandbox.git_cli()).unwrap();
    let wt1 = service1.open_folder(&repo).unwrap();
    let preview = service1
        .preview_commit(
            &wt1,
            CommitSelection {
                message: "阻塞提交".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .unwrap();

    let (tx, rx) = mpsc::channel();
    let wt_bg = wt1.clone();
    let handle = thread::spawn(move || {
        let res = service1.commit(&wt_bg, CommitRequest::new(preview));
        let _ = tx.send(res);
    });

    for _ in 0..100 {
        if started.exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(started.exists(), "pre-commit hook did not start in time");

    let service2 = WorkspaceService::with_git(&settings, sandbox.git_cli()).unwrap();
    let err = service2.switch_branch(&wt1, "other").unwrap_err();
    assert_eq!(err.kind(), ErrorKind::CommitInProgress);

    fs::write(&release, b"go").unwrap();
    let commit_res = rx.recv().unwrap();
    assert!(commit_res.is_ok(), "commit failed: {commit_res:?}");
    handle.join().unwrap();
}

#[test]
fn linked_worktree_branch_ops_detect_shared_packed_refs_lock() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "merged-branch"]);

    let linked = sandbox.path("linked");
    sandbox.git_ok(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            linked.to_str().unwrap(),
            "main",
        ],
    );

    let shared_lock = repo.join(".git").join("packed-refs.lock");
    fs::write(&shared_lock, b"").expect("create shared packed-refs.lock");

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&linked).unwrap();

    let delete_err = service.delete_branch(&wt, "merged-branch", false).unwrap_err();
    assert_eq!(delete_err.kind(), ErrorKind::GitLocked);

    let merge_err = service.merge_branch(&wt, "merged-branch").unwrap_err();
    assert_eq!(merge_err.kind(), ErrorKind::GitLocked);

    let _ = fs::remove_file(&shared_lock);
}

#[test]
fn update_and_merge_branch_rejects_option_like_remote_name() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-fetch-inject");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "init");
    sandbox.git_ok(&repo, &["checkout", "-b", "feature"]);
    sandbox.commit_file(&repo, "f.txt", "feat\n", "feat commit");
    sandbox.git_ok(&repo, &["checkout", "main"]);

    let marker = sandbox.path("fetch-opt-pwned");
    let marker_str = marker.to_string_lossy().replace('\\', "/");
    let evil_remote = format!("--upload-pack=sh -c \"echo pwned > '{marker_str}'\"");
    sandbox.git_ok(&repo, &["config", "branch.feature.remote", &evil_remote]);
    sandbox.git_ok(
        &repo,
        &["config", "branch.feature.merge", "refs/heads/feature"],
    );

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let err = service
        .update_and_merge_branch(&wt, "feature")
        .expect_err("option-like branch.<name>.remote must be rejected");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(
        err.reason().contains("远端名称"),
        "unexpected reason: {}",
        err.reason()
    );
    assert!(
        !marker.exists(),
        "injected --upload-pack must never execute"
    );
}

#[test]
fn write_preflight_skips_untracked_scan_and_update_merge_avoids_serial_checks() {
    let sandbox = TestSandbox::new();
    let (bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    sandbox.git_ok(&local, &["branch", "merged", "HEAD"]);
    sandbox.git_ok(&local, &["checkout", "-b", "work"]);
    for index in 0..20 {
        fs::write(local.join(format!("untracked-{index}.txt")), b"untracked").unwrap();
    }

    let log_file = sandbox.path("branch-git-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("branch-git-wrapper.cmd");
        let lock_dir = sandbox.path("branch-git-log.lock");
        let script = format!(
            "@echo off\r\n:lock\r\nmkdir \"{}\" 2>nul\r\nif errorlevel 1 goto lock\r\necho %*>>\"{}\"\r\nrmdir \"{}\"\r\ngit %*\r\n",
            lock_dir.display(),
            log_file.display(),
            lock_dir.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("branch-git-wrapper.sh");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"{}\"\nexec git \"$@\"\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&path).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&path, perms).unwrap();
        }
        path
    };
    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .unwrap();
    let wt = service.open_folder(&local).unwrap();

    fs::write(&log_file, b"").unwrap();
    service.delete_branch(&wt, "merged", false).unwrap();
    let delete_log = fs::read_to_string(&log_file).unwrap();
    assert!(
        delete_log.lines().any(|line| line.contains("--untracked-files=no")),
        "写前预检应跳过未跟踪扫描: {delete_log}"
    );
    assert_eq!(
        delete_log
            .lines()
            .filter(|line| line.contains("--untracked-files=all"))
            .count(),
        1,
        "删除分支只应在写后概览刷新时全量扫描一次: {delete_log}"
    );

    let bare_url = bare.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&peer, &["remote", "set-url", "origin", &bare_url]);
    sandbox.commit_file(&peer, "remote.txt", "remote\n", "远端新提交");
    sandbox.git_ok(&peer, &["push", "origin", "main"]);
    fs::write(&log_file, b"").unwrap();
    service.update_and_merge_branch(&wt, "main").unwrap();
    let update_log = fs::read_to_string(&log_file).unwrap();
    let lines: Vec<&str> = update_log.lines().filter(|line| !line.trim().is_empty()).collect();
    assert!(
        lines.len() <= 12,
        "update_and_merge 不应继续使用 14 个串行子进程: {}\n{}",
        lines.len(),
        update_log
    );
    assert!(
        !update_log.contains("config --get"),
        "上游配置应一次读取: {update_log}"
    );
    assert_eq!(
        update_log
            .lines()
            .filter(|line| line.contains("merge-base --is-ancestor"))
            .count(),
        0,
        "祖先关系应通过单次合并基计算完成: {update_log}"
    );
}
