mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitRefresh, CommitRequest, CommitSelection, CommitVerification, ErrorKind, WorkspaceService,
};

#[test]
fn amend_message_only_preserves_tree_and_unrelated_staged_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("amend-msg-only");
    sandbox.init_repo(&repo);
    let first = sandbox.commit_file(&repo, "base.txt", "base\n", "首次提交");
    let second = sandbox.commit_file(&repo, "target.txt", "v1\n", "旧提交说明");

    // 暂存一个无关文件，且工作区还有一个未跟踪文件
    fs::write(repo.join("staged-unrelated.txt"), "keep staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "staged-unrelated.txt"]);
    fs::write(repo.join("untracked.txt"), "keep untracked\n").unwrap();

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let preview = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "更新后的提交说明".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap();
    assert!(preview.amend);
    assert_eq!(preview.head.as_deref(), Some(second.as_str()));
    assert_eq!(preview.expected_parents, vec![first.clone()]);
    assert!(preview.files.is_empty());

    let result = service.commit(&wt, CommitRequest::new(preview)).unwrap();
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(result.committed.parent_ids, vec![first]);
    assert_ne!(result.committed.commit_id, second);

    // 新提交说明已更新，且不包含 staged-unrelated.txt
    assert_eq!(
        sandbox.git_ok(&repo, &["log", "-1", "--format=%s"]).trim(),
        "更新后的提交说明"
    );
    assert!(sandbox
        .ls_tree_line(&repo, "HEAD", "staged-unrelated.txt")
        .is_none());
    assert!(sandbox.ls_tree_line(&repo, "HEAD", "target.txt").is_some());
    // 无关暂存文件仍在索引中完好无损
    assert_eq!(
        sandbox.index_blob(&repo, "staged-unrelated.txt").as_deref(),
        Some(b"keep staged\n".as_slice())
    );
    assert!(matches!(result.refresh, CommitRefresh::Refreshed(_)));
}

#[test]
fn amend_with_selected_files_keeps_unrelated_staged_untouched() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("amend-files");
    sandbox.init_repo(&repo);
    let first = sandbox.commit_file(&repo, "base.txt", "base\n", "首次提交");
    let second = sandbox.commit_file(&repo, "target.txt", "v1\n", "第二次提交");

    // 修改 target.txt，新增 extra.txt（选中），同时暂存 unrelated.txt（不选中）
    fs::write(repo.join("target.txt"), "v2\n").unwrap();
    fs::write(repo.join("extra.txt"), "added in amend\n").unwrap();
    fs::write(repo.join("unrelated.txt"), "stay staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "unrelated.txt"]);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let preview = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "追加修改与新文件".to_owned(),
                paths: vec!["target.txt".to_owned(), "extra.txt".to_owned()],
                amend: true,
            },
        )
        .unwrap();
    assert!(preview.amend);
    assert_eq!(preview.expected_parents, vec![first.clone()]);

    let result = service.commit(&wt, CommitRequest::new(preview)).unwrap();
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(result.committed.parent_ids, vec![first]);
    assert_ne!(result.committed.commit_id, second);

    assert_eq!(sandbox.git_ok(&repo, &["show", "HEAD:target.txt"]), "v2\n");
    assert_eq!(
        sandbox.git_ok(&repo, &["show", "HEAD:extra.txt"]),
        "added in amend\n"
    );
    assert!(sandbox
        .ls_tree_line(&repo, "HEAD", "unrelated.txt")
        .is_none());
    assert_eq!(
        sandbox.index_blob(&repo, "unrelated.txt").as_deref(),
        Some(b"stay staged\n".as_slice())
    );
}

#[test]
fn amend_root_commit_without_parent() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("amend-root");
    sandbox.init_repo(&repo);
    let root_sha = sandbox.commit_file(&repo, "init.txt", "v1\n", "首次提交");
    fs::write(repo.join("init.txt"), "v2\n").unwrap();

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let preview = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "修正首次提交".to_owned(),
                paths: vec!["init.txt".to_owned()],
                amend: true,
            },
        )
        .unwrap();
    assert!(preview.amend);
    assert!(preview.expected_parents.is_empty());

    let result = service.commit(&wt, CommitRequest::new(preview)).unwrap();
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert!(result.committed.parent_ids.is_empty());
    assert_ne!(result.committed.commit_id, root_sha);
    assert_eq!(sandbox.git_ok(&repo, &["show", "HEAD:init.txt"]), "v2\n");
}

#[test]
fn amend_rejects_unborn_detached_and_merge_commit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("amend-guards");
    sandbox.init_repo(&repo);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    // unborn 拒绝 amend
    let err = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "amend unborn".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("尚无提交"));

    // 创建分叉并合并提交
    let base = sandbox.commit_file(&repo, "base.txt", "base\n", "base");
    sandbox.git_ok(&repo, &["checkout", "-b", "topic"]);
    sandbox.commit_file(&repo, "topic.txt", "topic\n", "topic");
    sandbox.git_ok(&repo, &["checkout", "main"]);
    sandbox.commit_file(&repo, "main.txt", "main\n", "main");
    sandbox.git_ok(&repo, &["merge", "--no-ff", "topic", "-m", "merge topic"]);

    // 合并提交拒绝 amend
    let err = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "amend merge".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("合并提交"));

    // 分离 HEAD 拒绝 amend
    sandbox.git_ok(&repo, &["checkout", "--detach", &base]);
    let err = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "amend detached".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("HEAD"));
}

#[test]
fn amend_sets_rewrite_published_warning_based_on_ahead_count() {
    let sandbox = TestSandbox::new();
    let bare = sandbox.path("remote.git");
    fs::create_dir_all(&bare).unwrap();
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);

    let local = sandbox.path("local");
    sandbox.init_repo(&local);
    sandbox.commit_file(&local, "a.txt", "v1\n", "已推送提交");
    sandbox.git_ok(
        &local,
        &[
            "remote",
            "add",
            "origin",
            &bare.to_string_lossy().replace('\\', "/"),
        ],
    );
    sandbox.git_ok(&local, &["push", "-u", "origin", "main"]);

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // ahead == 0 时标记可能已推送警告
    let preview_published = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "修改已推送提交".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap();
    assert!(preview_published.rewrite_published_warning);

    // 再创建一个本地未推送提交后 ahead == 1，不再标记警告
    sandbox.commit_file(&local, "b.txt", "v2\n", "本地未推送提交");
    let preview_local = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "修改本地提交".to_owned(),
                paths: vec![],
                amend: true,
            },
        )
        .unwrap();
    assert!(!preview_local.rewrite_published_warning);
}
