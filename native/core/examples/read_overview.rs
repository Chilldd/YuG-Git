use std::path::PathBuf;

use yug_git_core::{CoreError, Head, WorkspaceService};

fn main() {
    let mut args = std::env::args_os().skip(1);
    let Some(folder) = args.next().map(PathBuf::from) else {
        eprintln!("用法：read_overview <仓库目录> <设置文件路径>");
        std::process::exit(2);
    };
    let Some(settings) = args.next().map(PathBuf::from) else {
        eprintln!("用法：read_overview <仓库目录> <设置文件路径>");
        std::process::exit(2);
    };

    let mut service = match WorkspaceService::open(settings) {
        Ok(service) => service,
        Err(error) => fail(error),
    };
    match service.git_version() {
        Ok(version) => println!("Git: {version}"),
        Err(error) => fail(error),
    }
    let worktree = match service.open_folder(&folder) {
        Ok(worktree) => worktree,
        Err(error) => fail(error),
    };
    let overview = match service.overview(&worktree) {
        Ok(overview) => overview,
        Err(error) => fail(error),
    };

    println!("仓库: {}", worktree.root().display());
    match &overview.head {
        Head::Unborn { branch } => println!("分支: {branch}（尚无提交）"),
        Head::Branch {
            name,
            commit,
            upstream,
        } => {
            println!("分支: {name} @ {commit}");
            match upstream {
                Some(upstream) => {
                    println!("上游: {}（{:?}）", upstream.name, upstream.ahead_behind)
                }
                None => println!("上游: 无"),
            }
        }
        Head::Detached { commit } => println!("HEAD: 分离于 {commit}"),
    }
    if let Some(operation) = overview.operation {
        println!("进行中的操作: {operation:?}");
    }
    println!("工作区干净: {}", overview.is_clean());
    for file in &overview.files {
        println!("{:?} {}", file.state, file.path);
    }
    println!("本地分支数: {}", overview.branches.len());
}

fn fail(error: CoreError) -> ! {
    eprintln!("{}", error);
    if let Some(diagnostics) = error.diagnostics() {
        eprintln!("{diagnostics}");
    }
    std::process::exit(1);
}
