//! 本机 Git 的 NSH 原生桥接层。
//!
//! 只注册业务方法，不接受界面传入的 Git 可执行文件或设置文件路径；
//! 设置文件固定从应用数据目录打开，Git 执行与磁盘操作放在后台线程。

mod bridge;
mod client;
mod model;
#[cfg(test)]
mod test_bridge;
#[cfg(test)]
mod tests;
mod watch_slot;

use nsh_core::prelude::*;

#[native_module("yug-git-native")]
fn native(registry: &mut Registry) {
    registry.class::<client::GitClient>();
}
