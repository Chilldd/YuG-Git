use std::ffi::{OsStr, OsString};
use std::fmt;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// 限制后台线程捕获的 stderr 最大字节数，避免超长警告占用过多内存，同时继续排空管道防止死锁。
const MAX_CAPTURED_STDERR_BYTES: u64 = 64 * 1024;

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

/// 固定 Git 消息语言为英文，避免非英文 locale 下的本地化输出导致错误分类失效。
/// 不修改 `LC_CTYPE` / `LANG`，保留调用方已有的 UTF-8 路径名处理。
const GIT_MESSAGE_ENV_VARS: &[(&str, &str)] = &[("LC_MESSAGES", "C"), ("LANGUAGE", "C")];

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

    fn build_command<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        piped_stdin: bool,
        extra_env: &[(&str, &str)],
    ) -> Result<Command, ExecutorError> {
        if !cwd.is_dir() {
            return Err(ExecutorError::WorkingDirectoryUnavailable {
                path: cwd.to_path_buf(),
            });
        }

        let mut command = Command::new(&self.program);
        command
            .current_dir(cwd)
            .args(args)
            .stdin(if piped_stdin {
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
        // 放在调用方自定义环境之后，确保宿主或调用方 locale 都不会改变 Git 消息语言。
        command.env_remove("LC_ALL");
        for (key, value) in GIT_MESSAGE_ENV_VARS {
            command.env(key, value);
        }
        Ok(command)
    }

    pub(crate) fn run_with_env<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        stdin: Option<&[u8]>,
        extra_env: &[(&str, &str)],
    ) -> Result<CommandOutput, ExecutorError> {
        let mut command = self.build_command(cwd, args, stdin.is_some(), extra_env)?;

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
            stdout_truncated: false,
        })
    }

    pub(crate) fn run_with_stdout_limit<S: AsRef<OsStr>>(
        &self,
        cwd: &Path,
        args: &[S],
        max_stdout_bytes: usize,
    ) -> Result<CommandOutput, ExecutorError> {
        let mut command = self.build_command(cwd, args, false, &[])?;

        let mut child = command.spawn().map_err(|source| ExecutorError::Spawn {
            program: self.program.clone(),
            source,
        })?;

        let mut stdout = child
            .stdout
            .take()
            .expect("piped stdout must be available on spawned child");
        let mut stderr = child
            .stderr
            .take()
            .expect("piped stderr must be available on spawned child");

        let stderr_reader = std::thread::spawn(move || -> io::Result<Vec<u8>> {
            let mut captured = Vec::new();
            stderr
                .by_ref()
                .take(MAX_CAPTURED_STDERR_BYTES)
                .read_to_end(&mut captured)?;
            let _ = io::copy(&mut stderr, &mut io::sink());
            Ok(captured)
        });

        let read_limit = max_stdout_bytes.saturating_add(1) as u64;
        let mut stdout_buf = Vec::new();
        if let Err(source) = stdout
            .by_ref()
            .take(read_limit)
            .read_to_end(&mut stdout_buf)
        {
            drop(stdout);
            let _ = child.kill();
            let _ = child.wait();
            let _ = stderr_reader.join();
            return Err(ExecutorError::Stdout { source });
        }

        let stdout_truncated = stdout_buf.len() > max_stdout_bytes;
        if stdout_truncated {
            stdout_buf.truncate(max_stdout_bytes);
        }
        drop(stdout);

        if stdout_truncated {
            if let Err(source) = child.kill() {
                if source.kind() != io::ErrorKind::InvalidInput {
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err(ExecutorError::Kill { source });
                }
            }
        }

        let status = match child.wait() {
            Ok(status) => status,
            Err(source) => {
                let _ = stderr_reader.join();
                return Err(ExecutorError::Wait { source });
            }
        };

        let stderr_join = stderr_reader
            .join()
            .map_err(|_| ExecutorError::StderrReaderPanicked)?;
        let stderr_bytes = if stdout_truncated {
            stderr_join.unwrap_or_default()
        } else {
            stderr_join.map_err(|source| ExecutorError::Stderr { source })?
        };

        Ok(CommandOutput {
            success: status.success(),
            exit_code: status.code(),
            stdout: stdout_buf,
            stderr: stderr_bytes,
            stdout_truncated,
        })
    }

    /// 以 NUL (`\0`) 分隔流式读取标准输出记录；使用独立线程排空 stderr 防止管道死锁，
    /// 当回调返回 `ControlFlow::Break(())` 时立即终止子进程并回收句柄。
    pub(crate) fn stream_nul_records<S, F>(
        &self,
        cwd: &Path,
        args: &[S],
        mut on_record: F,
    ) -> Result<StreamCommandOutput, ExecutorError>
    where
        S: AsRef<OsStr>,
        F: FnMut(&[u8]) -> ControlFlow<()>,
    {
        let mut command = self.build_command(cwd, args, false, &[])?;

        let mut child = command.spawn().map_err(|source| ExecutorError::Spawn {
            program: self.program.clone(),
            source,
        })?;

        let stdout = child
            .stdout
            .take()
            .expect("piped stdout must be available on spawned child");
        let mut stderr = child
            .stderr
            .take()
            .expect("piped stderr must be available on spawned child");

        let stderr_reader = std::thread::spawn(move || -> io::Result<Vec<u8>> {
            let mut captured = Vec::new();
            stderr
                .by_ref()
                .take(MAX_CAPTURED_STDERR_BYTES)
                .read_to_end(&mut captured)?;
            let _ = io::copy(&mut stderr, &mut io::sink());
            Ok(captured)
        });

        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        let mut stopped_early = false;

        loop {
            buf.clear();
            match reader.read_until(0, &mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    let record = buf.strip_suffix(&[0]).unwrap_or(&buf);
                    if let ControlFlow::Break(()) = on_record(record) {
                        stopped_early = true;
                        break;
                    }
                }
                Err(source) => {
                    drop(reader);
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err(ExecutorError::Stdout { source });
                }
            }
        }

        drop(reader);

        if stopped_early {
            if let Err(source) = child.kill() {
                if source.kind() != io::ErrorKind::InvalidInput {
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err(ExecutorError::Kill { source });
                }
            }
        }

        let status = match child.wait() {
            Ok(status) => status,
            Err(source) => {
                let _ = stderr_reader.join();
                return Err(ExecutorError::Wait { source });
            }
        };

        let stderr_join = stderr_reader
            .join()
            .map_err(|_| ExecutorError::StderrReaderPanicked)?;
        let stderr_bytes = if stopped_early {
            stderr_join.unwrap_or_default()
        } else {
            stderr_join.map_err(|source| ExecutorError::Stderr { source })?
        };

        Ok(StreamCommandOutput {
            success: status.success(),
            exit_code: status.code(),
            stderr: stderr_bytes,
            stopped_early,
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) struct StreamCommandOutput {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stderr: Vec<u8>,
    pub stopped_early: bool,
}

impl StreamCommandOutput {
    pub fn exit_description(&self) -> String {
        match self.exit_code {
            Some(code) => format!("退出码 {code}"),
            None => "进程被信号终止".to_owned(),
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct CommandOutput {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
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
    Stdout {
        source: io::Error,
    },
    Stderr {
        source: io::Error,
    },
    Kill {
        source: io::Error,
    },
    Wait {
        source: io::Error,
    },
    StdinWriterPanicked,
    StderrReaderPanicked,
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
            Self::Stdout { source } => write!(f, "读取标准输出失败：{source}"),
            Self::Stderr { source } => write!(f, "读取标准错误输出失败：{source}"),
            Self::Kill { source } => write!(f, "终止 Git 进程失败：{source}"),
            Self::Wait { source } => write!(f, "等待 Git 进程结束失败：{source}"),
            Self::StdinWriterPanicked => write!(f, "写入标准输入的后台任务异常结束"),
            Self::StderrReaderPanicked => write!(f, "读取标准错误输出的后台任务异常结束"),
        }
    }
}

impl std::error::Error for ExecutorError {}

#[cfg(all(test, unix))]
mod tests {
    use super::{GitCli, MAX_CAPTURED_STDERR_BYTES};

    #[test]
    fn run_with_stdout_limit_handles_exact_exceeded_and_large_stderr() {
        let dir = std::env::temp_dir();
        let sh = GitCli::with_program("/bin/sh");

        let exact = sh
            .run_with_stdout_limit(&dir, &["-c", "printf '12345'"], 5)
            .expect("exact stdout");
        assert!(exact.success);
        assert!(!exact.stdout_truncated);
        assert_eq!(exact.stdout, b"12345");

        let truncated = sh
            .run_with_stdout_limit(&dir, &["-c", "printf '123456'"], 5)
            .expect("truncated stdout");
        assert!(truncated.stdout_truncated);
        assert_eq!(truncated.stdout, b"12345");

        let infinite = sh
            .run_with_stdout_limit(&dir, &["-c", "yes abcdefghij"], 1024)
            .expect("infinite stream terminated early");
        assert!(infinite.stdout_truncated);
        assert_eq!(infinite.stdout.len(), 1024);

        let noisy_stderr = sh
            .run_with_stdout_limit(
                &dir,
                &[
                    "-c",
                    "dd if=/dev/zero bs=1024 count=128 2>/dev/null | tr '\\0' 'e' >&2; printf 'ok'",
                ],
                16,
            )
            .expect("large stderr drained without deadlock");
        assert!(noisy_stderr.success);
        assert!(!noisy_stderr.stdout_truncated);
        assert_eq!(noisy_stderr.stdout, b"ok");
        assert_eq!(
            noisy_stderr.stderr.len(),
            MAX_CAPTURED_STDERR_BYTES as usize
        );
    }
}

#[cfg(test)]
mod locale_env_tests {
    use std::ffi::{OsStr, OsString};
    use std::process::Command;

    use super::GitCli;

    fn explicit_env(command: &Command, key: &str) -> Option<Option<OsString>> {
        command
            .get_envs()
            .find(|(name, _)| *name == OsStr::new(key))
            .map(|(_, value)| value.map(OsStr::to_os_string))
    }

    #[test]
    fn build_command_fixes_english_messages_and_preserves_utf8_locale() {
        let dir = std::env::temp_dir();
        let cli = GitCli::new()
            .with_env("LC_ALL", "zh_CN.UTF-8")
            .with_env("LC_CTYPE", "zh_CN.UTF-8")
            .with_env("LANG", "zh_CN.UTF-8")
            .with_env("LANGUAGE", "zh_CN")
            .with_env("LC_MESSAGES", "zh_CN.UTF-8");
        let extra_env = [("LC_ALL", "fr_FR.UTF-8"), ("LANGUAGE", "fr")];
        let command = cli
            .build_command(&dir, &["status"], false, &extra_env)
            .expect("build command");

        assert_eq!(explicit_env(&command, "LC_ALL"), Some(None));
        assert_eq!(
            explicit_env(&command, "LC_MESSAGES"),
            Some(Some(OsString::from("C")))
        );
        assert_eq!(
            explicit_env(&command, "LANGUAGE"),
            Some(Some(OsString::from("C")))
        );
        assert_eq!(
            explicit_env(&command, "LC_CTYPE"),
            Some(Some(OsString::from("zh_CN.UTF-8")))
        );
        assert_eq!(
            explicit_env(&command, "LANG"),
            Some(Some(OsString::from("zh_CN.UTF-8")))
        );
    }
}
