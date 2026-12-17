use std::ffi::{OsStr, OsString};
use std::fmt;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// 这些环境变量会把 Git 指向调用方进程当前的仓库，必须移除，
/// 保证每次调用只使用显式指定的工作目录。
const REPOSITORY_ENV_VARS: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
];

/// 本机 Git CLI 执行器配置。
///
/// 执行器只负责程序、参数、标准输入输出和退出状态，不解析 Git 业务输出。
#[derive(Debug, Clone)]
pub struct GitCli {
    program: OsString,
    env: Vec<(OsString, OsString)>,
}

impl Default for GitCli {
    fn default() -> Self {
        Self::new()
    }
}

impl GitCli {
    /// 使用 PATH 中的 `git`。
    pub fn new() -> Self {
        Self {
            program: OsString::from("git"),
            env: Vec::new(),
        }
    }

    /// 指定 Git 可执行文件，供应用入口定位或测试注入使用，不接收界面输入。
    pub fn with_program(program: impl Into<OsString>) -> Self {
        Self {
            program: program.into(),
            env: Vec::new(),
        }
    }

    /// 为子进程补充环境变量；用于隔离测试配置或保留调用方明确指定的配置。
    pub fn with_env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    pub(crate) fn program_display(&self) -> String {
        self.program.to_string_lossy().into_owned()
    }

    pub(crate) fn run<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        stdin: Option<&[u8]>,
    ) -> Result<CommandOutput, ExecutorError> {
        self.run_with_env(cwd, args, stdin, &[])
    }

    pub(crate) fn run_with_env<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        stdin: Option<&[u8]>,
        extra_env: &[(&str, &str)],
    ) -> Result<CommandOutput, ExecutorError> {
        if !cwd.is_dir() {
            return Err(ExecutorError::WorkingDirectoryUnavailable {
                path: cwd.to_path_buf(),
            });
        }

        let mut command = Command::new(&self.program);
        command
            .current_dir(cwd)
            .args(args)
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for name in REPOSITORY_ENV_VARS {
            command.env_remove(name);
        }
        command.envs(self.env.iter().map(|(key, value)| (key, value)));
        for (key, value) in extra_env {
            command.env(key, value);
        }

        let mut child = command.spawn().map_err(|source| ExecutorError::Spawn {
            program: self.program.clone(),
            source,
        })?;

        let writer = match stdin {
            Some(input) => {
                let mut handle = child
                    .stdin
                    .take()
                    .expect("piped stdin must be available on spawned child");
                let input = input.to_vec();
                Some(std::thread::spawn(move || handle.write_all(&input)))
            }
            None => None,
        };

        let output = child
            .wait_with_output()
            .map_err(|source| ExecutorError::Wait { source })?;
        if let Some(writer) = writer {
            let write_result = writer
                .join()
                .map_err(|_| ExecutorError::StdinWriterPanicked)?;
            if output.status.success() {
                write_result.map_err(|source| ExecutorError::Stdin { source })?;
            }
        }

        Ok(CommandOutput {
            success: output.status.success(),
            exit_code: output.status.code(),
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) struct CommandOutput {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl CommandOutput {
    pub fn exit_description(&self) -> String {
        match self.exit_code {
            Some(code) => format!("退出码 {code}"),
            None => "进程被信号终止".to_owned(),
        }
    }
}

#[derive(Debug)]
pub(crate) enum ExecutorError {
    WorkingDirectoryUnavailable {
        path: PathBuf,
    },
    Spawn {
        program: OsString,
        source: io::Error,
    },
    Stdin {
        source: io::Error,
    },
    Wait {
        source: io::Error,
    },
    StdinWriterPanicked,
}

impl fmt::Display for ExecutorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WorkingDirectoryUnavailable { path } => {
                write!(f, "工作目录不可用：{}", path.display())
            }
            Self::Spawn { program, source } => {
                write!(f, "无法启动 {}：{source}", program.to_string_lossy())
            }
            Self::Stdin { source } => write!(f, "写入标准输入失败：{source}"),
            Self::Wait { source } => write!(f, "等待 Git 进程结束失败：{source}"),
            Self::StdinWriterPanicked => write!(f, "写入标准输入的后台任务异常结束"),
        }
    }
}

impl std::error::Error for ExecutorError {}
