mod common;

use std::fs;
use std::path::Path;

use common::TestSandbox;
use yug_git_core::{CreateWorktreeRequest, ErrorKind, RemoveWorktreeRequest, WorkspaceService};

fn make_service(sandbox: &TestSandbox) -> WorkspaceService {
    WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).expect("service")
}

#[test]
fn worktree_lifecycle_merged_detection_and_safe_branch_cleanup() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    let base_commit = sandbox.commit_file(&repo, "README.md", "v1\n", "初始提交");

    let service = make_service(&sandbox);
    let main_wt = service.open_folder(&repo).expect("open main");

    let initial = service.list_worktrees(&main_wt).expect("list initial");
    assert_eq!(initial.len(), 1);
    assert!(initial[0].is_main);
    assert!(initial[0].is_current);
    assert_eq!(
        initial[0].head_commit.as_deref(),
        Some(base_commit.as_str())
    );
    assert_eq!(initial[0].branch.as_deref(), Some("main"));
    assert_eq!(initial[0].dirty, Some(false));

    // 新建关联工作树
    let feat_path = sandbox.path("repo-feat");
    let created = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/demo".to_owned(),
                base_ref: "main".to_owned(),
                target_path: feat_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create worktree");
    assert!(!created.is_main);
    assert!(!created.is_current);
    assert_eq!(created.branch.as_deref(), Some("feat/demo"));
    assert_eq!(created.dirty, Some(false));
    // 刚新建 0 提交（head_commit == base_commit）不得误标已合并
    assert_ne!(created.merged_into_base, Some(true));

    // 在关联工作树中提交一次，此时未合入 main
    sandbox.commit_file(&feat_path, "feat.txt", "hello\n", "功能提交");
    let after_commit = service.list_worktrees(&main_wt).expect("list after commit");
    let feat_entry = after_commit
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/demo"))
        .expect("feat entry");
    assert_eq!(feat_entry.merged_into_base, Some(false));

    // 将 feat/demo 合入 main（快进合并会让 base_commit == feat_commit，因此先在 main 做一个独立提交制造三方合并）
    sandbox.commit_file(&repo, "main.txt", "main\n", "主分支独立提交");
    sandbox.git_ok(&repo, &["merge", "--no-edit", "feat/demo"]);

    // 合入后工作树干净且 head_commit != base_commit -> merged_into_base == Some(true)
    let after_merge = service.list_worktrees(&main_wt).expect("list after merge");
    let merged_entry = after_merge
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/demo"))
        .expect("merged entry");
    assert_eq!(merged_entry.dirty, Some(false));
    assert_eq!(merged_entry.merged_into_base, Some(true));

    // 在关联工作树制造未提交改动 -> dirty == Some(true) 且不再标记可清理
    fs::write(feat_path.join("dirty.txt"), "uncommitted\n").unwrap();
    let dirty_list = service.list_worktrees(&main_wt).expect("list dirty");
    let dirty_entry = dirty_list
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/demo"))
        .expect("dirty entry");
    assert_eq!(dirty_entry.dirty, Some(true));
    assert_ne!(dirty_entry.merged_into_base, Some(true));

    // 打开关联工作树以便验证移除时同步清理 settings
    let linked_wt = service.open_folder(&feat_path).expect("register linked wt");
    let linked_id = linked_wt.id().clone();

    // 非强制移除脏工作树 -> WorktreeDirty
    let dirty_err = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: created.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .expect_err("dirty worktree must require force");
    assert_eq!(dirty_err.kind(), ErrorKind::WorktreeDirty);

    // 强制移除并安全删除已合并分支
    let removed = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: created.path.clone(),
                force: true,
                delete_branch: true,
            },
        )
        .expect("force remove worktree");
    assert!(!removed.pruned);
    assert_eq!(removed.removed_branch.as_deref(), Some("feat/demo"));
    assert_eq!(removed.branch_delete_skipped_reason, None);
    assert!(removed.removed_repository_ids.contains(&linked_id));
    assert!(!Path::new(&created.path).exists());
    assert!(
        !service.repositories().iter().any(|r| r.id == linked_id),
        "removed worktree must be cleaned from settings"
    );
}

#[test]
fn worktree_protects_main_current_locked_unmerged_branch_and_handles_prunable() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "base\n", "初始提交");

    let service = make_service(&sandbox);
    let main_wt = service.open_folder(&repo).expect("open main");

    // 禁止移除主工作树
    let main_err = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: main_wt.root().to_string_lossy().into_owned(),
                force: true,
                delete_branch: false,
            },
        )
        .expect_err("main worktree cannot be removed");
    assert_eq!(main_err.kind(), ErrorKind::InvalidRequest);

    // 创建关联工作树并锁定
    let locked_path = sandbox.path("wt-locked");
    let locked_wt_info = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/locked".to_owned(),
                base_ref: "main".to_owned(),
                target_path: locked_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create locked wt");
    sandbox.git_ok(
        &repo,
        &[
            "worktree",
            "lock",
            "--reason",
            "CI 正在占用",
            &locked_wt_info.path,
        ],
    );

    let list = service.list_worktrees(&main_wt).expect("list with locked");
    let locked_item = list
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/locked"))
        .expect("locked item");
    assert!(locked_item.locked);
    assert_eq!(locked_item.lock_reason.as_deref(), Some("CI 正在占用"));

    // 尝试移除已锁定工作树 -> WorktreeLocked（即使 force = true 也不双 -f 强删）
    let lock_err = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: locked_wt_info.path.clone(),
                force: true,
                delete_branch: false,
            },
        )
        .expect_err("locked worktree must be rejected");
    assert_eq!(lock_err.kind(), ErrorKind::WorktreeLocked);
    assert!(lock_err.reason().contains("CI 正在占用"));

    // 禁止移除当前正在使用的关联工作树
    let locked_open = service.open_folder(&locked_path).expect("open locked");
    let current_err = service
        .remove_worktree(
            &locked_open,
            RemoveWorktreeRequest {
                path: locked_wt_info.path.clone(),
                force: true,
                delete_branch: false,
            },
        )
        .expect_err("current worktree cannot be removed");
    assert_eq!(current_err.kind(), ErrorKind::InvalidRequest);

    // 未合并分支的关联工作树：目录移除成功，但分支安全删除被跳过且不自动 -D
    let unmerged_path = sandbox.path("wt-unmerged");
    let unmerged_info = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/unmerged".to_owned(),
                base_ref: "main".to_owned(),
                target_path: unmerged_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create unmerged wt");
    sandbox.commit_file(&unmerged_path, "u.txt", "only here\n", "未合并提交");

    let removed_unmerged = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: unmerged_info.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .expect("remove unmerged wt");
    assert_eq!(removed_unmerged.removed_branch, None);
    assert!(removed_unmerged
        .branch_delete_skipped_reason
        .as_deref()
        .is_some_and(|r| r.contains("尚未合并")));
    // 分支仍保留
    let branches = sandbox.git_ok(&repo, &["branch", "--list", "feat/unmerged"]);
    assert!(branches.contains("feat/unmerged"));

    // Prunable 工作树：删除目录后识别 prunable，清理时 prune 并清理 settings
    let gone_path = sandbox.path("wt-gone");
    let gone_info = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/gone".to_owned(),
                base_ref: "main".to_owned(),
                target_path: gone_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create gone wt");
    let gone_wt = service.open_folder(&gone_path).expect("register gone wt");
    let gone_id = gone_wt.id().clone();
    fs::remove_dir_all(&gone_path).expect("remove dir externally");

    let list_prunable = service.list_worktrees(&main_wt).expect("list prunable");
    let gone_item = list_prunable
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/gone"))
        .expect("gone item");
    assert!(gone_item.prunable);
    assert_eq!(gone_item.dirty, None);

    let pruned = service
        .remove_worktree(
            &main_wt,
            RemoveWorktreeRequest {
                path: gone_info.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .expect("prune gone wt");
    assert!(pruned.pruned);
    assert!(pruned.removed_repository_ids.contains(&gone_id));
    assert!(!service.repositories().iter().any(|r| r.id == gone_id));
}

#[test]
fn worktree_validation_rejects_unborn_nested_path_non_empty_dir_and_lock_files() {
    let sandbox = TestSandbox::new();
    let unborn_repo = sandbox.path("unborn");
    sandbox.init_repo(&unborn_repo);

    let service = make_service(&sandbox);
    let unborn_wt = service.open_folder(&unborn_repo).expect("open unborn");

    // unborn HEAD 列出时 head_commit 为 None
    let list = service.list_worktrees(&unborn_wt).expect("list unborn");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].head_commit, None);

    // unborn HEAD 禁止新建工作树
    let err = service
        .create_worktree(
            &unborn_wt,
            CreateWorktreeRequest {
                branch_name: "feat/a".to_owned(),
                base_ref: String::new(),
                target_path: sandbox.path("wt-unborn").to_string_lossy().into_owned(),
            },
        )
        .expect_err("unborn cannot create worktree");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);

    // 创建首次提交后测试路径边界校验
    sandbox.commit_file(&unborn_repo, "init.txt", "hi\n", "init");

    // 目标位于现有工作树内部 -> 拒绝
    let inside_err = service
        .create_worktree(
            &unborn_wt,
            CreateWorktreeRequest {
                branch_name: "feat/inside".to_owned(),
                base_ref: "main".to_owned(),
                target_path: unborn_repo.join("sub-wt").to_string_lossy().into_owned(),
            },
        )
        .expect_err("nested inside worktree rejected");
    assert_eq!(inside_err.kind(), ErrorKind::InvalidRequest);

    // 非空目录 -> 拒绝
    let non_empty = sandbox.path("non-empty");
    fs::create_dir_all(&non_empty).unwrap();
    fs::write(non_empty.join("x.txt"), "occupied").unwrap();
    let non_empty_err = service
        .create_worktree(
            &unborn_wt,
            CreateWorktreeRequest {
                branch_name: "feat/nonempty".to_owned(),
                base_ref: "main".to_owned(),
                target_path: non_empty.to_string_lossy().into_owned(),
            },
        )
        .expect_err("non-empty dir rejected");
    assert_eq!(non_empty_err.kind(), ErrorKind::InvalidRequest);

    // 公共元数据目录锁文件存在 -> GitLocked
    let lock_file = unborn_repo.join(".git").join("packed-refs.lock");
    fs::write(&lock_file, b"").unwrap();
    let locked_err = service
        .create_worktree(
            &unborn_wt,
            CreateWorktreeRequest {
                branch_name: "feat/locked".to_owned(),
                base_ref: "main".to_owned(),
                target_path: sandbox.path("wt-ok").to_string_lossy().into_owned(),
            },
        )
        .expect_err("packed-refs.lock blocks create_worktree");
    assert_eq!(locked_err.kind(), ErrorKind::GitLocked);
    fs::remove_file(&lock_file).unwrap();
}

fn create_dir_link(target: &Path, link: &Path) {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).expect("create unix directory symlink");
    }
    #[cfg(windows)]
    {
        // Windows 下优先使用无需管理员权限的目录联接（NTFS Junction），与符号链接同样由 canonicalize 解析。
        let output = std::process::Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                &link.to_string_lossy(),
                &target.to_string_lossy(),
            ])
            .output()
            .expect("spawn mklink /J");
        assert!(
            output.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn create_worktree_blocks_symlink_or_junction_parent_into_git_dir_and_existing_worktree() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "init.txt", "hi\n", "init");

    let service = make_service(&sandbox);
    let main_wt = service.open_folder(&repo).expect("open main");

    // 1. 父目录链接指向 .git，目标子目录尚不存在 -> 必须被拦截
    let link_to_git = sandbox.path("link-to-git");
    create_dir_link(&repo.join(".git"), &link_to_git);
    let git_target = link_to_git.join("nested").join("new-wt");
    let git_err = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/escape-git".to_owned(),
                base_ref: "main".to_owned(),
                target_path: git_target.to_string_lossy().into_owned(),
            },
        )
        .expect_err("symlinked parent pointing into .git must be rejected");
    assert_eq!(git_err.kind(), ErrorKind::InvalidRequest);
    assert!(
        git_err.reason().contains(".git"),
        "unexpected reason: {}",
        git_err.reason()
    );
    assert!(!repo.join(".git").join("nested").exists());

    // 2. 父目录链接指向主工作树，目标子目录尚不存在 -> 必须被拦截
    let link_to_wt = sandbox.path("link-to-wt");
    create_dir_link(&repo, &link_to_wt);
    let wt_target = link_to_wt.join("child-wt");
    let wt_err = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/escape-wt".to_owned(),
                base_ref: "main".to_owned(),
                target_path: wt_target.to_string_lossy().into_owned(),
            },
        )
        .expect_err("symlinked parent pointing into main worktree must be rejected");
    assert_eq!(wt_err.kind(), ErrorKind::InvalidRequest);
    assert!(
        wt_err.reason().contains("现有工作树"),
        "unexpected reason: {}",
        wt_err.reason()
    );
    assert!(!repo.join("child-wt").exists());

    // 3. 链接指向主工作树子目录后再通过 `..` 回到主工作树根目录 -> 必须被拦截
    let sub_dir = repo.join("sub");
    fs::create_dir_all(&sub_dir).expect("create sub dir");
    let link_to_sub = sandbox.path("link-to-sub");
    create_dir_link(&sub_dir, &link_to_sub);
    let dotdot_target = link_to_sub.join("..").join("sibling-inside-repo");
    let dotdot_err = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/escape-dotdot".to_owned(),
                base_ref: "main".to_owned(),
                target_path: dotdot_target.to_string_lossy().into_owned(),
            },
        )
        .expect_err("parent traversal after symlink into worktree must be rejected");
    assert_eq!(dotdot_err.kind(), ErrorKind::InvalidRequest);
    assert!(!repo.join("sibling-inside-repo").exists());
}

#[test]
fn remove_worktree_checks_branch_merge_against_main_branch_from_linked_worktree() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "初始提交");

    let service = make_service(&sandbox);
    let main_wt = service.open_folder(&repo).expect("open main");

    // 创建当前查看的关联工作树（位于独立分支 wt-active）
    let active_path = sandbox.path("wt-active");
    service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "wt-active".to_owned(),
                base_ref: "main".to_owned(),
                target_path: active_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create active linked worktree");
    let active_wt = service.open_folder(&active_path).expect("open active wt");

    // 创建已合入 main 但未合入 wt-active 的关联工作树
    let merged_path = sandbox.path("wt-merged");
    let merged_info = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/merged-to-main".to_owned(),
                base_ref: "main".to_owned(),
                target_path: merged_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create merged wt");
    sandbox.commit_file(&merged_path, "merged.txt", "done\n", "已完成功能");
    sandbox.commit_file(&repo, "main-only.txt", "main\n", "主分支进展");
    sandbox.git_ok(&repo, &["merge", "--no-edit", "feat/merged-to-main"]);

    // 创建已合入 wt-active 但未合入 main 的关联工作树
    let unmerged_path = sandbox.path("wt-unmerged");
    let unmerged_info = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/only-in-active".to_owned(),
                base_ref: "main".to_owned(),
                target_path: unmerged_path.to_string_lossy().into_owned(),
            },
        )
        .expect("create unmerged wt");
    sandbox.commit_file(
        &unmerged_path,
        "only-active.txt",
        "wip\n",
        "仅合入当前关联工作树",
    );
    sandbox.git_ok(&active_path, &["merge", "--no-edit", "feat/only-in-active"]);

    // 从关联工作树 active_wt 清理：已合入 main 的分支应安全删除（尽管未合入 wt-active）
    let removed_merged = service
        .remove_worktree(
            &active_wt,
            RemoveWorktreeRequest {
                path: merged_info.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .expect("remove main-merged worktree from linked worktree");
    assert_eq!(
        removed_merged.removed_branch.as_deref(),
        Some("feat/merged-to-main")
    );
    assert_eq!(removed_merged.branch_delete_skipped_reason, None);
    let merged_branch_list = sandbox.git_ok(&repo, &["branch", "--list", "feat/merged-to-main"]);
    assert!(merged_branch_list.trim().is_empty());

    // 从关联工作树 active_wt 清理：未合入 main 的分支必须跳过删除（尽管已合入 wt-active）
    let removed_unmerged = service
        .remove_worktree(
            &active_wt,
            RemoveWorktreeRequest {
                path: unmerged_info.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .expect("remove unmerged worktree from linked worktree");
    assert_eq!(removed_unmerged.removed_branch, None);
    assert!(removed_unmerged
        .branch_delete_skipped_reason
        .as_deref()
        .is_some_and(|r| r.contains("尚未合并")));
    let unmerged_branch_list = sandbox.git_ok(&repo, &["branch", "--list", "feat/only-in-active"]);
    assert!(unmerged_branch_list.contains("feat/only-in-active"));
}

#[test]
fn worktree_create_scans_only_new_entry_and_dirty_probe_short_circuits() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "README.md", "base\n", "初始提交");

    for index in 0..10 {
        let branch = format!("feat/wt-{index}");
        let path = sandbox.path(&format!("wt-{index}"));
        sandbox.git_ok(
            &repo,
            &["worktree", "add", "-b", &branch, &path.to_string_lossy()],
        );
    }

    let dirty_dir = sandbox.path("wt-9");
    for index in 0..200 {
        fs::write(
            dirty_dir.join(format!("untracked_{index:03}.txt")),
            format!("dirty {index}\n"),
        )
        .unwrap();
    }

    let log_file = sandbox.path("worktree-git-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("worktree-git-wrapper.cmd");
        let lock_dir = sandbox.path("worktree-git-log.lock");
        let script = format!(
            "@echo off\r\n:lock\r\nmkdir \"{}\" 2>nul\r\nif errorlevel 1 goto lock\r\necho %*>>\"{}\"\r\nrmdir \"{}\"\r\ngit %*\r\n",
            lock_dir.display(),
            log_file.display()
            , lock_dir.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("worktree-git-wrapper.sh");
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
    .expect("service");
    let main_wt = service.open_folder(&repo).expect("open main");

    let list = service
        .list_worktrees(&main_wt)
        .expect("list mixed worktrees");
    assert_eq!(list.len(), 11);
    let dirty = list
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/wt-9"))
        .expect("dirty worktree");
    assert_eq!(dirty.dirty, Some(true));
    let clean = list
        .iter()
        .find(|item| item.branch.as_deref() == Some("feat/wt-8"))
        .expect("clean worktree");
    assert_eq!(clean.dirty, Some(false));

    fs::write(&log_file, b"").unwrap();
    let target = sandbox.path("wt-new");
    let created = service
        .create_worktree(
            &main_wt,
            CreateWorktreeRequest {
                branch_name: "feat/new".to_owned(),
                base_ref: "main".to_owned(),
                target_path: target.to_string_lossy().into_owned(),
            },
        )
        .expect("create worktree");
    assert_eq!(created.branch.as_deref(), Some("feat/new"));
    assert_eq!(created.dirty, Some(false));

    let log = fs::read_to_string(&log_file).expect("read spawn log");
    let status_count = log
        .lines()
        .filter(|line| git_subcommand(line) == "status")
        .count();
    assert_eq!(
        status_count, 1,
        "create_worktree must only probe the new worktree, spawn log:\n{log}"
    );
}

#[test]
fn create_worktree_from_remote_ref_does_not_track_remote_base_branch() {
    let sandbox = TestSandbox::new();
    let remote = sandbox.path("remote.git");
    fs::create_dir_all(&remote).unwrap();
    sandbox.git_ok(&remote, &["init", "--bare", "-b", "main"]);

    let repo = sandbox.path("repo-remote-wt");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "README.md", "base\n", "init");
    sandbox.git_ok(
        &repo,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    sandbox.git_ok(&repo, &["push", "-u", "origin", "main"]);

    let service = make_service(&sandbox);
    let wt = service.open_folder(&repo).expect("open repo");
    let target = sandbox.path("wt-from-origin-main");
    let created = service
        .create_worktree(
            &wt,
            CreateWorktreeRequest {
                branch_name: "feat/from-remote".to_owned(),
                base_ref: "origin/main".to_owned(),
                target_path: target.to_string_lossy().into_owned(),
            },
        )
        .expect("create worktree from origin/main");
    assert_eq!(created.branch.as_deref(), Some("feat/from-remote"));

    let tracked_remote = sandbox.git(&target, &["config", "--get", "branch.feat/from-remote.remote"]);
    assert!(
        !tracked_remote.status.success(),
        "new branch from origin/main must not track origin/main as upstream"
    );
    let tracked_merge = sandbox.git(&target, &["config", "--get", "branch.feat/from-remote.merge"]);
    assert!(
        !tracked_merge.status.success(),
        "new branch from origin/main must not set branch.*.merge"
    );

    // 在新工作树提交并推送，应发布到 origin/feat/from-remote 而不是推送到 origin/main。
    let main_before = sandbox.git_ok(&remote, &["rev-parse", "refs/heads/main"]);
    sandbox.commit_file(&target, "feature.txt", "feature\n", "feat commit");
    let linked_wt = service.open_folder(&target).expect("open linked worktree");
    let pushed = service
        .push(&linked_wt)
        .expect("push should publish new branch");
    assert_eq!(pushed.remote, "origin");
    assert_eq!(pushed.branch, "feat/from-remote");
    assert!(pushed.published);

    let main_after = sandbox.git_ok(&remote, &["rev-parse", "refs/heads/main"]);
    assert_eq!(main_before, main_after, "origin/main must not be modified");
    let feat_ref = sandbox.git(&remote, &["rev-parse", "--verify", "refs/heads/feat/from-remote"]);
    assert!(feat_ref.status.success(), "origin/feat/from-remote must exist");
}

fn git_subcommand(line: &str) -> &str {
    let mut tokens = line.split_whitespace();
    while let Some(token) = tokens.next() {
        if token == "-c" || token == "-C" {
            let _ = tokens.next();
            continue;
        }
        if !token.starts_with('-') {
            return token;
        }
    }
    ""
}
