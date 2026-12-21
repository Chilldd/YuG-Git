use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

use yug_git_core::{
    CommitRefresh, CommitRequest, CommitSelection, CommitVerification, CoreError, ErrorKind,
    GitCli, HistoryRequest, WorkspaceService,
};

const REPOSITORY_ENV_VARS: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
];

enum ExampleError {
    Core(CoreError),
    Message(String),
}

impl fmt::Display for ExampleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Core(error) => write!(formatter, "{error}"),
            Self::Message(message) => formatter.write_str(message),
        }
    }
}

impl From<CoreError> for ExampleError {
    fn from(error: CoreError) -> Self {
        Self::Core(error)
    }
}

impl ExampleError {
    fn message(message: impl Into<String>) -> Self {
        Self::Message(message.into())
    }
}

fn main() {
    if std::env::args_os().len() > 1 {
        eprintln!("用法：cargo run --example commit_flow");
        eprintln!("示例不接受外部目标，只在自己的临时目录中创建并清理测试仓库。");
        std::process::exit(2);
    }
    let workspace = match TempWorkspace::create() {
        Ok(workspace) => workspace,
        Err(error) => fail(&error),
    };
    if let Err(error) = run(&workspace) {
        eprintln!("示例失败：{error}");
        if let ExampleError::Core(error) = &error {
            if let Some(diagnostics) = error.diagnostics() {
                eprintln!("Git 诊断：{diagnostics}");
            }
            if !error.affected_paths().is_empty() {
                eprintln!("相关路径：{}", error.affected_paths().join("、"));
            }
        }
        std::process::exit(1);
    }
    println!("示例完成，临时仓库已清理。");
}

fn run(workspace: &TempWorkspace) -> Result<(), ExampleError> {
    let repo = workspace.path("repo");
    fs::create_dir(&repo).map_err(|error| io_error("创建临时仓库目录", &repo, error))?;
    workspace.assert_inside_temp(&repo)?;
    workspace.run_git(&repo, &["init", "-b", "main"], None)?;
    workspace.assert_git_root(&repo, &repo)?;
    workspace.run_git(&repo, &["config", "user.name", "示例用户"], Some(&repo))?;
    workspace.run_git(
        &repo,
        &["config", "user.email", "example@example.com"],
        Some(&repo),
    )?;
    workspace.run_git(&repo, &["config", "commit.gpgsign", "false"], Some(&repo))?;
    workspace.run_git(&repo, &["config", "core.autocrlf", "false"], Some(&repo))?;
    let hooks = workspace.path("empty-hooks");
    let hooks_arg = hooks.to_string_lossy().replace('\\', "/");
    workspace.run_git(
        &repo,
        &["config", "core.hooksPath", &hooks_arg],
        Some(&repo),
    )?;

    let settings = workspace.path("appdata").join("settings.json");
    let git = workspace.git_cli();
    let mut service = WorkspaceService::with_git(&settings, git)?;
    println!("Git 版本：{}", service.git_version()?);
    let worktree = service.open_folder(&repo)?;
    println!(
        "打开工作树：{}（{}）",
        worktree.root().display(),
        worktree.id()
    );
    println!(
        "打开时工作区干净：{}",
        service.overview(&worktree)?.is_clean()
    );

    for (relative, content) in [
        ("README.txt", "根目录文件\n"),
        ("目录/中文 文件.txt", "中文内容\n"),
        ("A.txt", "A1\n"),
        ("B.txt", "B1\n"),
    ] {
        let path = repo.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| io_error("创建工作目录", parent, error))?;
        }
        fs::write(&path, content).map_err(|error| io_error("写入示例文件", &path, error))?;
    }
    workspace.assert_git_root(&repo, &repo)?;
    let first_preview = service.preview_commit(
        &worktree,
        CommitSelection {
            message: "首次提交：初始化示例仓库\n\n包含中文路径和多行说明".to_owned(),
            paths: vec![
                "README.txt".to_owned(),
                "目录/中文 文件.txt".to_owned(),
                "A.txt".to_owned(),
                "B.txt".to_owned(),
            ],
            amend: false,
        },
    )?;
    println!(
        "首次提交预览：分支 {}，尚无提交，选中 {} 项",
        first_preview.branch,
        first_preview.files.len()
    );
    for file in &first_preview.files {
        let endpoint = &file.paths[0];
        println!(
            "  {:?} {} -> 工作区摘要 {}",
            endpoint.action,
            endpoint.path,
            endpoint
                .worktree
                .as_ref()
                .map(|entry| entry.object_id.as_str())
                .unwrap_or("(路径缺失)")
        );
    }
    workspace.assert_git_root(&repo, &repo)?;
    let first_result = service.commit(&worktree, CommitRequest::new(first_preview))?;
    require_matched(&first_result.committed.verification)?;
    println!("首次提交成功：{}", first_result.commit_id());

    fs::write(repo.join("A.txt"), "A2 staged\n")
        .map_err(|error| io_error("写入 A", &repo, error))?;
    workspace.run_git(&repo, &["add", "--", "A.txt"], Some(&repo))?;
    fs::write(repo.join("B.txt"), "B2 selected\n")
        .map_err(|error| io_error("写入 B", &repo, error))?;
    fs::write(repo.join("C 新文件.txt"), "C selected\n")
        .map_err(|error| io_error("写入 C", &repo, error))?;

    let overview = service.overview(&worktree)?;
    println!("提交前状态：");
    for file in &overview.files {
        println!(
            "  {} {:?} 可提交={}",
            file.path,
            file.state,
            file.is_committable()
        );
    }
    workspace.assert_git_root(&repo, &repo)?;
    let selected_preview = service.preview_commit(
        &worktree,
        CommitSelection {
            message: "只提交选中的 B 和 C\n\n保留 A 的暂存内容".to_owned(),
            paths: vec!["B.txt".to_owned(), "C 新文件.txt".to_owned()],
            amend: false,
        },
    )?;
    workspace.assert_git_root(&repo, &repo)?;
    let selected_result = service.commit(&worktree, CommitRequest::new(selected_preview))?;
    require_matched(&selected_result.committed.verification)?;
    let refreshed = match &selected_result.refresh {
        CommitRefresh::Refreshed(overview) => Some(overview),
        CommitRefresh::Failed(error) => {
            println!("提交成功但刷新失败：{}", error.reason());
            None
        }
    };
    println!(
        "选中提交成功：{}，提交后仅剩待处理文件：{}",
        selected_result.commit_id(),
        refreshed
            .map(|overview| overview
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>()
                .join("、"))
            .unwrap_or_default()
    );

    let history = service.history(
        &worktree,
        HistoryRequest {
            start_commit: None,
            scope: yug_git_core::HistoryScope::CurrentHead,
            query: None,
            offset: 0,
            limit: 10,
        },
    )?;
    println!("历史复核：共 {} 条", history.commits.len());
    for commit in history.commits.iter().take(2) {
        println!(
            "  {} 父提交={} 说明={}",
            commit.id,
            if commit.parent_ids.is_empty() {
                "(无)".to_owned()
            } else {
                commit.parent_ids.join(",")
            },
            commit.message.replace('\n', " / ")
        );
    }
    let detail = service.commit_detail(&worktree, selected_result.commit_id(), None)?;
    println!(
        "最新提交改动：{}",
        detail
            .files
            .iter()
            .map(|file| format!("{:?} {}", file.status, file.path))
            .collect::<Vec<_>>()
            .join("；")
    );

    fs::write(repo.join("B.txt"), "B3 preview\n")
        .map_err(|error| io_error("写入 B 预览", &repo, error))?;
    let stale_preview = service.preview_commit(
        &worktree,
        CommitSelection {
            message: "演示过期预览".to_owned(),
            paths: vec!["B.txt".to_owned()],
            amend: false,
        },
    )?;
    fs::write(repo.join("B.txt"), "B4 external edit\n")
        .map_err(|error| io_error("外部改写 B", &repo, error))?;
    let stale_error = match service.commit(&worktree, CommitRequest::new(stale_preview)) {
        Ok(_) => return Err(ExampleError::message("过期预览不应提交成功")),
        Err(error) => error,
    };
    if stale_error.kind() != ErrorKind::VersionChanged {
        return Err(ExampleError::message("过期预览错误类型不符合预期"));
    }
    println!(
        "过期预览被拒绝：{}；受影响路径：{}",
        stale_error.reason(),
        stale_error.affected_paths().join("、")
    );
    let preview = service.preview_commit(
        &worktree,
        CommitSelection {
            message: "重新确认后提交 B".to_owned(),
            paths: vec!["B.txt".to_owned()],
            amend: false,
        },
    )?;
    workspace.assert_git_root(&repo, &repo)?;
    let result = service.commit(&worktree, CommitRequest::new(preview))?;
    require_matched(&result.committed.verification)?;
    println!("重新确认后提交成功：{}", result.commit_id());
    Ok(())
}

fn require_matched(verification: &CommitVerification) -> Result<(), ExampleError> {
    if verification.is_matched() {
        Ok(())
    } else {
        Err(ExampleError::message(format!(
            "提交树核对结果与预览不一致：{verification:?}"
        )))
    }
}

fn fail(message: &ExampleError) -> ! {
    eprintln!("{message}");
    std::process::exit(1);
}

struct TempWorkspace {
    root: PathBuf,
    temp_base: PathBuf,
    envs: Vec<(OsString, OsString)>,
}

impl TempWorkspace {
    fn create() -> Result<Self, ExampleError> {
        let temp_base =
            strip_verbatim_prefix(std::env::temp_dir().canonicalize().map_err(|error| {
                ExampleError::message(format!("无法定位系统临时目录：{error}"))
            })?);
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| ExampleError::message(format!("无法生成临时目录名：{error}")))?
            .as_nanos();
        let created_root = std::env::temp_dir().join(format!(
            "yug-git-commit-example-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&created_root)
            .map_err(|error| ExampleError::message(format!("无法创建临时目录：{error}")))?;
        let canonical = strip_verbatim_prefix(
            created_root
                .canonicalize()
                .map_err(|error| ExampleError::message(format!("无法规范化临时目录：{error}")))?,
        );
        if !canonical.starts_with(&temp_base)
            || !canonical
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("yug-git-commit-example-"))
        {
            return Err(ExampleError::message(
                "临时目录不在系统临时目录内，终止执行",
            ));
        }
        let home = canonical.join("home");
        for directory in [
            home.clone(),
            canonical.join("empty-hooks"),
            canonical.join("appdata"),
        ] {
            fs::create_dir_all(&directory)
                .map_err(|error| ExampleError::message(format!("创建隔离目录失败：{error}")))?;
        }
        let global = canonical.join("global.gitconfig");
        let system = canonical.join("system.gitconfig");
        fs::write(&global, b"")
            .map_err(|error| ExampleError::message(format!("创建空配置失败：{error}")))?;
        fs::write(&system, b"")
            .map_err(|error| ExampleError::message(format!("创建空配置失败：{error}")))?;
        let envs = vec![
            (OsString::from("GIT_CONFIG_GLOBAL"), global.into_os_string()),
            (OsString::from("GIT_CONFIG_SYSTEM"), system.into_os_string()),
            (OsString::from("GIT_CONFIG_NOSYSTEM"), OsString::from("1")),
            (OsString::from("GIT_CONFIG_COUNT"), OsString::from("0")),
            (OsString::from("GIT_ATTR_NOSYSTEM"), OsString::from("1")),
            (OsString::from("HOME"), home.clone().into_os_string()),
            (OsString::from("USERPROFILE"), home.clone().into_os_string()),
            (
                OsString::from("XDG_CONFIG_HOME"),
                home.join(".config").into_os_string(),
            ),
            (OsString::from("GIT_TERMINAL_PROMPT"), OsString::from("0")),
        ];
        Ok(Self {
            root: canonical,
            temp_base,
            envs,
        })
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.root.join(relative)
    }

    fn git_cli(&self) -> GitCli {
        let mut cli = GitCli::new();
        for (key, value) in &self.envs {
            cli = cli.with_env(key.clone(), value.clone());
        }
        cli
    }

    fn assert_inside_temp(&self, path: &Path) -> Result<PathBuf, ExampleError> {
        let canonical = path
            .canonicalize()
            .map(strip_verbatim_prefix)
            .map_err(|error| io_error("解析临时路径", path, error))?;
        if !canonical.starts_with(&self.temp_base) || !canonical.starts_with(&self.root) {
            return Err(ExampleError::message(
                "路径不在本次临时目录内，拒绝执行 Git 操作",
            ));
        }
        Ok(canonical)
    }

    fn assert_git_root(&self, cwd: &Path, expected: &Path) -> Result<(), ExampleError> {
        let canonical_cwd = self.assert_inside_temp(cwd)?;
        let output = self.git_output(&canonical_cwd, &["rev-parse", "--show-toplevel"]);
        if !output.status.success() {
            return Err(ExampleError::message("无法确认临时仓库的 Git 根目录"));
        }
        let root_text = String::from_utf8(output.stdout)
            .map_err(|_| ExampleError::message("Git 根目录输出不是有效的 UTF-8"))?;
        let root_path = Path::new(root_text.trim());
        let root = root_path
            .canonicalize()
            .map(strip_verbatim_prefix)
            .map_err(|error| io_error("解析 Git 根目录", root_path, error))?;
        let expected_root = self.assert_inside_temp(expected)?;
        if root != expected_root || !root.starts_with(&self.root) {
            return Err(ExampleError::message(
                "Git 根目录与本次临时仓库不一致，拒绝写入",
            ));
        }
        Ok(())
    }

    fn run_git(
        &self,
        cwd: &Path,
        args: &[&str],
        expected_root: Option<&Path>,
    ) -> Result<Output, ExampleError> {
        if let Some(expected) = expected_root {
            self.assert_git_root(cwd, expected)?;
        } else {
            self.assert_inside_temp(cwd)?;
        }
        let output = self.git_output(cwd, args);
        if !output.status.success() {
            return Err(ExampleError::message(format!(
                "Git 示例初始化命令失败：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(output)
    }

    fn git_output(&self, cwd: &Path, args: &[&str]) -> Output {
        let mut command = Command::new("git");
        command.current_dir(cwd).args(args);
        for name in REPOSITORY_ENV_VARS {
            command.env_remove(name);
        }
        for (key, value) in &self.envs {
            command.env(key, value);
        }
        command.output().expect("spawn git for temp example")
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        if let Ok(canonical) = self.root.canonicalize().map(strip_verbatim_prefix) {
            if canonical.starts_with(&self.temp_base)
                && canonical
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("yug-git-commit-example-"))
            {
                let _ = fs::remove_dir_all(canonical);
            }
        }
    }
}

fn io_error(operation: &str, path: &Path, error: std::io::Error) -> ExampleError {
    ExampleError::message(format!("{operation}失败（{}）：{error}", path.display()))
}

fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        const PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        if wide.starts_with(&PREFIX) {
            return PathBuf::from(OsString::from_wide(&wide[PREFIX.len()..]));
        }
        path
    }
    #[cfg(not(windows))]
    {
        path
    }
}
