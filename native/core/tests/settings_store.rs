mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{CommitDraft, ErrorKind, WorkspaceService};

fn service_and_settings(sandbox: &TestSandbox) -> (WorkspaceService, std::path::PathBuf) {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    let settings = dir.join("settings.json");
    (
        WorkspaceService::with_git(settings.clone(), sandbox.git_cli()).expect("load service"),
        settings,
    )
}

#[test]
fn persists_recent_order_pin_switch_and_remove_without_touching_disk() {
    let sandbox = TestSandbox::new();
    let repo1 = sandbox.path("仓库一");
    let repo2 = sandbox.path("仓库二");
    let repo3 = sandbox.path("仓库三");
    for repo in [&repo1, &repo2, &repo3] {
        sandbox.init_repo(repo);
        sandbox.commit_file(repo, "文件.txt", "内容\n", "初始提交");
    }
    let (mut service, settings) = service_and_settings(&sandbox);

    let tree1 = service.open_folder(&repo1).expect("open repo1");
    let tree2 = service.open_folder(&repo2).expect("open repo2");
    let tree3 = service.open_folder(&repo3).expect("open repo3");
    let ids = [tree1.id(), tree2.id(), tree3.id()];
    let recent = |service: &WorkspaceService| -> Vec<String> {
        service
            .repositories()
            .into_iter()
            .map(|entry| entry.id.as_str().to_owned())
            .collect()
    };
    assert_eq!(
        recent(&service),
        vec![
            tree3.id().as_str().to_owned(),
            tree2.id().as_str().to_owned(),
            tree1.id().as_str().to_owned()
        ]
    );

    let nested = repo1.join("子目录");
    fs::create_dir_all(&nested).expect("create nested dir");
    let reopened = service.open_folder(&nested).expect("reopen from subdir");
    assert_eq!(reopened.id(), tree1.id());
    assert_eq!(
        recent(&service),
        vec![
            tree1.id().as_str().to_owned(),
            tree3.id().as_str().to_owned(),
            tree2.id().as_str().to_owned()
        ]
    );

    service.set_pinned(ids[0], true).expect("pin repo1");
    assert_eq!(
        recent(&service),
        vec![
            tree1.id().as_str().to_owned(),
            tree3.id().as_str().to_owned(),
            tree2.id().as_str().to_owned()
        ]
    );
    let active = service
        .activate_repository(ids[1])
        .expect("switch to repo2");
    assert_eq!(active.id(), tree2.id());
    assert_eq!(
        recent(&service),
        vec![
            tree1.id().as_str().to_owned(),
            tree2.id().as_str().to_owned(),
            tree3.id().as_str().to_owned()
        ]
    );

    drop(service);
    let mut reloaded =
        WorkspaceService::with_git(settings.clone(), sandbox.git_cli()).expect("reload service");
    assert_eq!(
        recent(&reloaded),
        vec![
            tree1.id().as_str().to_owned(),
            tree2.id().as_str().to_owned(),
            tree3.id().as_str().to_owned()
        ]
    );
    let entries = reloaded.repositories();
    assert!(entries[0].pinned);
    assert!(!entries[1].pinned);
    assert_eq!(entries[0].path, tree1.root());

    reloaded.remove_repository(ids[1]).expect("remove repo2");
    assert_eq!(
        recent(&reloaded),
        vec![
            tree1.id().as_str().to_owned(),
            tree3.id().as_str().to_owned()
        ]
    );
    assert!(repo2.join("文件.txt").is_file());
    assert!(repo2.join(".git").is_dir());
    drop(reloaded);
    let reloaded_again = WorkspaceService::with_git(settings.clone(), sandbox.git_cli())
        .expect("reload after removal");
    assert_eq!(reloaded_again.repositories().len(), 2);
    let settings_entries: Vec<_> = fs::read_dir(settings.parent().expect("settings parent"))
        .expect("read settings dir")
        .map(|entry| {
            entry
                .expect("dir entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(settings_entries, vec!["settings.json".to_owned()]);
}

#[test]
fn preserves_identity_pin_and_draft_when_relocated() {
    let sandbox = TestSandbox::new();
    let old_repo = sandbox.path("原位置");
    sandbox.init_repo(&old_repo);
    sandbox.commit_file(&old_repo, "中文 文件.txt", "内容\n", "初始提交");
    let other_repo = sandbox.path("另一个仓库");
    sandbox.init_repo(&other_repo);
    sandbox.commit_file(&other_repo, "其他.txt", "其他\n", "初始提交");
    let (mut service, settings) = service_and_settings(&sandbox);
    let tree = service.open_folder(&old_repo).expect("open old repo");
    let id = tree.id().clone();
    service.set_pinned(&id, true).expect("pin repo");
    let draft = CommitDraft {
        message: "草稿第一行\n草稿第二行".to_owned(),
        selected_paths: vec!["中文 文件.txt".to_owned(), "a b.txt".to_owned()],
    };
    service
        .save_draft(&tree, draft.clone())
        .expect("save draft before move");
    let other_tree = service.open_folder(&other_repo).expect("open other repo");

    let new_repo = sandbox.path("新位置");
    fs::rename(&old_repo, &new_repo).expect("move repository directory");
    let error = service
        .activate_repository(&id)
        .expect_err("moved directory is invalid");
    assert_eq!(error.kind(), ErrorKind::RepositoryUnavailable);

    let moved_child = new_repo.join("子目录");
    fs::create_dir_all(&moved_child).expect("create child dir");
    let relocated = service
        .relocate_repository(&id, &moved_child)
        .expect("relocate repository");
    assert_eq!(relocated.id(), &id);
    assert_eq!(
        relocated.root().file_name().and_then(|name| name.to_str()),
        Some("新位置")
    );
    assert_eq!(service.load_draft(&relocated), Some(draft.clone()));
    let entries = service.repositories();
    let entry = entries
        .iter()
        .find(|entry| entry.id == id)
        .expect("relocated entry");
    assert!(entry.pinned);
    assert_eq!(entry.path, relocated.root());
    let overview = service
        .overview(&relocated)
        .expect("read relocated overview");
    assert_eq!(overview.current_branch(), Some("main"));

    let conflict_error = service
        .relocate_repository(&id, other_tree.root())
        .expect_err("relocating onto another registered worktree conflicts");
    assert_eq!(conflict_error.kind(), ErrorKind::RepositoryPathConflict);
    assert_eq!(service.load_draft(&relocated), Some(draft.clone()));

    drop(service);
    let reloaded =
        WorkspaceService::with_git(settings, sandbox.git_cli()).expect("reload settings");
    let entry = reloaded
        .repositories()
        .into_iter()
        .find(|entry| entry.id == id)
        .expect("relocated entry after reload");
    assert!(entry.pinned);
    assert_eq!(entry.path, relocated.root());
    assert_eq!(reloaded.load_draft(&relocated), Some(draft));
    assert_eq!(
        reloaded
            .overview(&relocated)
            .expect("overview")
            .current_branch(),
        Some("main")
    );
}

#[test]
fn isolates_drafts_between_linked_worktrees_and_clears_them() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("主工作树");
    sandbox.init_repo(&main_repo);
    sandbox.commit_file(&main_repo, "共享.txt", "base\n", "初始提交");
    let linked_path = sandbox.path("关联工作树");
    sandbox.git_ok(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "linked",
            linked_path.to_str().expect("utf-8 temp path"),
        ],
    );
    let (mut service, settings) = service_and_settings(&sandbox);
    let main_tree = service.open_folder(&main_repo).expect("open main");
    let linked_tree = service.open_folder(&linked_path).expect("open linked");
    assert_ne!(main_tree.id(), linked_tree.id());

    let main_draft = CommitDraft {
        message: "主仓库草稿".to_owned(),
        selected_paths: vec!["共享.txt".to_owned()],
    };
    let linked_draft = CommitDraft {
        message: "关联工作树草稿".to_owned(),
        selected_paths: Vec::new(),
    };
    service
        .save_draft(&main_tree, main_draft.clone())
        .expect("save main draft");
    service
        .save_draft(&linked_tree, linked_draft.clone())
        .expect("save linked draft");
    assert_eq!(service.load_draft(&main_tree), Some(main_draft.clone()));
    assert_eq!(service.load_draft(&linked_tree), Some(linked_draft.clone()));

    drop(service);
    let mut reloaded =
        WorkspaceService::with_git(settings.clone(), sandbox.git_cli()).expect("reload service");
    assert_eq!(reloaded.load_draft(&main_tree), Some(main_draft.clone()));
    assert_eq!(
        reloaded.load_draft(&linked_tree),
        Some(linked_draft.clone())
    );

    reloaded.clear_draft(&main_tree).expect("clear main draft");
    assert_eq!(reloaded.load_draft(&main_tree), None);
    assert_eq!(reloaded.load_draft(&linked_tree), Some(linked_draft));

    reloaded
        .save_draft(&main_tree, main_draft)
        .expect("save main draft again");
    reloaded
        .remove_repository(main_tree.id())
        .expect("remove main repo");
    assert_eq!(reloaded.load_draft(&main_tree), None);
    assert!(main_repo.join("共享.txt").is_file());
    assert!(main_repo.join(".git").is_dir());
    let stale_error = reloaded
        .save_draft(
            &main_tree,
            CommitDraft {
                message: "移除后不能保存".to_owned(),
                selected_paths: Vec::new(),
            },
        )
        .expect_err("removed worktree is not registered");
    assert_eq!(stale_error.kind(), ErrorKind::RepositoryNotRegistered);
    assert_eq!(reloaded.repositories().len(), 1);
}

#[test]
fn keeps_corrupt_and_unsupported_settings_files_untouched() {
    let sandbox = TestSandbox::new();
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata");
    let settings = dir.join("settings.json");

    let corrupt = b"{\"version\":1,\"repositories\":[".to_vec();
    fs::write(&settings, &corrupt).expect("write corrupt settings");
    let error = WorkspaceService::with_git(settings.clone(), sandbox.git_cli())
        .expect_err("corrupt settings must fail");
    assert_eq!(error.kind(), ErrorKind::SettingsReadFailed);
    assert_eq!(fs::read(&settings).expect("read corrupt settings"), corrupt);

    let unsupported = b"{\"version\":99,\"repositories\":[]}".to_vec();
    fs::write(&settings, &unsupported).expect("write unsupported settings");
    let error = WorkspaceService::with_git(settings.clone(), sandbox.git_cli())
        .expect_err("unsupported version must fail");
    assert_eq!(error.kind(), ErrorKind::SettingsReadFailed);
    assert_eq!(
        fs::read(&settings).expect("read unsupported settings"),
        unsupported
    );
    let names: Vec<_> = fs::read_dir(&dir)
        .expect("read appdata")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(names, vec!["settings.json".to_owned()]);
}

#[test]
fn creates_missing_settings_parent_directory_on_save() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("仓库");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "文件.txt", "内容\n", "初始提交");
    let settings = sandbox.path("新目录").join("子目录").join("settings.json");
    let mut service =
        WorkspaceService::with_git(settings.clone(), sandbox.git_cli()).expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    assert!(settings.is_file());
    assert_eq!(
        service
            .overview(&worktree)
            .expect("overview")
            .current_branch(),
        Some("main")
    );
    let reloaded =
        WorkspaceService::with_git(settings, sandbox.git_cli()).expect("reload saved settings");
    assert_eq!(reloaded.repositories().len(), 1);
}
