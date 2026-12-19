/// 惰性外设事件调度器（供 32 位高速核心定时器与 WFI/WFE 周期快进使用）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventScheduler {
    pub next_event_cycle: u64,
}

impl EventScheduler {
    pub const fn new() -> Self {
        Self {
            next_event_cycle: u64::MAX,
        }
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        self.next_event_cycle = u64::MAX;
    }

    #[inline(always)]
    pub fn schedule(&mut self, cycle: u64) {
        if cycle < self.next_event_cycle {
            self.next_event_cycle = cycle;
        }
    }

    #[inline(always)]
    pub fn reset_to(&mut self, cycle: u64) {
        self.next_event_cycle = cycle;
    }

    #[inline(always)]
    pub fn is_due(&self, now: u64) -> bool {
        now >= self.next_event_cycle
    }

    /// 计算 WFI/WFE 休眠时的快进目标周期：`min(next_event_cycle, frame_end)` 且不倒退
    #[inline(always)]
    pub fn wfi_skip_target(&self, now: u64, frame_end: u64) -> u64 {
        self.next_event_cycle.min(frame_end).max(now)
    }
}

impl Default for EventScheduler {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scheduler_earliest_and_wfi_skip() {
        let mut sched = EventScheduler::new();
        assert!(!sched.is_due(100));
        sched.schedule(500);
        sched.schedule(300);
        assert_eq!(sched.next_event_cycle, 300);
        assert!(!sched.is_due(299));
        assert!(sched.is_due(300));
        assert_eq!(sched.wfi_skip_target(100, 1000), 300);
        assert_eq!(sched.wfi_skip_target(100, 200), 200);
        assert_eq!(sched.wfi_skip_target(400, 1000), 400);
        sched.clear();
        assert_eq!(sched.next_event_cycle, u64::MAX);
    }
}
