use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::settings::RepositoryId;
use crate::write_state::WorktreeWriteState;

use super::model::{WatchConfig, WatchEvent, WatchMode};
use super::paths::{ancestor_dir_candidates, GitSignal};

const MAX_TRACKED_DIR_HITS: usize = 32;
const ACTIVE_WRITE_RECHECK_INTERVAL: Duration = Duration::from_millis(500);

/// 协调线程的下一步决策。
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PollAction {
    Idle,
    Wait(Duration),
    CheckLock,
    Emit(WatchEvent),
}

#[derive(Debug, PartialEq, Eq)]
enum PollDue {
    Idle,
    Degraded,
    WriteActive,
    Consumed,
    Wait(Duration),
    CheckLock,
    Emit,
}

/// 纯内存、O(1) 空间的监听事件防抖与合并状态机（不依赖 OS 线程，可确定性单测）。
pub(crate) struct EventCoalescer {
    worktree_id: RepositoryId,
    config: WatchConfig,
    mode: WatchMode,
    dirty: Option<DirtyBatch>,
    last_emit_at: Option<Instant>,
    dir_hits: HashMap<String, u32>,
    pending_probe: Option<Vec<String>>,
    lock_retries: u8,
    lock_wait_until: Option<Instant>,
}

struct DirtyBatch {
    event: WatchEvent,
    max_seq: u64,
    first_at: Instant,
    last_at: Instant,
}

impl EventCoalescer {
    pub(crate) fn new(worktree_id: RepositoryId, mode: WatchMode, config: WatchConfig) -> Self {
        Self {
            worktree_id,
            config,
            mode,
            dirty: None,
            last_emit_at: None,
            dir_hits: HashMap::new(),
            pending_probe: None,
            lock_retries: 0,
            lock_wait_until: None,
        }
    }

    pub(crate) fn set_mode(&mut self, mode: WatchMode) {
        self.mode = mode;
    }

    pub(crate) fn record_worktree_path(
        &mut self,
        now: Instant,
        seq: u64,
        rel: String,
        is_dir: bool,
    ) {
        if !is_dir && !rel.is_empty() && self.config.enable_ignore_dir_cache {
            self.note_dir_hit(&rel);
        }
        let batch = self.ensure_dirty(now, seq);
        batch.event.worktree_changed = true;
        if is_dir || rel.is_empty() {
            batch.event.has_dir_event = true;
            batch.event.paths_overflow = true;
            batch.event.touched_paths.clear();
        } else {
            batch.event.record_touched_path(rel);
        }
    }

    pub(crate) fn record_git_signal(&mut self, now: Instant, seq: u64, signal: GitSignal) {
        if signal == GitSignal::Ignore {
            return;
        }
        let batch = self.ensure_dirty(now, seq);
        batch.event.git_state_changed = true;
        if signal == GitSignal::Refs {
            batch.event.git_refs_changed = true;
        }
    }

    pub(crate) fn record_rescan(&mut self, now: Instant, seq: u64) {
        let batch = self.ensure_dirty(now, seq);
        batch.event.rescan = true;
        batch.event.worktree_changed = true;
        batch.event.git_state_changed = true;
        batch.event.git_refs_changed = true;
        batch.event.paths_overflow = true;
        batch.event.touched_paths.clear();
    }

    pub(crate) fn record_degraded(&mut self, now: Instant, seq: u64, reason: String) {
        let batch = self.ensure_dirty(now, seq);
        if batch.event.degraded_reason.is_none() {
            batch.event.degraded_reason = Some(reason);
        }
    }

    pub(crate) fn clear_dir_hits(&mut self) {
        self.dir_hits.clear();
        self.pending_probe = None;
    }

    pub(crate) fn take_probe_candidates(&mut self) -> Option<Vec<String>> {
        self.pending_probe.take()
    }

    /// 轮询下一步动作。
    ///
    /// `lock_exists` 为 `None` 表示尚未执行磁盘锁文件探测；当事件就绪且仍允许锁退避时，
    /// 返回 `PollAction::CheckLock`，由协调线程在锁外完成探测后携带 `Some(exists)` 再次轮询。
    pub(crate) fn poll(
        &mut self,
        now: Instant,
        write_state: &WorktreeWriteState,
        lock_exists: Option<bool>,
    ) -> PollAction {
        match self.assess(now, write_state) {
            PollDue::Idle => PollAction::Idle,
            // 不可恢复降级通知立即透出，不因写锁或防抖延迟。
            PollDue::Degraded => {
                let emitted = self.dirty.take().unwrap().event;
                self.last_emit_at = Some(now);
                self.lock_retries = 0;
                self.lock_wait_until = None;
                PollAction::Emit(emitted)
            }
            // 进程内写操作进行中：保留脏状态暂缓发射，待写锁释放时由唤醒钩子触发重判。
            PollDue::WriteActive => PollAction::Wait(ACTIVE_WRITE_RECHECK_INTERVAL),
            // 写操作已成功完成权威 overview 读取，且其开始前的事件水位已覆盖当前全部脏事件。
            // overview 不含标签、远程引用等历史引用视图所需信息，引用变更标记必须保留并补发。
            PollDue::Consumed => {
                let refs_changed = self
                    .dirty
                    .take()
                    .is_some_and(|batch| batch.event.git_refs_changed);
                self.lock_retries = 0;
                self.lock_wait_until = None;
                if refs_changed {
                    let mut event = WatchEvent::empty(self.worktree_id.clone());
                    event.git_state_changed = true;
                    event.git_refs_changed = true;
                    self.last_emit_at = Some(now);
                    self.dir_hits.clear();
                    PollAction::Emit(event)
                } else {
                    PollAction::Idle
                }
            }
            PollDue::Wait(duration) => PollAction::Wait(duration),
            PollDue::CheckLock => match lock_exists {
                None => PollAction::CheckLock,
                Some(true) => {
                    let backoff = if self.lock_retries == 0 {
                        self.config.lock_backoff_initial
                    } else {
                        self.config.lock_backoff_max
                    };
                    self.lock_retries += 1;
                    self.lock_wait_until = Some(now + backoff);
                    PollAction::Wait(backoff)
                }
                Some(false) => {
                    let emitted = self.dirty.take().unwrap().event;
                    self.last_emit_at = Some(now);
                    self.lock_retries = 0;
                    self.lock_wait_until = None;
                    self.dir_hits.clear();
                    PollAction::Emit(emitted)
                }
            },
            PollDue::Emit => {
                let emitted = self.dirty.take().unwrap().event;
                self.last_emit_at = Some(now);
                self.lock_retries = 0;
                self.lock_wait_until = None;
                self.dir_hits.clear();
                PollAction::Emit(emitted)
            }
        }
    }

    fn assess(&self, now: Instant, write_state: &WorktreeWriteState) -> PollDue {
        let Some(batch) = self.dirty.as_ref() else {
            return PollDue::Idle;
        };
        if batch.event.degraded_reason.is_some() {
            return PollDue::Degraded;
        }
        if write_state.is_write_active() {
            return PollDue::WriteActive;
        }
        if batch.max_seq <= write_state.consumed_seq() {
            return PollDue::Consumed;
        }

        let debounce_at = batch.last_at + self.config.debounce_for(self.mode);
        let max_wait_at = batch.first_at + self.config.max_wait_for(self.mode);
        let mut ready_at = debounce_at.min(max_wait_at);
        if let Some(last_emit) = self.last_emit_at {
            let cooldown_at = last_emit + self.config.cooldown_for(self.mode);
            if cooldown_at > ready_at {
                ready_at = cooldown_at;
            }
        }
        if let Some(lock_until) = self.lock_wait_until {
            if lock_until > ready_at {
                ready_at = lock_until;
            }
        }
        if now < ready_at {
            return PollDue::Wait(ready_at.saturating_duration_since(now));
        }
        if self.lock_retries < self.config.lock_max_retries {
            return PollDue::CheckLock;
        }
        PollDue::Emit
    }

    fn ensure_dirty(&mut self, now: Instant, seq: u64) -> &mut DirtyBatch {
        self.lock_wait_until = None;
        let worktree_id = self.worktree_id.clone();
        let batch = self.dirty.get_or_insert_with(|| DirtyBatch {
            event: WatchEvent::empty(worktree_id),
            max_seq: seq,
            first_at: now,
            last_at: now,
        });
        if seq > batch.max_seq {
            batch.max_seq = seq;
        }
        batch.last_at = now;
        batch
    }

    fn note_dir_hit(&mut self, rel: &str) {
        let candidates = ancestor_dir_candidates(rel);
        let Some(deepest) = candidates.last() else {
            return;
        };
        if !self.dir_hits.contains_key(deepest) && self.dir_hits.len() >= MAX_TRACKED_DIR_HITS {
            self.dir_hits.clear();
        }
        let count = self.dir_hits.entry(deepest.clone()).or_insert(0);
        *count = count.saturating_add(1);
        if *count == self.config.ignore_probe_threshold && self.pending_probe.is_none() {
            self.pending_probe = Some(candidates);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> WatchConfig {
        WatchConfig {
            active_debounce: Duration::from_millis(100),
            active_max_wait: Duration::from_millis(300),
            active_cooldown: Duration::from_millis(150),
            inactive_debounce: Duration::from_millis(250),
            inactive_max_wait: Duration::from_millis(600),
            inactive_cooldown: Duration::from_millis(400),
            lock_backoff_initial: Duration::from_millis(80),
            lock_backoff_max: Duration::from_millis(160),
            lock_max_retries: 2,
            ignore_probe_threshold: 3,
            enable_ignore_dir_cache: true,
        }
    }

    #[test]
    fn coalesces_events_and_respects_max_wait() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        coalescer.record_worktree_path(t0, state.next_event_seq(), "src/a.rs".to_owned(), false);
        assert!(matches!(
            coalescer.poll(t0 + Duration::from_millis(50), &state, Some(false)),
            PollAction::Wait(_)
        ));

        // 持续写入推迟 debounce，直到达到 max_wait=300ms 强制发射。
        coalescer.record_worktree_path(
            t0 + Duration::from_millis(90),
            state.next_event_seq(),
            "src/b.rs".to_owned(),
            false,
        );
        coalescer.record_worktree_path(
            t0 + Duration::from_millis(180),
            state.next_event_seq(),
            "src/c.rs".to_owned(),
            false,
        );
        coalescer.record_worktree_path(
            t0 + Duration::from_millis(260),
            state.next_event_seq(),
            "src/d.rs".to_owned(),
            false,
        );

        match coalescer.poll(t0 + Duration::from_millis(300), &state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.worktree_changed);
                assert_eq!(event.touched_paths.len(), 4);
            }
            other => panic!("expected Emit, got {other:?}"),
        }
    }

    #[test]
    fn watermark_consumes_only_events_covered_by_authoritative_overview() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        assert!(state.begin_write());
        let seq1 = state.next_event_seq();
        coalescer.record_git_signal(t0, seq1, GitSignal::Index);
        assert!(matches!(
            coalescer.poll(t0 + Duration::from_millis(200), &state, Some(false)),
            PollAction::Wait(_)
        ));

        // 写操作开始读权威 overview 前抓取水位 seq1，随后有并发外部编辑 seq2 进来。
        let snapshot = state.current_seq();
        let seq2 = state.next_event_seq();
        coalescer.record_worktree_path(
            t0 + Duration::from_millis(220),
            seq2,
            "external.txt".to_owned(),
            false,
        );
        state.mark_consumed(snapshot);
        state.finish_write();

        // seq2 > snapshot，外部修改必须保留并发射。
        match coalescer.poll(t0 + Duration::from_millis(350), &state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.worktree_changed);
                assert!(event.touched_paths.contains(&"external.txt".to_owned()));
            }
            other => panic!("expected Emit for concurrent external edit, got {other:?}"),
        }
    }

    #[test]
    fn watermark_discards_non_ref_events_when_fully_covered_by_write_overview() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        assert!(state.begin_write());
        let seq1 = state.next_event_seq();
        coalescer.record_git_signal(t0, seq1, GitSignal::Index);
        let snapshot = state.current_seq();
        state.mark_consumed(snapshot);
        state.finish_write();

        assert_eq!(
            coalescer.poll(t0 + Duration::from_millis(200), &state, Some(false)),
            PollAction::Idle
        );
    }

    #[test]
    fn watermark_preserves_ref_signal_when_covered_by_write_overview() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        assert!(state.begin_write());
        let seq1 = state.next_event_seq();
        coalescer.record_git_signal(t0, seq1, GitSignal::Refs);
        let seq2 = state.next_event_seq();
        coalescer.record_worktree_path(t0, seq2, "covered.txt".to_owned(), false);
        let snapshot = state.current_seq();
        state.mark_consumed(snapshot);
        state.finish_write();

        match coalescer.poll(t0 + Duration::from_millis(200), &state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.git_refs_changed);
                assert!(event.git_state_changed);
                assert!(!event.worktree_changed);
                assert!(event.touched_paths.is_empty());
            }
            other => panic!("expected Emit for preserved refs signal, got {other:?}"),
        }
        assert_eq!(
            coalescer.poll(t0 + Duration::from_millis(400), &state, Some(false)),
            PollAction::Idle
        );
    }

    #[test]
    fn lock_backoff_delays_bounded_times_then_emits() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        coalescer.record_git_signal(t0, state.next_event_seq(), GitSignal::Index);
        let t1 = t0 + Duration::from_millis(120);
        assert_eq!(
            coalescer.poll(t1, &state, Some(true)),
            PollAction::Wait(Duration::from_millis(80))
        );
        let t2 = t1 + Duration::from_millis(80);
        assert_eq!(
            coalescer.poll(t2, &state, Some(true)),
            PollAction::Wait(Duration::from_millis(160))
        );
        let t3 = t2 + Duration::from_millis(160);
        assert!(matches!(
            coalescer.poll(t3, &state, Some(true)),
            PollAction::Emit(_)
        ));
    }

    #[test]
    fn lock_check_is_only_due_after_debounce_ready_and_retries_remain() {
        let id = RepositoryId::new("repo-1".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        assert_eq!(coalescer.poll(t0, &state, None), PollAction::Idle);
        coalescer.record_worktree_path(t0, state.next_event_seq(), "src/a.rs".to_owned(), false);

        // 防抖期内不探测磁盘锁文件。
        let t1 = t0 + Duration::from_millis(50);
        assert!(matches!(
            coalescer.poll(t1, &state, None),
            PollAction::Wait(_)
        ));

        // 就绪且仍有退避次数时，未探测必须返回 CheckLock，不能误当作无锁发射。
        let t2 = t0 + Duration::from_millis(100);
        assert_eq!(coalescer.poll(t2, &state, None), PollAction::CheckLock);
        assert_eq!(
            coalescer.poll(t2, &state, Some(true)),
            PollAction::Wait(Duration::from_millis(80))
        );
        let t3 = t2 + Duration::from_millis(80);
        assert_eq!(coalescer.poll(t3, &state, None), PollAction::CheckLock);
        assert_eq!(
            coalescer.poll(t3, &state, Some(true)),
            PollAction::Wait(Duration::from_millis(160))
        );
        let t4 = t3 + Duration::from_millis(160);
        // 退避次数耗尽后直接发射，不再要求探测。
        assert!(matches!(
            coalescer.poll(t4, &state, None),
            PollAction::Emit(_)
        ));

        // 写操作进行中与降级通知同样不需要探测磁盘锁文件。
        coalescer.record_worktree_path(t4, state.next_event_seq(), "src/b.rs".to_owned(), false);
        assert!(state.begin_write());
        assert!(matches!(
            coalescer.poll(t4 + Duration::from_millis(200), &state, None),
            PollAction::Wait(_)
        ));
        state.finish_write();
        coalescer.record_degraded(t4, state.next_event_seq(), "degraded".to_owned());
        assert!(matches!(
            coalescer.poll(t4 + Duration::from_millis(200), &state, None),
            PollAction::Emit(_)
        ));
    }

    #[test]
    fn rescan_marks_refs_changed_and_survives_write_consumption() {
        let id = RepositoryId::new("repo-rescan".to_owned());
        let state = WorktreeWriteState::default();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, test_config());
        let t0 = Instant::now();

        let seq = state.next_event_seq();
        coalescer.record_rescan(t0, seq);
        state.mark_consumed(seq);

        match coalescer.poll(t0 + Duration::from_millis(50), &state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.git_refs_changed, "rescan must preserve git_refs_changed");
                assert!(event.git_state_changed);
            }
            other => panic!("expected refs-changed emit for consumed rescan, got {other:?}"),
        }

        let seq2 = state.next_event_seq();
        coalescer.record_rescan(t0 + Duration::from_millis(300), seq2);
        match coalescer.poll(t0 + Duration::from_millis(500), &state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.rescan);
                assert!(event.git_refs_changed);
            }
            other => panic!("expected rescan emit, got {other:?}"),
        }
    }
}
