use std::ffi::OsString;
use std::fmt;
use std::io;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub(crate) struct StreamCommandOutput {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stderr: Vec<u8>,
    pub stopped_early: bool,
}

impl StreamCommandOutput {
    pub fn exit_description(&self) -> String {
        exit_description(self.exit_code)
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
        exit_description(self.exit_code)
    }
}

fn exit_description(exit_code: Option<i32>) -> String {
    match exit_code {
        Some(code) => format!("退出码 {code}"),
        None => "进程被信号终止".to_owned(),
    }
}

#[derive(Debug)]
pub(crate) enum ExecutorError {
    WorkingDirectoryUnavailable {
        path: PathBuf,
    },
    UnsafeLocalConfig {
        path: PathBuf,
        reason: String,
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
            Self::UnsafeLocalConfig { path, reason } => {
                write!(
                    f,
                    "仓库本地配置未通过安全校验（{}）：{reason}",
                    path.display()
                )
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
