use nsh_core::prelude::*;
use yug_git_core::CommitSelection;

use crate::model::commit::PreviewResult;
use crate::model::receipt::CommitOutcome;

use super::{GitClient, run_blocking};

pub(super) async fn preview_commit(
    this: Instance<GitClient>,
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

pub(super) async fn commit(this: Instance<GitClient>, id: String, token: String) -> CommitOutcome {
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
