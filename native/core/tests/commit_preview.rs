mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitBlockReason, CommitRequest, CommitSelection, ErrorKind, FileState, StatusCode,
    WorkspaceService,
};

fn service(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn selection(message: &str, paths: &[&str]) -> CommitSelection {
    CommitSelection {
        message: message.to_owned(),
        paths: paths.iter().map(|path| (*path).to_owned()).collect(),
        amend: false,
    }
}

#[test]
fn preview_rejects_invalid_and_blocked_selections_without_touching_repository() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "v1\n", "initial");
    sandbox.commit_file(&repo, "staged-delete.txt", "old content\n", "second");
    sandbox.commit_file(&repo, "normal.txt", "normal1\n", "third");

    fs::write(repo.join("tracked.txt"), "v2 staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "tracked.txt"]);
    fs::write(repo.join("tracked.txt"), "v3 unstaged\n").unwrap();
    sandbox.git_ok(&repo, &["rm", "--cached", "--", "staged-delete.txt"]);
    fs::write(repo.join("staged-delete.txt"), "recreated untracked\n").unwrap();
    fs::write(repo.join("normal.txt"), "normal2\n").unwrap();
    let nested = repo.join("nested");
    sandbox.init_repo(&nested);
    sandbox.commit_file(&nested, "inner.txt", "inner\n", "nested initial");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_path = repo.join(".git").join("index");
    let index_before = fs::read(&index_path).expect("read index bytes");

    let cases = [
        (selection("  \n", &["normal.txt"]), "提交说明不能为空"),
        (selection("说明", &[]), "未选择要提交的文件"),
        (selection("说明", &["normal.txt", "normal.txt"]), "重复路径"),
        (
            selection("说明", &["missing.txt"]),
            "当前工作树状态中没有该文件",
        ),
        (
            selection("说明", &["../outside.txt"]),
            "路径包含越界或非法的目录部分",
        ),
        (
            selection("说明", &["tracked.txt"]),
            "暂存区和工作区都有变化",
        ),
        (
            selection("说明", &["staged-delete.txt"]),
            "暂存区和工作区都有变化",
        ),
        (selection("说明", &["nested/"]), "未跟踪目录"),
    ];
    for (request, expected_reason) in cases {
        let error = service
            .preview_commit(&worktree, request)
            .expect_err("preview must reject invalid selection");
        assert_eq!(error.kind(), ErrorKind::InvalidRequest);
        assert!(
            error.reason().contains(expected_reason),
            "reason {:?} should contain {:?}",
            error.reason(),
            expected_reason
        );
    }

    let overview = service.overview(&worktree).expect("overview");
    let staged_delete = overview
        .files
        .iter()
        .find(|file| file.path == "staged-delete.txt")
        .expect("merged two-layer item");
    assert_eq!(
        staged_delete.state,
        FileState::Changed {
            index: StatusCode::Deleted,
            worktree: StatusCode::Untracked,
        }
    );
    assert_eq!(
        staged_delete.eligibility.block_reason(),
        Some(CommitBlockReason::TwoLayerChanges)
    );
    let nested_item = overview
        .files
        .iter()
        .find(|file| file.path == "nested/")
        .expect("untracked nested directory");
    assert_eq!(
        nested_item.eligibility.block_reason(),
        Some(CommitBlockReason::UntrackedDirectory)
    );

    let valid_preview = service
        .preview_commit(&worktree, selection("只提交普通修改", &["normal.txt"]))
        .expect("valid preview");
    assert_eq!(valid_preview.files.len(), 1);
    assert_eq!(fs::read(&index_path).unwrap(), index_before);

    let absolute = repo.join("normal.txt").to_string_lossy().into_owned();
    let absolute_error = service
        .preview_commit(&worktree, selection("绝对路径", &[absolute.as_str()]))
        .expect_err("absolute path must be rejected");
    assert_eq!(absolute_error.kind(), ErrorKind::InvalidRequest);
    assert!(absolute_error.reason().contains("路径不是工作树相对路径"));
}

#[test]
fn preview_rejects_detached_head_conflicts_and_ongoing_operations() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "conflict.txt", "base\n", "initial");
    sandbox.commit_file(&repo, "other.txt", "other1\n", "other");
    let base = sandbox.rev_parse_head(&repo).unwrap();

    sandbox.git_ok(&repo, &["checkout", "-b", "feature", &base]);
    fs::write(repo.join("conflict.txt"), "feature\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "conflict.txt"]);
    sandbox.git_ok(&repo, &["commit", "-m", "feature change"]);
    sandbox.git_ok(&repo, &["checkout", "main"]);
    fs::write(repo.join("conflict.txt"), "main\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "conflict.txt"]);
    sandbox.git_ok(&repo, &["commit", "-m", "main change"]);
    fs::write(repo.join("other.txt"), "other2\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let merge = sandbox.git(&repo, &["merge", "feature"]);
    assert!(!merge.status.success(), "merge should conflict");
    let conflict_error = service
        .preview_commit(&worktree, selection("冲突时提交", &["conflict.txt"]))
        .expect_err("conflict must block preview");
    assert_eq!(conflict_error.kind(), ErrorKind::InvalidRequest);
    assert!(conflict_error.reason().contains("冲突"));
    let other_error = service
        .preview_commit(&worktree, selection("冲突时提交其他文件", &["other.txt"]))
        .expect_err("whole worktree is read-only on conflict");
    assert_eq!(other_error.kind(), ErrorKind::InvalidRequest);
    assert!(other_error.reason().contains("冲突"));

    let repo_detached = sandbox.path("repo-detached");
    sandbox.init_repo(&repo_detached);
    sandbox.commit_file(&repo_detached, "file.txt", "v1\n", "initial");
    sandbox.git_ok(&repo_detached, &["checkout", "--detach", "HEAD"]);
    fs::write(repo_detached.join("file.txt"), "v2\n").unwrap();
    let detached_tree = service.open_folder(&repo_detached).expect("open detached");
    let detached_error = service
        .preview_commit(&detached_tree, selection("分离头提交", &["file.txt"]))
        .expect_err("detached head must block preview");
    assert_eq!(detached_error.kind(), ErrorKind::InvalidRequest);
    assert!(detached_error.reason().contains("HEAD 直接指向提交"));
}

#[test]
fn request_from_another_worktree_is_rejected() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("main");
    sandbox.init_repo(&main_repo);
    sandbox.commit_file(&main_repo, "file.txt", "v1\n", "initial");
    let linked_repo = sandbox.path("linked");
    let linked_arg = linked_repo.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(
        &main_repo,
        &["worktree", "add", "-b", "linked", &linked_arg],
    );
    sandbox.assert_git_root_in_sandbox(&linked_repo);

    fs::write(main_repo.join("file.txt"), "main v2\n").unwrap();
    fs::write(linked_repo.join("file.txt"), "linked v2\n").unwrap();
    let mut service = service(&sandbox);
    let main_tree = service.open_folder(&main_repo).expect("open main");
    let linked_tree = service.open_folder(&linked_repo).expect("open linked");
    let main_preview = service
        .preview_commit(&main_tree, selection("主工作树预览", &["file.txt"]))
        .expect("main preview");
    let linked_head = sandbox.rev_parse_head(&linked_repo).unwrap();
    let error = service
        .commit(&linked_tree, CommitRequest::new(main_preview))
        .expect_err("preview bound to another worktree must be rejected");
    assert_eq!(error.kind(), ErrorKind::InvalidRequest);
    assert!(error.reason().contains("不属于当前工作树"));
    assert_eq!(sandbox.rev_parse_head(&linked_repo), Some(linked_head));
    assert_eq!(
        fs::read(linked_repo.join("file.txt")).unwrap(),
        b"linked v2\n"
    );
    assert_eq!(fs::read(main_repo.join("file.txt")).unwrap(), b"main v2\n");
}

#[test]
fn preview_rejects_deleted_intent_to_add_path_without_head_entry() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "base\n", "initial");

    fs::write(repo.join("intent.txt"), "intent content\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--intent-to-add", "--", "intent.txt"]);
    fs::remove_file(repo.join("intent.txt")).unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_path = repo.join(".git").join("index");
    let index_before = fs::read(&index_path).expect("read index bytes");

    let error = service
        .preview_commit(&worktree, selection("提交删除", &["intent.txt"]))
        .expect_err("deleted intent-to-add path must not preview as a tracked deletion");
    assert_eq!(error.kind(), ErrorKind::InvalidRequest);
    assert!(
        error
            .reason()
            .contains("该状态项在 HEAD 与工作区中均不存在"),
        "unexpected reason: {:?}",
        error.reason()
    );
    assert_eq!(fs::read(&index_path).unwrap(), index_before);
}
