//! 工作树桥接隔离测试：覆盖概览、上游、分离 HEAD、失效目录、关联工作树、草稿清理与目录选择。

use std::fs;
use std::path::{Path, PathBuf};

use nsh_core::file_dialog::OpenDialogKind;
use yug_git_core::{CommitDraft, WorkspaceService};

use super::TempSandbox;
use crate::bridge::{BridgeState, SETTINGS_FILE_NAME};
use crate::model::{
    CommitBlockReasonDto, FileKindDto, FileStateKind, GitErrorKind, HeadKind, StatusCodeDto,
    folder_dialog, single_folder,
};

fn configure_repo(sandbox: &TempSandbox, repo: &Path) {
    sandbox.assert_git_root(repo);
    sandbox.git_ok(repo, &["config", "user.name", "测试用户"]);
    sandbox.git_ok(repo, &["config", "user.email", "test@example.com"]);
    sandbox.git_ok(repo, &["config", "commit.gpgsign", "false"]);
    sandbox.git_ok(repo, &["config", "core.autocrlf", "false"]);
    let hooks = sandbox.path("empty-hooks");
    let hooks_arg = hooks.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(repo, &["config", "core.hooksPath", &hooks_arg]);
}

fn commit_file(sandbox: &TempSandbox, repo: &Path, relative: &str, content: &str, message: &str) {
    sandbox.assert_git_root(repo);
    let target = repo.join(relative);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("创建文件父目录");
    }
    fs::write(&target, content).expect("写入临时仓库文件");
    sandbox.git_ok(repo, &["add", "--", relative]);
    sandbox.git_ok(repo, &["commit", "-m", message]);
}

fn rev_parse_head(sandbox: &TempSandbox, repo: &Path) -> String {
    sandbox.assert_git_root(repo);
    let output = sandbox
        .git_command()
        .current_dir(repo)
        .args(["rev-parse", "HEAD"])
        .output()
        .expect("读取 HEAD");
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .expect("HEAD UTF-8")
        .trim()
        .to_owned()
}

#[test]
fn folder_dialog_uses_single_folder_mode_and_converts_selection() {
    let dialog = folder_dialog();
    assert_eq!(dialog.kind, OpenDialogKind::Folders);
    assert!(!dialog.multiple);
    assert_eq!(single_folder(None).expect("取消选择"), None);
    assert_eq!(
        single_folder(Some(Vec::new())).expect("空列表视为取消"),
        None
    );
    assert_eq!(
        single_folder(Some(vec![
            PathBuf::from("C:/repos/first"),
            PathBuf::from("C:/repos/second"),
        ]))
        .expect("收敛为首个目录"),
        Some("C:/repos/first".to_owned())
    );
}

#[test]
fn overview_covers_unborn_uncommitted_upstream_and_detached_head() {
    let sandbox = TempSandbox::new();
    let appdata = sandbox.path("appdata");
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(appdata), sandbox.git_cli())
        .expect("初始化设置");

    let repo = sandbox.init_repo("overview-repo");
    configure_repo(&sandbox, &repo);
    let nested = repo.join("src/nested");
    fs::create_dir_all(&nested).expect("创建子目录");
    let opened = state
        .open_folder(nested.to_str().unwrap())
        .expect("从子目录打开仓库");
    assert_eq!(opened.root, sandbox.assert_inside(&repo).to_str().unwrap());

    // 1. 尚无提交的仓库
    let unborn = state.overview(&opened.id).expect("读取空仓库概览");
    assert_eq!(unborn.head.kind, HeadKind::Unborn);
    assert_eq!(unborn.head.branch.as_deref(), Some("main"));
    assert_eq!(unborn.head.commit, None);
    assert_eq!(unborn.head.upstream, None);
    assert!(unborn.is_clean);
    assert!(unborn.files.is_empty());

    // 2. 正常分支、无上游、多类未提交改动（保留原始路径、两列状态和资格）
    commit_file(&sandbox, &repo, "README.md", "init\n", "首次提交");
    commit_file(
        &sandbox,
        &repo,
        "src/two_layer.txt",
        "v1\n",
        "添加两层测试文件",
    );
    commit_file(
        &sandbox,
        &repo,
        "src/old_name.txt",
        "rename me\n",
        "添加重命名文件",
    );
    let base_sha = rev_parse_head(&sandbox, &repo);

    fs::write(repo.join("README.md"), "modified\n").expect("修改工作区文件");
    fs::write(repo.join("src/two_layer.txt"), "v2 staged\n").expect("暂存改动");
    sandbox.git_ok(&repo, &["add", "--", "src/two_layer.txt"]);
    fs::write(repo.join("src/two_layer.txt"), "v3 worktree\n").expect("工作区再次修改");
    fs::write(repo.join("中文 路径.txt"), "untracked\n").expect("创建未跟踪文件");
    sandbox.git_ok(&repo, &["mv", "src/old_name.txt", "src/new_name.txt"]);

    let changed = state.overview(&opened.id).expect("读取改动概览");
    assert_eq!(changed.head.kind, HeadKind::Branch);
    assert_eq!(changed.head.branch.as_deref(), Some("main"));
    assert_eq!(changed.head.commit.as_deref(), Some(base_sha.as_str()));
    assert_eq!(changed.head.upstream, None);
    assert!(!changed.is_clean);

    let readme = changed
        .files
        .iter()
        .find(|file| file.path == "README.md")
        .expect("包含工作区修改文件");
    assert_eq!(readme.state.kind, FileStateKind::Changed);
    assert_eq!(readme.state.index, Some(StatusCodeDto::Unchanged));
    assert_eq!(readme.state.worktree, Some(StatusCodeDto::Modified));
    assert_eq!(readme.kind, FileKindDto::Regular);
    assert!(readme.eligibility.allowed);

    let two_layer = changed
        .files
        .iter()
        .find(|file| file.path == "src/two_layer.txt")
        .expect("包含两层变化文件");
    assert_eq!(two_layer.state.index, Some(StatusCodeDto::Modified));
    assert_eq!(two_layer.state.worktree, Some(StatusCodeDto::Modified));
    assert!(!two_layer.eligibility.allowed);
    assert_eq!(
        two_layer.eligibility.block_reason,
        Some(CommitBlockReasonDto::TwoLayerChanges)
    );
    assert!(two_layer.eligibility.reason_message.is_some());

    let renamed = changed
        .files
        .iter()
        .find(|file| file.path == "src/new_name.txt")
        .expect("包含重命名文件");
    assert_eq!(renamed.original_path.as_deref(), Some("src/old_name.txt"));
    assert_eq!(renamed.state.index, Some(StatusCodeDto::Renamed));
    assert!(renamed.eligibility.allowed);

    let untracked = changed
        .files
        .iter()
        .find(|file| file.path == "中文 路径.txt")
        .expect("保留原始中文与空格路径");
    assert_eq!(untracked.state.kind, FileStateKind::Untracked);
    assert!(untracked.eligibility.allowed);

    // 3. 本地已知上游跟踪信息（不访问远程）
    commit_file(&sandbox, &repo, "ahead.txt", "ahead\n", "本地领先提交");
    sandbox.git_ok(
        &repo,
        &["update-ref", "refs/remotes/origin/main", &base_sha],
    );
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/remotes/origin/*",
        ],
    );
    sandbox.git_ok(&repo, &["config", "branch.main.remote", "origin"]);
    sandbox.git_ok(&repo, &["config", "branch.main.merge", "refs/heads/main"]);

    let tracked = state.overview(&opened.id).expect("读取带上游概览");
    let upstream = tracked.head.upstream.as_ref().expect("应识别本地上游跟踪");
    assert_eq!(upstream.name, "origin/main");
    let counts = upstream.ahead_behind.as_ref().expect("应计算领先落后数");
    assert_eq!(counts.ahead, 1);
    assert_eq!(counts.behind, 0);

    // 4. 分离 HEAD 状态：概览保留真实提交，文件提交资格全部受阻
    sandbox.git_ok(&repo, &["checkout", "--detach", "HEAD"]);
    let detached = state.overview(&opened.id).expect("读取分离 HEAD 概览");
    assert_eq!(detached.head.kind, HeadKind::Detached);
    assert_eq!(detached.head.branch, None);
    assert!(detached.head.commit.is_some());
    assert_eq!(detached.head.upstream, None);
    assert!(detached.files.iter().all(|file| !file.eligibility.allowed
        && file.eligibility.block_reason == Some(CommitBlockReasonDto::DetachedHead)));
}

#[test]
fn linked_worktrees_relocate_invalid_dir_and_remove_clears_draft() {
    let sandbox = TempSandbox::new();
    let appdata = sandbox.path("appdata");
    let main_repo = sandbox.init_repo("main-wt");
    configure_repo(&sandbox, &main_repo);
    commit_file(&sandbox, &main_repo, "base.txt", "base\n", "初始化提交");

    let linked_wt = sandbox.path("linked-wt");
    sandbox.git_ok(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/linked",
            linked_wt.to_str().unwrap(),
        ],
    );
    sandbox.assert_git_root(&linked_wt);
    fs::write(linked_wt.join("linked_only.txt"), "wt2\n").expect("写入关联工作树文件");

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(appdata.clone()), sandbox.git_cli())
        .expect("初始化设置");

    let wt1 = state
        .open_folder(main_repo.to_str().unwrap())
        .expect("打开主工作树");
    let wt2 = state
        .open_folder(linked_wt.to_str().unwrap())
        .expect("打开关联工作树");
    assert_ne!(wt1.id, wt2.id);

    let ov1 = state.overview(&wt1.id).expect("主工作树概览");
    let ov2 = state.overview(&wt2.id).expect("关联工作树概览");
    assert_eq!(ov1.head.branch.as_deref(), Some("main"));
    assert_eq!(ov2.head.branch.as_deref(), Some("feat/linked"));
    assert!(ov1.is_clean);
    assert_eq!(ov2.files.len(), 1);
    assert_eq!(ov2.files[0].path, "linked_only.txt");

    // 写入草稿，随后移除条目并验证草稿被清理且磁盘目录仍存在
    {
        let core = WorkspaceService::with_git(appdata.join(SETTINGS_FILE_NAME), sandbox.git_cli())
            .expect("打开设置核对草稿");
        let worktree = core.open_folder(&linked_wt).expect("定位关联工作树");
        core.save_draft(
            &worktree,
            CommitDraft {
                message: "待清理草稿".to_owned(),
                selected_paths: vec!["linked_only.txt".to_owned()],
            },
        )
        .expect("保存草稿");
        assert!(core.load_draft(&worktree).is_some());
    }
    let reloaded = BridgeState::new(sandbox.git_cli());
    reloaded
        .initialize(Some(appdata.clone()), sandbox.git_cli())
        .expect("重新加载含草稿的设置");
    reloaded.remove_repository(&wt2.id).expect("移除关联工作树");
    assert!(linked_wt.is_dir(), "移除不应删除磁盘目录");
    {
        let core = WorkspaceService::with_git(appdata.join(SETTINGS_FILE_NAME), sandbox.git_cli())
            .expect("核对草稿已清理");
        let raw = fs::read_to_string(appdata.join(SETTINGS_FILE_NAME)).expect("读取设置文件");
        assert!(!raw.contains("待清理草稿"), "移除仓库后应清理该工作树草稿");
        assert_eq!(core.repositories().len(), 1);
    }

    // 失效目录：删除仓库目录后切换与刷新都返回 RepositoryUnavailable，重新定位后可恢复
    let moved_src = sandbox.init_repo("moved-src");
    configure_repo(&sandbox, &moved_src);
    commit_file(&sandbox, &moved_src, "a.txt", "a\n", "提交 a");
    let moved_dst = sandbox.init_repo("moved-dst");
    configure_repo(&sandbox, &moved_dst);
    commit_file(&sandbox, &moved_dst, "b.txt", "b\n", "提交 b");
    sandbox.git_ok(&moved_dst, &["checkout", "-b", "relocated-branch"]);

    let tracked = reloaded
        .open_folder(moved_src.to_str().unwrap())
        .expect("打开待移动仓库");
    reloaded.set_pinned(&tracked.id, true).expect("置顶仓库");
    fs::remove_dir_all(&moved_src).expect("移除原目录模拟失效");

    let missing_activate = reloaded
        .activate_repository(&tracked.id)
        .expect_err("失效目录切换应失败");
    assert_eq!(missing_activate.kind, GitErrorKind::RepositoryUnavailable);
    let missing_overview = reloaded
        .overview(&tracked.id)
        .expect_err("失效目录概览不能伪造干净");
    assert_eq!(missing_overview.kind, GitErrorKind::RepositoryUnavailable);

    let relocated = reloaded
        .relocate_repository(&tracked.id, moved_dst.to_str().unwrap())
        .expect("重新定位到新目录");
    assert_eq!(relocated.id, tracked.id);
    let repos = reloaded.repositories().expect("读取仓库列表");
    let entry = repos
        .iter()
        .find(|item| item.id == tracked.id)
        .expect("保留原标识");
    assert!(entry.pinned, "重新定位应保留置顶偏好");
    let new_overview = reloaded
        .overview(&tracked.id)
        .expect("重新定位后读取新概览");
    assert_eq!(
        new_overview.head.branch.as_deref(),
        Some("relocated-branch")
    );
}

#[test]
fn file_comparisons_preserve_index_and_raw_paths() {
    use crate::model::DiffResult;
    use yug_git_core::{DiffComparison::*, DiffContent};
    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("changes");
    configure_repo(&sandbox, &repo);
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .unwrap();
    let opened = state.open_folder(repo.to_str().unwrap()).unwrap();
    let path = "中文 [1].txt";
    commit_file(&sandbox, &repo, path, "base\n", "原文");
    fs::write(repo.join(path), "staged\n").unwrap();
    sandbox.assert_git_root(&repo);
    sandbox.git_ok(&repo, &["--literal-pathspecs", "add", "--", path]);
    fs::write(repo.join(path), "base\n").unwrap();
    let long = format!("目录/{}/内容.txt", "x".repeat(110));
    fs::create_dir_all(repo.join("目录").join("x".repeat(110))).unwrap();
    fs::write(repo.join(&long), "new\n".repeat(40000)).unwrap();
    fs::write(repo.join("binary"), [0, 1, 2]).unwrap();
    let index = repo.join(".git/index");
    let before = fs::read(&index).unwrap();
    let read = |path: &str, comparison| {
        state
            .with_tree(&opened.id, "读取差异", |service, tree| {
                service
                    .file_diff(tree, path, comparison, false)
                    .map(|d| d.content)
            })
            .unwrap()
    };
    let text = |mode| {
        DiffResult::from_result(Ok(read(path, mode)))
            .content
            .unwrap()
            .text
    };
    assert!(text(HeadToWorktree).is_empty());
    assert!(text(HeadToIndex).contains("+staged"));
    assert!(text(IndexToWorktree).contains("-staged"));
    assert!(matches!(
        read(&long, HeadToWorktree),
        DiffContent::Text {
            truncated: true,
            ..
        }
    ));
    assert!(matches!(
        read("binary", HeadToWorktree),
        DiffContent::Binary { .. }
    ));
    assert_eq!(before, fs::read(index).unwrap());
}

#[test]
fn paged_history_stays_on_merge_after_new_commit() {
    use crate::model::{DetailResult, DiffResult, PageResult};
    use yug_git_core::HistoryRequest;
    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("history");
    configure_repo(&sandbox, &repo);
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .unwrap();
    let id = state.open_folder(repo.to_str().unwrap()).unwrap().id;
    let page = |start_commit, offset| {
        let result: PageResult = state
            .with_tree(&id, "历史", |svc, tree| {
                svc.history(
                    tree,
                    HistoryRequest {
                        start_commit,
                        scope: yug_git_core::HistoryScope::CurrentHead,
                        query: None,
                        offset,
                        limit: 2,
                    },
                )
            })
            .into();
        result.page.unwrap()
    };
    assert!(page(None, 0).commits.is_empty());
    commit_file(&sandbox, &repo, "初始.txt", "base\n", "初始化");
    let root = rev_parse_head(&sandbox, &repo);
    sandbox.assert_git_root(&repo);
    sandbox.git_ok(&repo, &["checkout", "-b", "topic"]);
    commit_file(&sandbox, &repo, "主题 [1].txt", "topic\n", "主题");
    let topic = rev_parse_head(&sandbox, &repo);
    sandbox.git_ok(&repo, &["checkout", "main"]);
    commit_file(&sandbox, &repo, "main.txt", "main\n", "主线");
    let main = rev_parse_head(&sandbox, &repo);
    sandbox.assert_git_root(&repo);
    sandbox.git_ok(&repo, &["merge", "--no-ff", "topic", "-m", "合并"]);
    let merge = rev_parse_head(&sandbox, &repo);
    let first = page(None, 0);
    assert_eq!(first.commits[0].parent_ids, [main.clone(), topic.clone()]);
    commit_file(&sandbox, &repo, "later", "later\n", "新增");
    let second = page(first.start_commit, first.next_offset.unwrap());
    assert_eq!(second.next_offset, None);
    let ids: std::collections::HashSet<_> = first
        .commits
        .into_iter()
        .chain(second.commits)
        .map(|c| c.id)
        .collect();
    assert_eq!(
        ids,
        std::collections::HashSet::from([merge.clone(), main.clone(), topic, root.clone()])
    );
    for (commit, parent, path, line) in [
        (&merge, Some(main.as_str()), "主题 [1].txt", "+topic"),
        (&root, None, "初始.txt", "+base"),
    ] {
        let result: DetailResult = state
            .with_tree(&id, "详情", |svc, tree| {
                svc.commit_detail(tree, commit, None)
            })
            .into();
        let detail = result.detail.unwrap();
        assert_eq!(detail.parent_id.as_deref(), parent);
        assert_eq!(detail.files[0].path, path);
        let diff = DiffResult::from_result(state.with_tree(&id, "历史差异", |svc, tree| {
            svc.commit_file_diff(tree, commit, parent, path, false)
                .map(|d| d.content)
        }));
        assert!(diff.content.unwrap().text.contains(line));
    }
}

#[test]
fn drafts_survive_restart_and_preview_is_read_only() {
    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("preview");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "a.txt", "v1", "首次");
    fs::write(repo.join("a.txt"), "changed").unwrap();
    let index = fs::read(repo.join(".git/index")).unwrap();
    let start = || {
        let state = BridgeState::new(sandbox.git_cli());
        state
            .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
            .unwrap();
        state
    };
    let state = start();
    let id = state.open_folder(repo.to_str().unwrap()).unwrap().id;
    let draft = CommitDraft {
        message: "说明".into(),
        selected_paths: vec!["a.txt".into()],
    };
    state.update_draft(&id, Some(draft.clone())).unwrap();
    drop(state);
    let state = start();
    state.activate_repository(&id).unwrap();
    let load = || {
        state
            .with_tree(&id, "读取", |s, t| Ok(s.load_draft(t)))
            .unwrap()
    };
    assert_eq!(load(), Some(draft.clone()));
    let preview = state
        .with_tree(&id, "预览", |s, t| {
            s.preview_commit(
                t,
                yug_git_core::CommitSelection {
                    message: draft.message,
                    paths: draft.selected_paths,
                    amend: false,
                },
            )
        })
        .unwrap();
    let mut slot = crate::model::commit::PreviewSlot::default();
    let old = slot.invalidate();
    let new = slot.invalidate();
    assert!(!slot.finish(old, Ok(preview.clone())).ok);
    assert_eq!(
        slot.finish(new, Ok(preview)).preview.unwrap().files[0].action,
        "修改"
    );
    assert_eq!(index, fs::read(repo.join(".git/index")).unwrap());
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), b"changed");
    state.update_draft(&id, None).unwrap();
    assert_eq!(load(), None);
}

#[test]
fn repository_lifecycle_invalidates_preview_and_clear_draft_validates_target() {
    use crate::client::invalidate_preview_for_repository_lifecycle;
    use crate::model::commit::PreviewSlot;

    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("lifecycle-preview");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "a.txt", "v1", "首次");
    fs::write(repo.join("a.txt"), "changed").unwrap();
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .unwrap();
    let id = state.open_folder(repo.to_str().unwrap()).unwrap().id;
    let mut slot = PreviewSlot::default();
    let preview = |slot: &mut PreviewSlot| {
        let generation = slot.invalidate();
        let result = state.with_tree(&id, "预览", |s, t| {
            s.preview_commit(
                t,
                yug_git_core::CommitSelection {
                    message: "说明".into(),
                    paths: vec!["a.txt".into()],
                    amend: false,
                },
            )
        });
        slot.finish(generation, result).preview.unwrap().token
    };
    for scenario in ["切换仓库", "移除仓库", "重新定位仓库"] {
        let token = preview(&mut slot);
        invalidate_preview_for_repository_lifecycle(&mut slot);
        let error = slot.take(&id, &token).unwrap_err();
        assert_eq!(error.kind, GitErrorKind::InvalidRequest, "{scenario}");
    }

    let unregistered = state.update_draft("missing", None).unwrap_err();
    assert_eq!(unregistered.kind, GitErrorKind::RepositoryNotRegistered);
    assert_eq!(unregistered.operation, "清除提交草稿");
    drop(state);

    let reloaded = BridgeState::new(sandbox.git_cli());
    reloaded
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .unwrap();
    let unopened = reloaded.update_draft(&id, None).unwrap_err();
    assert_eq!(unopened.kind, GitErrorKind::RepositoryUnavailable);
    assert_eq!(unopened.operation, "清除提交草稿");
}

#[test]
fn confirmation_consumes_only_the_bound_preview_and_preserves_other_staged_bytes() {
    use crate::model::{
        commit::PreviewSlot,
        receipt::{CommitOutcome, Verification},
    };
    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("confirm");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "A", "base", "初始");
    commit_file(&sandbox, &repo, "B", "old", "加入 B");
    sandbox.assert_git_root(&repo);
    fs::write(repo.join("A"), "staged").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "A"]);
    fs::write(repo.join("B"), "edited").unwrap();
    fs::write(repo.join("C"), [0, 2, 4]).unwrap();
    let git = |args: &[&str]| {
        let out = sandbox
            .git_command()
            .current_dir(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success());
        out.stdout
    };
    let parent = rev_parse_head(&sandbox, &repo);
    let index = git(&["ls-files", "--stage", "--", "A"]);
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("settings")), sandbox.git_cli())
        .unwrap();
    let id = state.open_folder(repo.to_str().unwrap()).unwrap().id;
    let mut slot = PreviewSlot::default();
    let preview = |slot: &mut PreviewSlot| {
        let generation = slot.invalidate();
        let result = state.with_tree(&id, "预览", |s, t| {
            s.preview_commit(
                t,
                yug_git_core::CommitSelection {
                    message: "只提交 B 和 C".into(),
                    paths: vec!["B".into(), "C".into()],
                    amend: false,
                },
            )
        });
        slot.finish(generation, result).preview.unwrap().token
    };
    let token = preview(&mut slot);
    assert!(slot.take("other", &token).is_err());
    let stale = slot.take(&id, &token).unwrap();
    fs::write(repo.join("B"), "changed again").unwrap();
    sandbox.assert_git_root(&repo);
    let error = state
        .with_tree(&id, "提交", |s, t| s.commit(t, stale))
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::VersionChanged);
    assert_eq!(rev_parse_head(&sandbox, &repo), parent);
    let current = preview(&mut slot);
    assert!(slot.take(&id, &token).is_err());
    let request = slot.take(&id, &current).unwrap();
    assert!(slot.take(&id, &current).is_err());
    sandbox.assert_git_root(&repo);
    let result: CommitOutcome = state
        .with_tree(&id, "提交", |s, t| s.commit(t, request))
        .into();
    let receipt = result.committed.unwrap();
    assert_eq!(receipt.verification, Verification::Matched);
    assert_eq!(receipt.commit_id, rev_parse_head(&sandbox, &repo));
    assert_eq!(receipt.parent_ids, vec![parent]);
    assert_eq!(receipt.overview.unwrap().files.len(), 1);
    assert_eq!(git(&["ls-files", "--stage", "--", "A"]), index);
    assert_eq!(git(&["show", ":A"]), b"staged");
    assert_eq!(git(&["show", "HEAD:A"]), b"base");
    assert_eq!(git(&["show", "HEAD:B"]), b"changed again");
    assert_eq!(git(&["show", "HEAD:C"]), [0, 2, 4]);
    assert_eq!(fs::read(repo.join("A")).unwrap(), b"staged");

    // A 的工作区改回 HEAD，暂存区仍与两边不同。只提交 B 后两层都要保留。
    fs::write(repo.join("A"), "base").unwrap();
    fs::write(repo.join("B"), "B only").unwrap();
    let request = state
        .with_tree(&id, "预览", |s, t| {
            s.preview_commit(
                t,
                yug_git_core::CommitSelection {
                    message: "只提交 B".into(),
                    paths: vec!["B".into()],
                    amend: false,
                },
            )
        })
        .unwrap();
    sandbox.assert_git_root(&repo);
    let result = state
        .with_tree(&id, "提交", |s, t| s.commit(t, request.into()))
        .unwrap();
    assert!(result.committed.verification.is_matched());
    assert_eq!(git(&["ls-files", "--stage", "--", "A"]), index);
    assert_eq!(git(&["show", ":A"]), b"staged");
    assert_eq!(git(&["show", "HEAD:A"]), b"base");
    assert_eq!(fs::read(repo.join("A")).unwrap(), b"base");
    assert_eq!(git(&["show", "HEAD:B"]), b"B only");
}

#[test]
fn history_matches_selected_rename_deletion_and_binary_without_matching_globs() {
    use yug_git_core::{CommitSelection, DiffContent};
    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("history-paths");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "old.txt", "rename me\n", "初始");
    commit_file(&sandbox, &repo, "remove.txt", "deleted line\n", "待删除");
    sandbox.assert_git_root(&repo);
    sandbox.git_ok(&repo, &["mv", "old.txt", "中文 [1].txt"]);
    fs::remove_file(repo.join("remove.txt")).unwrap();
    fs::write(repo.join("中文 1.txt"), "unselected").unwrap();
    fs::write(repo.join("binary.bin"), [0, 1, 2, 255]).unwrap();
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("settings")), sandbox.git_cli())
        .unwrap();
    let id = state.open_folder(repo.to_str().unwrap()).unwrap().id;
    let selection = CommitSelection {
        message: "核对历史".into(),
        paths: vec![
            "中文 [1].txt".into(),
            "remove.txt".into(),
            "binary.bin".into(),
        ],
        amend: false,
    };
    let preview = state
        .with_tree(&id, "预览", |s, t| s.preview_commit(t, selection))
        .unwrap();
    sandbox.assert_git_root(&repo);
    let result = state
        .with_tree(&id, "提交", |s, t| s.commit(t, preview.into()))
        .unwrap();
    assert!(result.committed.verification.is_matched());
    let head = rev_parse_head(&sandbox, &repo);
    let detail = state
        .with_tree(&id, "详情", |s, t| s.commit_detail(t, &head, None))
        .unwrap();
    assert_eq!(detail.files.len(), 3);
    let diff = |path: &str| {
        state
            .with_tree(&id, "历史差异", |s, t| {
                s.commit_file_diff(t, &head, None, path, false)
            })
            .unwrap()
            .content
    };
    assert!(matches!(diff("binary.bin"), DiffContent::Binary { .. }));
    assert!(
        matches!(diff("remove.txt"),DiffContent::Text{patch,..} if patch.contains("-deleted line"))
    );
    assert!(
        matches!(diff("中文 [1].txt"),DiffContent::Text{patch,..} if patch.contains("rename from old.txt") && patch.contains("rename to 中文 [1].txt"))
    );
    assert_eq!(fs::read(repo.join("中文 1.txt")).unwrap(), b"unselected");
}

#[test]
fn discard_file_bridge_restores_changes_and_maps_outcome() {
    use crate::model::discard::DiscardOutcome;

    let sandbox = TempSandbox::new();
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .expect("初始化设置");

    let repo = sandbox.init_repo("discard-bridge");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "tracked.txt", "v1\n", "init");
    commit_file(&sandbox, &repo, "old.txt", "before\n", "add old");

    fs::write(repo.join("tracked.txt"), "v2\n").expect("修改已跟踪文件");
    fs::write(repo.join("new.txt"), "untracked\n").expect("创建未跟踪文件");
    sandbox.git_ok(&repo, &["mv", "old.txt", "renamed.txt"]);

    let opened = state
        .open_folder(repo.to_str().unwrap())
        .expect("打开工作树");

    let out_tracked: DiscardOutcome = state.discard_file(&opened.id, "tracked.txt").into();
    assert!(out_tracked.ok);
    assert_eq!(out_tracked.path.as_deref(), Some("tracked.txt"));
    assert!(out_tracked.error.is_none());
    assert!(out_tracked.refresh_error.is_none());
    let ov1 = out_tracked.overview.expect("应返回刷新后的概览");
    assert!(ov1.files.iter().all(|f| f.path != "tracked.txt"));
    assert_eq!(
        fs::read_to_string(repo.join("tracked.txt")).unwrap(),
        "v1\n"
    );

    let out_new: DiscardOutcome = state.discard_file(&opened.id, "new.txt").into();
    assert!(out_new.ok);
    assert!(!repo.join("new.txt").exists());

    let out_renamed: DiscardOutcome = state.discard_file(&opened.id, "renamed.txt").into();
    assert!(out_renamed.ok);
    let ov_final = out_renamed.overview.expect("应返回干净工作树概览");
    assert!(ov_final.is_clean);
    assert!(!repo.join("renamed.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.join("old.txt")).unwrap(),
        "before\n"
    );

    let out_missing: DiscardOutcome = state.discard_file(&opened.id, "missing.txt").into();
    assert!(!out_missing.ok);
    assert!(out_missing.overview.is_none());
    assert_eq!(
        out_missing.error.expect("应返回结构化错误").kind,
        GitErrorKind::InvalidRequest
    );

    let out_unknown_repo: DiscardOutcome = state.discard_file("no-such-repo", "tracked.txt").into();
    assert!(!out_unknown_repo.ok);
    assert_eq!(
        out_unknown_repo.error.expect("应返回未登记仓库错误").kind,
        GitErrorKind::RepositoryNotRegistered
    );
}

#[test]
fn bridge_remote_sync_and_amend_roundtrip() {
    use crate::model::commit::PreviewSlot;
    use crate::model::receipt::CommitOutcome;
    use crate::model::remote::{FetchOutcome, PullOutcome, PushOutcome};
    use yug_git_core::CommitSelection;

    let sandbox = TempSandbox::new();
    let bare = sandbox.path("remote.git");
    fs::create_dir_all(&bare).unwrap();
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);

    let repo = sandbox.init_repo("local-repo");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "a.txt", "v1\n", "初始提交");
    let bare_url = bare.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&repo, &["remote", "add", "origin", &bare_url]);

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("settings")), sandbox.git_cli())
        .unwrap();
    let opened = state.open_folder(repo.to_str().unwrap()).unwrap();

    // 首次推送无上游自动发布
    let pushed: PushOutcome = state.push(&opened.id).into();
    assert!(pushed.ok);
    assert!(pushed.published);
    assert_eq!(pushed.remote_branch.as_deref(), Some("origin/main"));
    assert!(pushed.overview.is_some());

    // 另一克隆推送更新，本地 fetch + pull
    let peer = sandbox.path("peer-repo");
    sandbox.git_ok(
        &sandbox.path("."),
        &["clone", "-b", "main", &bare_url, peer.to_str().unwrap()],
    );
    configure_repo(&sandbox, &peer);
    commit_file(&sandbox, &peer, "b.txt", "peer\n", "远端更新");
    sandbox.git_ok(&peer, &["push"]);

    let fetched: FetchOutcome = state.fetch(&opened.id).into();
    assert!(fetched.ok);
    let behind = fetched
        .overview
        .as_ref()
        .and_then(|o| o.head.upstream.as_ref())
        .and_then(|u| u.ahead_behind.as_ref())
        .map(|ab| ab.behind);
    assert_eq!(behind, Some(1));

    let pulled: PullOutcome = state.pull(&opened.id).into();
    assert!(pulled.ok);
    assert!(pulled.updated);
    assert_eq!(pulled.upstream.as_deref(), Some("origin/main"));
    assert!(pulled.overview.is_some());

    // Amend 预览（ahead == 0 触发已推送警示）+ 0 文件改说明提交
    let mut slot = PreviewSlot::default();
    let generation = slot.invalidate();
    let preview_res = state.with_tree(&opened.id, "预览提交", |s, t| {
        s.preview_commit(
            t,
            CommitSelection {
                message: "桥接层仅改说明".into(),
                paths: vec![],
                amend: true,
            },
        )
    });
    let preview_out = slot.finish(generation, preview_res);
    assert!(preview_out.ok);
    let dto = preview_out.preview.expect("preview dto");
    assert!(dto.amend);
    assert!(dto.rewrite_published_warning);
    assert!(dto.files.is_empty());

    let req = slot.take(&opened.id, &dto.token).unwrap();
    let commit_out: CommitOutcome = state
        .with_tree(&opened.id, "提交", |s, t| s.commit(t, req))
        .into();
    assert!(commit_out.ok);
    let receipt = commit_out.committed.expect("receipt");
    assert_eq!(
        receipt.verification,
        crate::model::receipt::Verification::Matched
    );
    let log_out = sandbox
        .git_command()
        .current_dir(&repo)
        .args(["log", "-1", "--format=%s"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&log_out.stdout).trim(),
        "桥接层仅改说明"
    );
}

#[test]
fn bridge_branch_write_operations_map_conflicts_affected_paths_and_unmerged_delete() {
    use crate::model::branch::{
        AbortMergeOutcome, DeleteBranchOutcome, MergeBranchOutcome, SwitchBranchOutcome,
    };

    let sandbox = TempSandbox::new();
    let appdata = sandbox.path("appdata");
    let bare = sandbox.path("remote.git");
    fs::create_dir_all(&bare).expect("create bare dir");
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);

    let repo = sandbox.init_repo("local-repo");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "shared.txt", "base\n", "初始提交");
    let bare_url = bare.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&repo, &["remote", "add", "origin", &bare_url]);
    sandbox.git_ok(&repo, &["push", "-u", "origin", "main"]);

    let peer = sandbox.path("peer-repo");
    sandbox.git_ok(
        &sandbox.path("."),
        &["clone", "-b", "main", &bare_url, peer.to_str().unwrap()],
    );
    configure_repo(&sandbox, &peer);

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(appdata), sandbox.git_cli())
        .expect("初始化桥接服务");
    let opened = state
        .open_folder(repo.to_str().unwrap())
        .expect("打开工作树");

    // 新建并切换到 feature 分支
    let created: SwitchBranchOutcome = state.create_branch(&opened.id, "feature").into();
    assert!(created.ok);
    assert_eq!(created.branch.as_deref(), Some("feature"));
    assert_eq!(
        created
            .overview
            .as_ref()
            .and_then(|o| o.head.branch.as_deref()),
        Some("feature")
    );
    commit_file(
        &sandbox,
        &repo,
        "shared.txt",
        "feature change\n",
        "分支改动",
    );

    // 切回 main 被本地未提交改动阻断 -> 返回 affected_paths 与 diagnostics
    fs::write(repo.join("shared.txt"), "dirty local\n").unwrap();
    let blocked: SwitchBranchOutcome = state.switch_branch(&opened.id, "main").into();
    assert!(!blocked.ok);
    let blocked_err = blocked.error.expect("expected switch blocked error");
    assert_eq!(blocked_err.kind, GitErrorKind::LocalChangesBlocked);
    assert!(blocked_err.affected_paths.iter().any(|p| p == "shared.txt"));
    assert!(blocked_err.diagnostics.is_some());

    // 恢复工作区后可正常切回 main
    sandbox.git_ok(&repo, &["checkout", "--", "shared.txt"]);
    let switched: SwitchBranchOutcome = state.switch_branch(&opened.id, "main").into();
    assert!(switched.ok);
    assert_eq!(
        switched
            .overview
            .as_ref()
            .and_then(|o| o.head.branch.as_deref()),
        Some("main")
    );

    // 普通删除未合并分支 feature -> 映射为 GitErrorKind::BranchNotMerged
    let unmerged_del: DeleteBranchOutcome =
        state.delete_branch(&opened.id, "feature", false).into();
    assert!(!unmerged_del.ok);
    assert_eq!(
        unmerged_del.error.expect("branch not merged").kind,
        GitErrorKind::BranchNotMerged
    );

    // 切回 feature，在 peer 推送冲突改动到远端 main，触发更新并合入冲突映射
    let back: SwitchBranchOutcome = state.switch_branch(&opened.id, "feature").into();
    assert!(back.ok);
    commit_file(
        &sandbox,
        &peer,
        "shared.txt",
        "remote main change\n",
        "远端主干改动",
    );
    sandbox.git_ok(&peer, &["push"]);

    let merged: MergeBranchOutcome = state.update_and_merge_branch(&opened.id, "main").into();
    assert!(merged.ok);
    assert!(merged.conflicted);
    assert!(merged.updated_target);
    assert_eq!(merged.conflicted_paths, vec!["shared.txt".to_owned()]);
    let ov = merged
        .overview
        .expect("expected overview on merge conflict");
    assert!(ov.operation.is_some());
    assert!(
        ov.files
            .iter()
            .any(|f| f.path == "shared.txt" && f.state.kind == FileStateKind::Unmerged)
    );

    // 通过应用内中止合并接口退出冲突状态，并验证非合并态再次中止会被拒绝
    let aborted: AbortMergeOutcome = state.abort_merge(&opened.id).into();
    assert!(aborted.ok);
    let aborted_ov = aborted.overview.expect("overview after abort merge");
    assert!(aborted_ov.operation.is_none());
    assert!(aborted_ov.files.is_empty());

    let redundant_abort: AbortMergeOutcome = state.abort_merge(&opened.id).into();
    assert!(!redundant_abort.ok);
    assert_eq!(
        redundant_abort.error.expect("invalid abort").kind,
        GitErrorKind::InvalidRequest
    );

    assert!(SwitchBranchOutcome::from(state.switch_branch(&opened.id, "main")).ok);
    let forced: DeleteBranchOutcome = state.delete_branch(&opened.id, "feature", true).into();
    assert!(forced.ok);
    assert!(forced.forced);
    assert!(
        !forced
            .overview
            .expect("overview after force delete")
            .branches
            .iter()
            .any(|b| b.name == "feature")
    );
}

#[test]
fn bridge_worktree_manage_and_catalog_sync_cleanup() {
    use crate::model::worktree::{
        CreateWorktreeOutcome, RemoveWorktreeOutcome, WorktreeListResult,
    };
    use yug_git_core::{CreateWorktreeRequest, RemoveWorktreeRequest};

    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("wt-bridge");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "a.txt", "v1\n", "init");

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("data")), sandbox.git_cli())
        .unwrap();
    let main_opened = state.open_folder(repo.to_str().unwrap()).unwrap();

    let linked_dir = sandbox.path("wt-bridge-feat");
    let created: CreateWorktreeOutcome = state
        .create_worktree(
            &main_opened.id,
            CreateWorktreeRequest {
                branch_name: "feat/bridge".to_owned(),
                base_ref: "main".to_owned(),
                target_path: linked_dir.to_string_lossy().into_owned(),
            },
        )
        .into();
    assert!(created.ok);
    let wt_dto = created.worktree.expect("created worktree dto");
    assert_eq!(wt_dto.branch.as_deref(), Some("feat/bridge"));

    let list: WorktreeListResult = state.list_worktrees(&main_opened.id).into();
    assert!(list.ok);
    assert_eq!(list.worktrees.len(), 2);

    // 注册新建的关联工作树到 catalog
    let linked_opened = state.open_folder(&wt_dto.path).unwrap();
    assert!(state.overview(&linked_opened.id).is_ok());

    // 制造脏改动后非强制删除 -> WorktreeDirty
    fs::write(linked_dir.join("dirty.txt"), "dirty").unwrap();
    let dirty: RemoveWorktreeOutcome = state
        .remove_worktree(
            &main_opened.id,
            RemoveWorktreeRequest {
                path: wt_dto.path.clone(),
                force: false,
                delete_branch: true,
            },
        )
        .into();
    assert!(!dirty.ok);
    assert_eq!(dirty.error.unwrap().kind, GitErrorKind::WorktreeDirty);

    // 强制删除并验证 catalog 与 settings 同步清理
    let removed: RemoveWorktreeOutcome = state
        .remove_worktree(
            &main_opened.id,
            RemoveWorktreeRequest {
                path: wt_dto.path,
                force: true,
                delete_branch: true,
            },
        )
        .into();
    assert!(removed.ok);
    assert!(removed.removed_repository_ids.contains(&linked_opened.id));
    let stale_err = state.overview(&linked_opened.id).unwrap_err();
    assert_eq!(stale_err.kind, GitErrorKind::RepositoryNotRegistered);
}

#[test]
fn bridge_stash_and_history_v02_roundtrip() {
    use crate::model::stash::{StashActionOutcome, StashDetailResult, StashListResult};
    use crate::model::{DetailResult, DiffResult, HistoryScopeDto, PageResult};
    use yug_git_core::{CreateStashRequest, HistoryRequest, StashFileSource};

    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("stash-history-bridge");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "note.txt", "line1\nline2\n", "初始提交");
    sandbox.git_ok(&repo, &["switch", "-c", "side"]);
    commit_file(&sandbox, &repo, "side.txt", "side\n", "侧分支提交");
    let c_side = rev_parse_head(&sandbox, &repo);
    sandbox.git_ok(&repo, &["switch", "main"]);
    commit_file(&sandbox, &repo, "main.txt", "main\n", "主线提交");
    sandbox.git_ok(&repo, &["merge", "--no-edit", "side"]);
    let merge_head = rev_parse_head(&sandbox, &repo);

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("data")), sandbox.git_cli())
        .unwrap();
    let opened = state.open_folder(repo.to_str().unwrap()).unwrap();

    // 1. Stash 全流程
    fs::write(repo.join("note.txt"), "line1\nline2-mod\n").unwrap();
    fs::write(repo.join("new.txt"), "untracked\n").unwrap();

    let created: StashActionOutcome = state
        .create_stash(
            &opened.id,
            CreateStashRequest {
                message: Some("bridge stash".to_owned()),
                include_untracked: true,
            },
        )
        .into();
    assert!(created.ok);
    assert!(created.overview.is_some());

    let listed: StashListResult = state.list_stashes(&opened.id).into();
    assert!(listed.ok);
    assert_eq!(listed.stashes.len(), 1);
    let stash = &listed.stashes[0];

    let detail: StashDetailResult = state.stash_detail(&opened.id, &stash.commit_id).into();
    assert!(detail.ok);
    assert_eq!(detail.detail.as_ref().unwrap().files.len(), 2);

    let diff = DiffResult::from_result(state.stash_file_diff(
        &opened.id,
        &stash.commit_id,
        "new.txt",
        None,
        StashFileSource::Untracked,
        false,
    ));
    assert!(diff.ok);
    assert!(diff.content.unwrap().text.contains("+untracked"));

    let popped: StashActionOutcome = state
        .pop_stash(&opened.id, &stash.reference, &stash.commit_id)
        .into();
    assert!(popped.ok);
    assert!(!popped.conflicted);
    assert!(state.list_stashes(&opened.id).unwrap().is_empty());

    // 2. HistoryScopeDto + 搜索 + 合并提交父提交切换
    let searched: PageResult = state
        .with_tree(&opened.id, "搜索历史", |svc, tree| {
            svc.history(
                tree,
                HistoryRequest {
                    start_commit: None,
                    scope: HistoryScopeDto::AllBranches.into_core(None),
                    query: Some("侧分支".to_owned()),
                    offset: 0,
                    limit: 10,
                },
            )
        })
        .into();
    assert!(searched.ok);
    let page = searched.page.unwrap();
    assert!(!page.scan_truncated);
    assert_eq!(page.commits.len(), 1);
    assert_eq!(page.commits[0].id, c_side);

    let detail_p2: DetailResult = state
        .with_tree(&opened.id, "第二父提交详情", |svc, tree| {
            svc.commit_detail(tree, &merge_head, Some(&c_side))
        })
        .into();
    assert!(detail_p2.ok);
    let d2 = detail_p2.detail.unwrap();
    assert_eq!(d2.parent_id.as_deref(), Some(c_side.as_str()));
    assert!(d2.files.iter().any(|f| f.path == "main.txt"));
}

#[test]
fn bridge_stash_detail_exposes_index_only_source_and_diff() {
    use crate::model::DiffResult;
    use crate::model::stash::{StashDetailResult, StashFileSourceDto, StashListResult};
    use yug_git_core::{CreateStashRequest, StashFileSource};

    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("stash-index-only-bridge");
    configure_repo(&sandbox, &repo);
    commit_file(&sandbox, &repo, "a.txt", "base\n", "init");

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("data")), sandbox.git_cli())
        .unwrap();
    let opened = state.open_folder(repo.to_str().unwrap()).unwrap();

    fs::write(repo.join("a.txt"), "staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "a.txt"]);
    fs::write(repo.join("a.txt"), "base\n").unwrap();

    state
        .create_stash(
            &opened.id,
            CreateStashRequest {
                message: Some("only index".to_owned()),
                include_untracked: false,
            },
        )
        .unwrap();
    let listed: StashListResult = state.list_stashes(&opened.id).into();
    let commit_id = &listed.stashes[0].commit_id;

    let detail: StashDetailResult = state.stash_detail(&opened.id, commit_id).into();
    assert!(detail.ok);
    let files = &detail.detail.as_ref().unwrap().files;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "a.txt");
    assert_eq!(files[0].source, StashFileSourceDto::Index);

    let diff = DiffResult::from_result(state.stash_file_diff(
        &opened.id,
        commit_id,
        "a.txt",
        None,
        StashFileSource::Index,
        false,
    ));
    assert!(diff.ok);
    assert!(diff.content.unwrap().text.contains("+staged"));
}
