//! TypeScript 可见的本机 Git 客户端：异步方法只做参数转换和后台调度。

use crate::model::BridgeResult;
use crate::model::branch::{DeleteBranchOutcome, MergeBranchOutcome, SwitchBranchOutcome};
use crate::model::commit::{DraftResult, PreviewResult, PreviewSlot};
use crate::model::discard::DiscardOutcome;
use crate::model::receipt::CommitOutcome;
use crate::model::remote::{FetchOutcome, PullOutcome, PushOutcome};
use crate::model::{Comparison, DetailResult, DiffResult, PageResult};
use std::sync::Arc;
use yug_git_core::HistoryRequest;
use yug_git_core::{CommitDraft, CommitSelection};

use nsh_core::prelude::*;
use yug_git_core::GitCli;

use crate::bridge::{BridgeState, SharedBridge};
use crate::model::{
    GitError, GitErrorKind, GitVersionResult, InitializeResult, OperationResult, OverviewResult,
    PickFolderResult, RepositoriesResult, WatchEventDto, WatchModeDto, WatchStartResult,
    WorktreeResult, folder_dialog, single_folder,
};
use crate::watch_slot::{CoalescedEventChannel, WatchSlot, drop_watcher_async};

async fn run_blocking<T: Send + 'static>(
    operation: &'static str,
    target: String,
    work: impl FnOnce() -> BridgeResult<T> + Send + 'static,
) -> BridgeResult<T> {
    match blocking(work).await {
        Ok(result) => result,
        Err(error) => Err(GitError::internal(
            operation,
            target,
            format!("后台任务未完成：{error}"),
        )),
    }
}

/// 本机 Git 客户端，持有共享的设置服务、已打开工作树和单槽位文件监听器。
#[class]
pub struct GitClient {
    shared: SharedBridge,
    preview: PreviewSlot,
    watch: WatchSlot,
}

#[class]
impl GitClient {
    /// 创建尚未初始化的本机 Git 客户端。
    pub fn new() -> Self {
        Self {
            preview: PreviewSlot::default(),
            watch: WatchSlot::default(),
            shared: Arc::new(BridgeState::new(GitCli::new())),
        }
    }

    /// 从应用数据目录加载本机设置并初始化共享服务。
    pub async fn initialize(this: Instance<Self>) -> InitializeResult {
        let shared = this.with(|client| client.shared.clone());
        let data_dir = data_dir();
        let git = GitCli::new();
        InitializeResult::from_result(
            run_blocking(
                "初始化本机设置",
                "应用数据目录".to_owned(),
                move || shared.initialize(data_dir, git),
            )
            .await,
        )
    }

    /// 读取本机 Git 版本，不依赖设置文件是否初始化。
    pub async fn git_version(this: Instance<Self>) -> GitVersionResult {
        let shared = this.with(|client| client.shared.clone());
        GitVersionResult::from_result(
            run_blocking("读取 Git 版本", "Git 服务".to_owned(), move || {
                shared.git_version()
            })
            .await,
        )
    }

    /// 读取仓库列表，置顶项在前，其余按最近打开顺序排列。
    pub async fn repositories(this: Instance<Self>) -> RepositoriesResult {
        let shared = this.with(|client| client.shared.clone());
        RepositoriesResult::from_result(
            run_blocking("读取仓库列表", "Git 服务".to_owned(), move || {
                shared.repositories()
            })
            .await,
        )
    }

    /// 从目录或任意子目录打开本地工作树。
    pub async fn open_folder(this: Instance<Self>, folder: String) -> WorktreeResult {
        let shared = this.with(|client| client.shared.clone());
        let target = folder.clone();
        WorktreeResult::from_result(
            run_blocking("打开工作树", target, move || {
                shared.open_folder(&folder)
            })
            .await,
        )
    }

    /// 切换到仓库列表中的已登记工作树。
    pub async fn activate_repository(this: Instance<Self>, id: String) -> WorktreeResult {
        let shared = this.with(|client| client.shared.clone());
        let target = id.clone();
        WorktreeResult::from_result(
            run_blocking("切换仓库", target, move || {
                shared.activate_repository(&id)
            })
            .await,
        )
    }

    /// 修改仓库置顶偏好并保存到本机设置。
    pub async fn set_pinned(this: Instance<Self>, id: String, pinned: bool) -> OperationResult {
        let shared = this.with(|client| client.shared.clone());
        let target = id.clone();
        OperationResult::from_result(
            run_blocking("更新仓库置顶", target, move || {
                shared.set_pinned(&id, pinned)
            })
            .await,
        )
    }

    /// 从仓库列表移除工作树并清理草稿，不删除磁盘文件。
    pub async fn remove_repository(this: Instance<Self>, id: String) -> OperationResult {
        let (shared, watcher) = this.with_mut(|client| {
            let watcher = client.watch.stop_if_matching(&id);
            (client.shared.clone(), watcher)
        });
        let target = id.clone();
        OperationResult::from_result(
            run_blocking("从列表移除仓库", target, move || {
                drop(watcher);
                shared.remove_repository(&id)
            })
            .await,
        )
    }

    /// 将失效或已移动的仓库条目重新绑定到新的工作树目录。
    pub async fn relocate_repository(
        this: Instance<Self>,
        id: String,
        folder: String,
    ) -> WorktreeResult {
        let (shared, watcher) = this.with_mut(|client| {
            let watcher = client.watch.stop_if_matching(&id);
            (client.shared.clone(), watcher)
        });
        let target = id.clone();
        WorktreeResult::from_result(
            run_blocking("重新定位仓库", target, move || {
                drop(watcher);
                shared.relocate_repository(&id, &folder)
            })
            .await,
        )
    }

    /// 打开系统单目录选择对话框，返回选中的目录路径；取消时成功且路径为空。
    pub async fn pick_folder(this: Instance<Self>) -> PickFolderResult {
        let _ = this;
        let result = match pick_paths(folder_dialog()).await {
            Ok(paths) => single_folder(paths),
            Err(reason) => Err(GitError::new(
                GitErrorKind::Unknown,
                "选择仓库目录",
                "系统目录选择框",
                reason,
                "确认当前桌面环境支持目录选择后重试",
            )),
        };
        PickFolderResult::from_result(result)
    }

    /// 读取已激活工作树的当前概览，不缓存结果。
    pub async fn overview(this: Instance<Self>, id: String) -> OverviewResult {
        let shared = this.with(|client| client.shared.clone());
        let target = id.clone();
        OverviewResult::from_result(
            run_blocking("刷新工作树概览", target, move || {
                shared.overview(&id)
            })
            .await,
        )
    }

    /// 按工作树、原始文件路径和比较方式读取差异。
    pub async fn file_diff(
        this: Instance<Self>,
        id: String,
        path: String,
        comparison: Comparison,
    ) -> DiffResult {
        let shared = this.with(|client| client.shared.clone());
        DiffResult::from_result(
            run_blocking("读取文件差异", path.clone(), move || {
                shared.with_tree(&id, "读取文件差异", |service, tree| {
                    service
                        .file_diff(tree, &path, comparison.into())
                        .map(|d| d.content)
                })
            })
            .await,
        )
    }

    /// 从固定起点分页读取提交。
    pub async fn history(
        this: Instance<Self>,
        id: String,
        start_commit: Option<String>,
        offset: usize,
        limit: usize,
    ) -> PageResult {
        let shared = this.with(|client| client.shared.clone());
        run_blocking("读取历史", id.clone(), move || {
            shared.with_tree(&id, "读取历史", |service, tree| {
                service.history(
                    tree,
                    HistoryRequest {
                        start_commit,
                        offset,
                        limit,
                    },
                )
            })
        })
        .await
        .into()
    }
    /// 读取提交和默认基准下的改动清单。
    pub async fn commit_detail(this: Instance<Self>, id: String, commit: String) -> DetailResult {
        let shared = this.with(|client| client.shared.clone());
        run_blocking("读取提交详情", commit.clone(), move || {
            shared.with_tree(&id, "读取提交详情", |service, tree| {
                service.commit_detail(tree, &commit)
            })
        })
        .await
        .into()
    }
    /// 读取详情所选基准下的文件补丁。
    pub async fn commit_file_diff(
        this: Instance<Self>,
        id: String,
        commit: String,
        parent: Option<String>,
        path: String,
    ) -> DiffResult {
        let shared = this.with(|client| client.shared.clone());
        DiffResult::from_result(
            run_blocking("读取历史差异", path.clone(), move || {
                shared.with_tree(&id, "读取历史差异", |service, tree| {
                    service
                        .commit_file_diff(tree, &commit, parent.as_deref(), &path)
                        .map(|d| d.content)
                })
            })
            .await,
        )
    }

    /// 恢复工作树上次保存的提交说明和选择。
    pub async fn load_draft(this: Instance<Self>, id: String) -> DraftResult {
        let shared = this.with(|c| c.shared.clone());
        run_blocking("恢复提交草稿", id.clone(), move || {
            shared.with_tree(&id, "恢复提交草稿", |s, t| Ok(s.load_draft(t)))
        })
        .await
        .into()
    }
    /// 保存当前工作树的草稿，空选择也会保留。
    pub async fn save_draft(
        this: Instance<Self>,
        id: String,
        message: String,
        paths: Vec<String>,
    ) -> OperationResult {
        let shared = this.with(|c| c.shared.clone());
        OperationResult::from_result(
            run_blocking("保存提交草稿", id.clone(), move || {
                shared.update_draft(
                    &id,
                    Some(CommitDraft {
                        message,
                        selected_paths: paths,
                    }),
                )
            })
            .await,
        )
    }
    /// 清除指定工作树的草稿。
    pub async fn clear_draft(this: Instance<Self>, id: String) -> OperationResult {
        let shared = this.with(|c| c.shared.clone());
        OperationResult::from_result(
            run_blocking("清除提交草稿", id.clone(), move || {
                shared.update_draft(&id, None)
            })
            .await,
        )
    }
    /// 使已生成和读取中的提交预览失效。
    pub fn cancel_preview(&mut self) {
        self.preview.invalidate();
    }
    /// 保留不可变快照，仅返回预览清单和本次确认标识。
    pub async fn preview_commit(
        this: Instance<Self>,
        id: String,
        message: String,
        paths: Vec<String>,
        amend: Option<bool>,
    ) -> PreviewResult {
        let amend = amend.unwrap_or(false);
        let (shared, generation) = this.with_mut(|c| (c.shared.clone(), c.preview.invalidate()));
        let result = run_blocking("预览提交", id.clone(), move || {
            shared.with_tree(&id, "预览提交", |s, t| {
                s.preview_commit(
                    t,
                    CommitSelection {
                        message,
                        paths,
                        amend,
                    },
                )
            })
        })
        .await;
        this.with_mut(|c| c.preview.finish(generation, result))
    }

    /// 先消费当前窗口的预览，再进入后台执行，重复确认不会再次写入。
    pub async fn commit(this: Instance<Self>, id: String, token: String) -> CommitOutcome {
        let (shared, request) = this.with_mut(|c| (c.shared.clone(), c.preview.take(&id, &token)));
        let request = match request {
            Ok(r) => r,
            Err(e) => return Err(e).into(),
        };
        run_blocking("提交", id.clone(), move || {
            shared.with_tree(&id, "提交", |s, t| s.commit(t, request))
        })
        .await
        .into()
    }

    /// 撤销单个文件在暂存区与工作区的全部未提交改动，同时使既有提交预览失效。
    pub async fn discard_file(this: Instance<Self>, id: String, path: String) -> DiscardOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = path.clone();
        run_blocking("撤销文件改动", target, move || {
            shared.discard_file(&id, &path)
        })
        .await
        .into()
    }

    /// 仅快进拉取当前分支上游更新，同时使既有提交预览失效。
    pub async fn pull(this: Instance<Self>, id: String) -> PullOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = id.clone();
        run_blocking("拉取更新", target, move || shared.pull(&id))
            .await
            .into()
    }

    /// 推送当前分支；无上游时按约定远端自动发布，同时使既有提交预览失效。
    pub async fn push(this: Instance<Self>, id: String) -> PushOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = id.clone();
        run_blocking("推送提交", target, move || shared.push(&id))
            .await
            .into()
    }

    /// 获取远端最新引用并重新读取工作树概览，同时使既有提交预览失效。
    pub async fn fetch(this: Instance<Self>, id: String) -> FetchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = id.clone();
        run_blocking("获取远端状态", target, move || shared.fetch(&id))
            .await
            .into()
    }

    /// 切换到指定本地分支，同时使既有提交预览失效。
    pub async fn switch_branch(
        this: Instance<Self>,
        id: String,
        branch: String,
    ) -> SwitchBranchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = branch.clone();
        run_blocking("切换分支", target, move || {
            shared.switch_branch(&id, &branch)
        })
        .await
        .into()
    }

    /// 基于当前提交新建并切换本地分支，同时使既有提交预览失效。
    pub async fn create_branch(
        this: Instance<Self>,
        id: String,
        name: String,
    ) -> SwitchBranchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = name.clone();
        run_blocking("新建分支", target, move || {
            shared.create_branch(&id, &name)
        })
        .await
        .into()
    }

    /// 将指定本地分支合入当前分支，同时使既有提交预览失效。
    pub async fn merge_branch(
        this: Instance<Self>,
        id: String,
        branch: String,
    ) -> MergeBranchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = branch.clone();
        run_blocking("合并分支", target, move || {
            shared.merge_branch(&id, &branch)
        })
        .await
        .into()
    }

    /// 不切分支仅快进更新目标分支后再合入当前分支，同时使既有提交预览失效。
    pub async fn update_and_merge_branch(
        this: Instance<Self>,
        id: String,
        branch: String,
    ) -> MergeBranchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = branch.clone();
        run_blocking("更新并合入分支", target, move || {
            shared.update_and_merge_branch(&id, &branch)
        })
        .await
        .into()
    }

    /// 删除指定非当前本地分支，同时使既有提交预览失效。
    pub async fn delete_branch(
        this: Instance<Self>,
        id: String,
        branch: String,
        force: bool,
    ) -> DeleteBranchOutcome {
        let shared = this.with_mut(|c| {
            c.preview.invalidate();
            c.shared.clone()
        });
        let target = branch.clone();
        run_blocking("删除分支", target, move || {
            shared.delete_branch(&id, &branch, force)
        })
        .await
        .into()
    }

    /// 为指定工作树启动文件系统实时监听；启动前先停止旧监听，并按代际防竞态安装。
    pub async fn start_watch(
        this: Instance<Self>,
        id: String,
        mode: WatchModeDto,
        #[args(event)] listener: Callback<WatchEventDto>,
    ) -> WatchStartResult {
        let (shared, generation, old_watcher) = this.with_mut(|c| {
            let (generation, old_watcher) = c.watch.begin_start();
            (c.shared.clone(), generation, old_watcher)
        });
        if let Some(old) = old_watcher {
            drop_watcher_async(old);
        }

        let channel = CoalescedEventChannel::new();
        let send_channel = Arc::clone(&channel);
        let target = id.clone();
        let id_for_watch = id.clone();
        let core_mode = mode.into();

        let started = run_blocking("启动文件系统监听", target, move || {
            shared.watch_worktree(&id_for_watch, core_mode, move |event| {
                send_channel.send(event);
            })
        })
        .await;

        let watcher = match started {
            Ok(watcher) => watcher,
            Err(error) => {
                channel.close();
                return WatchStartResult::from_result(Err(error));
            }
        };

        let stale = this.with_mut(|c| c.watch.install(generation, id, watcher, channel, listener));
        if let Some(stale_watcher) = stale {
            drop_watcher_async(stale_watcher);
        }
        WatchStartResult::from_result(Ok(()))
    }

    /// 同步切换当前工作树监听的调度档位，不重建底层 OS 监听器。
    pub fn set_watch_mode(&mut self, id: String, mode: WatchModeDto) {
        self.watch.set_mode(&id, mode.into());
    }

    /// 同步停止当前监听并移交后台释放 OS 句柄，绝不阻塞引擎线程。
    pub fn stop_watch(&mut self) {
        if let Some(watcher) = self.watch.stop_detach() {
            drop_watcher_async(watcher);
        }
    }

    /// 停止当前监听并在后台线程等待 OS 目录句柄彻底释放（用于移除或重定位仓库前）。
    pub async fn stop_watch_and_wait(this: Instance<Self>) {
        let old = this.with_mut(|c| c.watch.stop_detach());
        if let Some(watcher) = old {
            let _ = blocking(move || drop(watcher)).await;
        }
    }
}
