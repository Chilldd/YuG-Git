mod common;

use std::fs;
use std::path::PathBuf;

use common::TestSandbox;
use yug_git_core::{BranchOpRefresh, ErrorKind, FileState, GitCli, StatusCode, WorkspaceService};

fn simplified_chinese_git_cli(sandbox: &TestSandbox) -> GitCli {
    sandbox
        .git_cli()
        .with_env("LC_ALL", "zh_CN.UTF-8")
        .with_env("LC_CTYPE", "zh_CN.UTF-8")
        .with_env("LANG", "zh_CN.UTF-8")
        .with_env("LANGUAGE", "zh_CN")
}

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
fn branch_errors_and_merge_flags_parse_under_simplified_chinese_locale() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "shared.txt", "base\n", "基础提交");
    sandbox.git_ok(&repo, &["switch", "-c", "feature"]);
    sandbox.commit_file(&repo, "shared.txt", "feature\n", "分支修改");
    sandbox.git_ok(&repo, &["switch", "-c", "unmerged-branch"]);
    sandbox.commit_file(&repo, "unmerged.txt", "only here\n", "未合并提交");
    sandbox.git_ok(&repo, &["switch", "main"]);
    fs::write(repo.join("shared.txt"), "dirty local edit\n").expect("write dirty file");

    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        simplified_chinese_git_cli(&sandbox),
    )
    .expect("load service");
    let wt = service.open_folder(&repo).expect("open repo");

    let switch_err = service.switch_branch(&wt, "feature").unwrap_err();
    assert_eq!(switch_err.kind(), ErrorKind::LocalChangesBlocked);
    assert!(
        switch_err
            .affected_paths()
            .iter()
            .any(|path| path == "shared.txt"),
        "expected shared.txt in affected_paths, got {:?}",
        switch_err.affected_paths()
    );
    assert!(switch_err.diagnostics().is_some());
    assert_eq!(
        service.overview(&wt).unwrap().current_branch(),
        Some("main")
    );

    let delete_err = service
        .delete_branch(&wt, "unmerged-branch", false)
        .unwrap_err();
    assert_eq!(delete_err.kind(), ErrorKind::BranchNotMerged);
    assert!(delete_err.diagnostics().is_some());

    fs::write(repo.join("shared.txt"), "base\n").expect("restore file");
    let merged = service
        .merge_branch(&wt, "feature")
        .expect("fast-forward merge");
    assert!(merged.fast_forward);
    assert!(!merged.already_up_to_date);
    assert!(!merged.conflicted);
    let BranchOpRefresh::Refreshed(overview) = merged.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(overview.current_branch(), Some("main"));

    let repeated = service
        .merge_branch(&wt, "feature")
        .expect("already up to date");
    assert!(repeated.already_up_to_date);
    assert!(!repeated.fast_forward);
}

#[test]
fn remote_errors_parse_under_simplified_chinese_locale() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        simplified_chinese_git_cli(&sandbox),
    )
    .expect("load service");
    let wt = service.open_folder(&local).expect("open repo");

    sandbox.commit_file(&peer, "peer.txt", "peer\n", "远端提交");
    sandbox.git_ok(&peer, &["push"]);
    sandbox.commit_file(&local, "local.txt", "local\n", "本地提交");

    let pull_err = service.pull(&wt).unwrap_err();
    assert_eq!(pull_err.kind(), ErrorKind::GitCommandFailed);
    assert!(
        pull_err.reason().contains("分叉") || pull_err.reason().contains("快进"),
        "unexpected pull reason: {}",
        pull_err.reason()
    );
    assert!(pull_err.diagnostics().is_some());

    let push_err = service.push(&wt).unwrap_err();
    assert_eq!(push_err.kind(), ErrorKind::GitCommandFailed);
    assert!(
        push_err.reason().contains("远端已有新提交"),
        "unexpected push reason: {}",
        push_err.reason()
    );
    assert!(push_err.diagnostics().is_some());
}

#[test]
fn utf8_chinese_paths_remain_intact_under_simplified_chinese_locale() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("中文仓库");
    let path = "资料/说明 文档.txt";
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, path, "第一版\n", "初始提交");
    sandbox.git_ok(&repo, &["switch", "-c", "feature"]);
    sandbox.commit_file(&repo, path, "分支版本\n", "分支修改");
    sandbox.git_ok(&repo, &["switch", "main"]);
    fs::write(repo.join(path), "本地修改\n").expect("write dirty chinese path");

    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        simplified_chinese_git_cli(&sandbox),
    )
    .expect("load service");
    let wt = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&wt).expect("read overview");
    let file = overview
        .files
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("missing chinese path {path}"));
    assert_eq!(
        file.state,
        FileState::Changed {
            index: StatusCode::Unchanged,
            worktree: StatusCode::Modified,
        }
    );

    let switch_err = service.switch_branch(&wt, "feature").unwrap_err();
    assert_eq!(switch_err.kind(), ErrorKind::LocalChangesBlocked);
    assert!(
        switch_err.affected_paths().iter().any(|item| item == path),
        "expected {path} in affected_paths, got {:?}",
        switch_err.affected_paths()
    );

    let discarded = service
        .discard_file(&wt, path)
        .expect("discard chinese path");
    assert_eq!(discarded.path, path);
    assert_eq!(fs::read_to_string(repo.join(path)).unwrap(), "第一版\n");
    assert!(service.overview(&wt).unwrap().files.is_empty());
}
