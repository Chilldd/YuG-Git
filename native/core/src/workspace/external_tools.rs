use std::{path::{Path, PathBuf}, process::{Command, Stdio}};
use crate::{error::{CoreError, ErrorKind}, git::{worktree, GitCli}, paths::{canonicalize_existing, path_is_within, same_path, validate_git_relative_path}};

const OP: &str = "打开外部工具";
fn invalid(reason: impl Into<String>) -> CoreError {
    CoreError::new(ErrorKind::InvalidRequest, OP, "外部工具", reason, "检查本机工具设置和工作树路径")
}

#[allow(clippy::too_many_arguments)]
pub(super) fn launch(git: &GitCli, root: &Path, target_root: Option<&str>, relative: Option<&str>, program: &str, kind: &str, line: Option<u32>) -> Result<(), CoreError> {
    let current = worktree::validate_and_resolve_paths(git, root, OP)?;
    let target = if let Some(raw) = target_root {
        let target = worktree::validate_and_resolve_paths(git, Path::new(raw), OP)?;
        if !same_path(&current.git_common_dir, &target.git_common_dir) {
            return Err(invalid("目标不属于当前仓库的工作树"));
        }
        target
    } else { current };
    let file = if let Some(path) = relative {
        validate_git_relative_path(path).map_err(|_| invalid("文件路径无效"))?;
        if path.split('/').any(|p| p.eq_ignore_ascii_case(".git")) { return Err(invalid("不能打开 Git 元数据")); }
        let file = canonicalize_existing(&target.root.join(path)).map_err(|_| invalid("文件不存在或无法访问"))?;
        if !file.is_file() || !path_is_within(&target.root, &file) || path_is_within(&target.git_dir, &file) || path_is_within(&target.git_common_dir, &file) {
            return Err(invalid("目标不是工作树内的普通文件"));
        }
        Some(file)
    } else { None };
    if !matches!(kind, "terminal" | "vscode" | "rider" | "generic") { return Err(invalid("未知工具类型")); }
    if kind == "terminal" && file.is_some() { return Err(invalid("终端只接受工作树目录")); }
    let exe = if program.is_empty() && kind == "terminal" {
        #[cfg(windows)]
        { PathBuf::from(std::env::var_os("SystemRoot").ok_or_else(|| invalid("无法定位系统目录"))?).join("System32/WindowsPowerShell/v1.0/powershell.exe") }
        #[cfg(not(windows))]
        { return Err(invalid("请在设置中指定终端可执行文件")); }
    } else { PathBuf::from(program) };
    if !exe.is_absolute() || !exe.is_file() { return Err(invalid("请指定已安装工具的绝对可执行文件路径")); }
    #[cfg(windows)]
    if !exe.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("exe")) { return Err(invalid("Windows 仅支持 .exe 文件")); }
    let mut command = Command::new(&exe);
    command.current_dir(&target.root);
    let line = line.filter(|n| *n > 0);
    if kind == "terminal" {
        if exe.file_name().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("wt.exe")) {
            command.arg("-d").arg(&target.root);
        } else if program.is_empty() { command.args(["-NoLogo", "-NoProfile"]); }
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; command.creation_flags(0x10); }
    } else {
        let destination = file.as_ref().unwrap_or(&target.root);
        match (kind, line, file.is_some()) {
            ("vscode", Some(n), true) => { command.arg("--goto").arg(format!("{}:{n}", destination.display())); },
            ("rider", Some(n), true) => { command.arg("--line").arg(n.to_string()).arg(destination); },
            _ => { command.arg(destination); }
        }
    }
    // 编辑器无需继承应用的标准流；终端需要保留交互输入与输出。
    if kind != "terminal" {
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    }
    let mut child = command.spawn().map_err(|e| invalid(format!("无法启动工具：{e}")))?;
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}
