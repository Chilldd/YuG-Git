mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitFileStatus, CreateStashRequest, DiffContent, ErrorKind, StashFileSource, WorkspaceService,
};

fn make_service(sandbox: &TestSandbox) -> WorkspaceService {
    WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).expect("service")
}

#[test]
fn stash_create_list_detail_diff_apply_pop_drop_and_drift_protection() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);

    let service = make_service(&sandbox);
    let wt = service.open_folder(&repo).expect("open");

    // 1. unborn HEAD 禁止创建 stash
    fs::write(repo.join("first.txt"), "hello\n").unwrap();
    let unborn_err = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("unborn".to_owned()),
                include_untracked: true,
            },
        )
        .expect_err("unborn HEAD cannot stash");
    assert_eq!(unborn_err.kind(), ErrorKind::InvalidRequest);
    fs::remove_file(repo.join("first.txt")).unwrap();

    // 创建初始提交
    sandbox.commit_file(&repo, "tracked.txt", "line1\nline2\nline3\n", "初始提交");
    sandbox.commit_file(&repo, "old-name.txt", "rename content\n", "准备重命名文件");

    // 2. 干净工作区禁止创建空 stash
    let empty_err = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("empty".to_owned()),
                include_untracked: true,
            },
        )
        .expect_err("empty worktree cannot create stash");
    assert_eq!(empty_err.kind(), ErrorKind::InvalidRequest);

    // 仅存在未跟踪文件但 include_untracked = false -> 报错且不创建空 stash
    fs::write(repo.join("untracked.txt"), "new untracked\n").unwrap();
    let untracked_only_err = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("no untracked".to_owned()),
                include_untracked: false,
            },
        )
        .expect_err("untracked only without flag must fail");
    assert_eq!(untracked_only_err.kind(), ErrorKind::InvalidRequest);

    // 3. 修改已跟踪文件 + 暂存重命名 + 未跟踪文件，并用 `-` 开头说明测试 `--message=` 安全
    fs::write(repo.join("tracked.txt"), "line1\nline2-edited\nline3\n").unwrap();
    sandbox.git_ok(&repo, &["mv", "old-name.txt", "new-name.txt"]);

    let created = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("-leading-dash 暂存测试".to_owned()),
                include_untracked: true,
            },
        )
        .expect("create stash with tracked, rename and untracked");
    assert_eq!(created.reference, "stash@{0}");
    assert!(!created.conflicted);
    assert!(created.overview.as_ref().is_some_and(|ov| ov.is_clean()));

    // 4. list_stashes 与 stash_detail（拆分 Tracked 与 Untracked）
    let stashes = service.list_stashes(&wt).expect("list stashes");
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].reference, "stash@{0}");
    assert_eq!(stashes[0].branch.as_deref(), Some("main"));
    assert_eq!(stashes[0].message, "-leading-dash 暂存测试");

    let stash_oid = stashes[0].commit_id.clone();
    let detail = service.stash_detail(&wt, &stash_oid).expect("stash detail");
    assert_eq!(detail.entry.commit_id, stash_oid);

    let tracked_file = detail
        .files
        .iter()
        .find(|f| f.path == "tracked.txt" && f.source == StashFileSource::Tracked)
        .expect("tracked.txt in detail");
    assert_eq!(tracked_file.status, CommitFileStatus::Modified);

    let renamed_file = detail
        .files
        .iter()
        .find(|f| f.path == "new-name.txt" && f.source == StashFileSource::Tracked)
        .expect("new-name.txt in detail");
    assert_eq!(renamed_file.status, CommitFileStatus::Renamed);
    assert_eq!(renamed_file.original_path.as_deref(), Some("old-name.txt"));

    let untracked_file = detail
        .files
        .iter()
        .find(|f| f.path == "untracked.txt" && f.source == StashFileSource::Untracked)
        .expect("untracked.txt in detail");
    assert_eq!(untracked_file.status, CommitFileStatus::Added);

    // 5. stash_file_diff：分别读取 Tracked、重命名、Untracked 差异
    let tracked_diff = service
        .stash_file_diff(
            &wt,
            &stash_oid,
            "tracked.txt",
            None,
            StashFileSource::Tracked,
            false,
        )
        .expect("tracked stash diff");
    match tracked_diff {
        DiffContent::Text { patch, truncated } => {
            assert!(!truncated);
            assert!(patch.contains("-line2"));
            assert!(patch.contains("+line2-edited"));
        }
        other => panic!("expected text diff, got {other:?}"),
    }

    let untracked_diff = service
        .stash_file_diff(
            &wt,
            &stash_oid,
            "untracked.txt",
            None,
            StashFileSource::Untracked,
            false,
        )
        .expect("untracked stash diff");
    match untracked_diff {
        DiffContent::Text { patch, truncated } => {
            assert!(!truncated);
            assert!(patch.contains("@@"));
            assert!(patch.contains("+new untracked"));
        }
        other => panic!("expected text diff for untracked, got {other:?}"),
    }

    // 6. 防漂移校验：传入错误的 commit_id 必须返回 VersionChanged
    let fake_oid = "1".repeat(40);
    let drift_err = service
        .apply_stash(&wt, "stash@{0}", &fake_oid)
        .expect_err("mismatched commit_id must fail");
    assert_eq!(drift_err.kind(), ErrorKind::VersionChanged);

    // 7. Apply 后恢复改动且保留 stash
    let applied = service
        .apply_stash(&wt, "stash@{0}", &stash_oid)
        .expect("apply stash");
    assert!(!applied.conflicted);
    assert_eq!(
        fs::read_to_string(repo.join("untracked.txt")).unwrap(),
        "new untracked\n"
    );
    assert_eq!(service.list_stashes(&wt).unwrap().len(), 1);

    // 8. Drop 移除 stash
    let dropped = service
        .drop_stash(&wt, "stash@{0}", &stash_oid)
        .expect("drop stash");
    assert!(!dropped.conflicted);
    assert!(service.list_stashes(&wt).unwrap().is_empty());
}

#[test]
fn stash_pop_conflict_partial_warning_and_stash_lock_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "conflict.txt", "base\n", "init");

    let service = make_service(&sandbox);
    let wt = service.open_folder(&repo).expect("open");

    // 创建包含 conflict.txt 修改的 stash
    fs::write(repo.join("conflict.txt"), "stash version\n").unwrap();
    service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("conflict stash".to_owned()),
                include_untracked: false,
            },
        )
        .expect("create conflict stash");
    let conflict_stash = service.list_stashes(&wt).unwrap().remove(0);

    // 在 main 上修改同一行并提交，使 pop 产生冲突
    sandbox.commit_file(&repo, "conflict.txt", "main version\n", "main edit");

    let pop_conflict = service
        .pop_stash(&wt, &conflict_stash.reference, &conflict_stash.commit_id)
        .expect("pop conflict returns structured result");
    assert!(pop_conflict.conflicted);
    assert!(pop_conflict
        .conflicted_paths
        .iter()
        .any(|p| p == "conflict.txt"));
    assert!(pop_conflict.partial_warning.is_some());
    // 冲突时 stash 保留在暂存箱中
    assert_eq!(service.list_stashes(&wt).unwrap().len(), 1);

    // 恢复工作区并删除该 stash
    sandbox.git_ok(&repo, &["reset", "--hard", "HEAD"]);
    service
        .drop_stash(&wt, &conflict_stash.reference, &conflict_stash.commit_id)
        .expect("drop conflict stash");

    // 测试半成功态：包含 tracked + untracked，pop 时同名 untracked 已存在
    fs::write(repo.join("conflict.txt"), "tracked edit\n").unwrap();
    fs::write(repo.join("extra.txt"), "stashed untracked\n").unwrap();
    service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("partial pop".to_owned()),
                include_untracked: true,
            },
        )
        .expect("create partial stash");
    let partial_stash = service.list_stashes(&wt).unwrap().remove(0);

    // 放一个同名未跟踪文件阻断 ^3 恢复
    fs::write(repo.join("extra.txt"), "existing untracked\n").unwrap();
    let partial = service
        .pop_stash(&wt, &partial_stash.reference, &partial_stash.commit_id)
        .expect("partial pop should return warning");
    assert!(!partial.conflicted);
    assert!(partial.partial_warning.is_some());
    // 磁盘上已有未跟踪文件的字节内容必须完好无损，不得被暂存恢复覆盖。
    assert_eq!(
        fs::read(repo.join("extra.txt")).expect("read existing untracked file"),
        b"existing untracked\n"
    );
    // stash 仍保留
    assert_eq!(service.list_stashes(&wt).unwrap().len(), 1);

    // 测试 refs/stash.lock 阻断写操作
    let stash_lock = repo.join(".git").join("refs").join("stash.lock");
    fs::create_dir_all(stash_lock.parent().unwrap()).unwrap();
    fs::write(&stash_lock, b"").unwrap();
    let lock_err = service
        .drop_stash(&wt, &partial_stash.reference, &partial_stash.commit_id)
        .expect_err("refs/stash.lock must block drop_stash");
    assert_eq!(lock_err.kind(), ErrorKind::GitLocked);
    fs::remove_file(&stash_lock).unwrap();
}

#[test]
fn create_stash_handles_noop_phrase_in_message_and_same_second_identical_stash() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "base\n", "init");

    // 固定时间戳确保两次完全相同的暂存生成相同提交 OID。
    let fixed_git = sandbox
        .git_cli()
        .with_env("GIT_AUTHOR_DATE", "1700000000 +0000")
        .with_env("GIT_COMMITTER_DATE", "1700000000 +0000");
    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), fixed_git).expect("service");
    let wt = service.open_folder(&repo).expect("open");

    // 1. 说明中包含 "No local changes to save" 短语时不应误报失败
    fs::write(repo.join("tracked.txt"), "edited-1\n").unwrap();
    let with_phrase = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("Investigate: No local changes to save".to_owned()),
                include_untracked: false,
            },
        )
        .expect("stash with no-op phrase in message must succeed");
    assert_eq!(with_phrase.reference, "stash@{0}");
    assert!(with_phrase
        .overview
        .as_ref()
        .is_some_and(|ov| ov.is_clean()));
    assert_eq!(
        fs::read_to_string(repo.join("tracked.txt")).unwrap(),
        "base\n"
    );

    // 2. 同一秒内连续创建完全相同的改动与说明也不应误报失败
    fs::write(repo.join("tracked.txt"), "same-edit\n").unwrap();
    let first = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("same-second".to_owned()),
                include_untracked: false,
            },
        )
        .expect("first same-second stash");
    assert!(first.overview.as_ref().is_some_and(|ov| ov.is_clean()));

    fs::write(repo.join("tracked.txt"), "same-edit\n").unwrap();
    let second = service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("same-second".to_owned()),
                include_untracked: false,
            },
        )
        .expect("second identical stash within same second must succeed");
    assert_eq!(second.reference, "stash@{0}");
    assert!(second.overview.as_ref().is_some_and(|ov| ov.is_clean()));
    assert_eq!(
        fs::read_to_string(repo.join("tracked.txt")).unwrap(),
        "base\n"
    );
}

#[test]
fn stash_detail_and_diff_include_index_only_staged_changes_without_duplicating_tracked() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "staged-only.txt", "base\n", "init staged-only");
    sandbox.commit_file(&repo, "both.txt", "base\n", "init both");

    let service = make_service(&sandbox);
    let wt = service.open_folder(&repo).expect("open");

    // staged-only.txt：暂存修改后再还原工作区，使 ^1..S 无差异而 ^1..^2 有差异
    fs::write(repo.join("staged-only.txt"), "staged change\n").unwrap();
    sandbox.git_ok(&repo, &["add", "staged-only.txt"]);
    fs::write(repo.join("staged-only.txt"), "base\n").unwrap();

    // both.txt：暂存区与工作区均偏离 HEAD，应归为 Tracked 且不重复出现 Index 项
    fs::write(repo.join("both.txt"), "staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "both.txt"]);
    fs::write(repo.join("both.txt"), "worktree\n").unwrap();

    service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("index only test".to_owned()),
                include_untracked: false,
            },
        )
        .expect("create stash");

    let stashes = service.list_stashes(&wt).expect("list stashes");
    assert_eq!(stashes.len(), 1);
    let oid = &stashes[0].commit_id;

    let detail = service.stash_detail(&wt, oid).expect("stash detail");
    let index_file = detail
        .files
        .iter()
        .find(|f| f.path == "staged-only.txt" && f.source == StashFileSource::Index)
        .expect("staged-only.txt must appear with Index source");
    assert_eq!(index_file.status, CommitFileStatus::Modified);

    let both_matches: Vec<_> = detail
        .files
        .iter()
        .filter(|f| f.path == "both.txt")
        .collect();
    assert_eq!(both_matches.len(), 1);
    assert_eq!(both_matches[0].source, StashFileSource::Tracked);

    let index_diff = service
        .stash_file_diff(
            &wt,
            oid,
            "staged-only.txt",
            None,
            StashFileSource::Index,
            false,
        )
        .expect("read index-only stash diff");
    match index_diff {
        DiffContent::Text { patch, truncated } => {
            assert!(!truncated);
            assert!(patch.contains("-base"));
            assert!(patch.contains("+staged change"));
        }
        other => panic!("expected text diff, got {other:?}"),
    }
}

#[test]
fn stash_read_pipelines_avoid_serial_subprocess_waterfalls() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "v1\n", "init tracked");
    sandbox.commit_file(&repo, "second.txt", "v1\n", "init second");

    let log_file = sandbox.path("stash-git-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("stash-git-wrapper.cmd");
        let lock_dir = sandbox.path("stash-git-log.lock");
        let script = format!(
            "@echo off\r\n:lock\r\nmkdir \"{}\" 2>nul\r\nif errorlevel 1 goto lock\r\necho %*>>\"{}\"\r\nrmdir \"{}\"\r\ngit %*\r\n",
            lock_dir.display(),
            log_file.display()
            , lock_dir.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("stash-git-wrapper.sh");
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
    let wt = service.open_folder(&repo).expect("open");

    // 暂存包含已暂存+工作区改动、未跟踪文件，生成带 ^2 与 ^3 父提交的 Stash。
    fs::write(repo.join("tracked.txt"), "staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "tracked.txt"]);
    fs::write(repo.join("tracked.txt"), "worktree\n").unwrap();
    fs::write(repo.join("extra.txt"), "untracked\n").unwrap();
    service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("bundle".to_owned()),
                include_untracked: true,
            },
        )
        .expect("create untracked stash");
    let with_untracked = service.list_stashes(&wt).expect("list").remove(0);

    fs::write(&log_file, b"").unwrap();
    let detail = service
        .stash_detail(&wt, &with_untracked.commit_id)
        .expect("stash detail");
    assert!(detail
        .files
        .iter()
        .any(|f| f.source == StashFileSource::Untracked));
    assert!(detail
        .files
        .iter()
        .any(|f| f.source == StashFileSource::Tracked));
    let log = fs::read_to_string(&log_file).expect("read detail log");
    let counts = count_subcommands(&log);
    assert_eq!(
        counts.total, 5,
        "stash_detail with ^3 should use 5 subprocesses (reusing worktree paths), got {counts:?}\n{log}"
    );
    assert_eq!(counts.cat_file, 1);
    assert_eq!(counts.hash_object, 0);
    assert_eq!(counts.diff, 3);

    for (path, source) in [
        ("tracked.txt", StashFileSource::Tracked),
        ("tracked.txt", StashFileSource::Index),
        ("extra.txt", StashFileSource::Untracked),
    ] {
        fs::write(&log_file, b"").unwrap();
        service
            .stash_file_diff(&wt, &with_untracked.commit_id, path, None, source, false)
            .expect("stash file diff");
        let log = fs::read_to_string(&log_file).expect("read diff log");
        let counts = count_subcommands(&log);
        assert_eq!(
            counts.total, 2,
            "stash_file_diff({source:?}) should use 2 subprocesses (reusing worktree paths), got {counts:?}\n{log}"
        );
        assert_eq!(counts.cat_file, 1);
        assert_eq!(counts.hash_object, 0);
    }

    // 不含未跟踪文件的 Stash：stash_detail 只需 4 次子进程（复用工作树路径校验），且请求 Untracked 差异返回明确错误。
    fs::write(repo.join("second.txt"), "v2\n").unwrap();
    service
        .create_stash(
            &wt,
            CreateStashRequest {
                message: Some("tracked-only".to_owned()),
                include_untracked: false,
            },
        )
        .expect("create tracked-only stash");
    let tracked_only = service.list_stashes(&wt).expect("list").remove(0);
    fs::write(&log_file, b"").unwrap();
    service
        .stash_detail(&wt, &tracked_only.commit_id)
        .expect("tracked-only detail");
    let log = fs::read_to_string(&log_file).expect("read tracked-only log");
    let counts = count_subcommands(&log);
    assert_eq!(
        counts.total, 4,
        "stash_detail without ^3 should use 4 subprocesses (reusing worktree paths), got {counts:?}\n{log}"
    );
    assert_eq!(counts.hash_object, 0);

    let missing_parent = service
        .stash_file_diff(
            &wt,
            &tracked_only.commit_id,
            "extra.txt",
            None,
            StashFileSource::Untracked,
            false,
        )
        .expect_err("missing ^3 must fail");
    assert_eq!(missing_parent.kind(), ErrorKind::InvalidRequest);
    assert_eq!(missing_parent.reason(), "该暂存记录不包含未跟踪文件");

    let missing_commit = service
        .stash_detail(&wt, &"1".repeat(40))
        .expect_err("missing commit must fail");
    assert_eq!(missing_commit.kind(), ErrorKind::InvalidRequest);
    assert_eq!(missing_commit.reason(), "指定的提交不存在或无法读取");
}

#[derive(Debug, Default)]
struct SpawnCounts {
    total: usize,
    cat_file: usize,
    diff: usize,
    hash_object: usize,
}

fn count_subcommands(log: &str) -> SpawnCounts {
    let mut counts = SpawnCounts::default();
    for line in log.lines() {
        if line.trim().is_empty() {
            continue;
        }
        counts.total += 1;
        match git_subcommand(line) {
            "cat-file" => counts.cat_file += 1,
            "diff" => counts.diff += 1,
            "hash-object" => counts.hash_object += 1,
            _ => {}
        }
    }
    counts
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
