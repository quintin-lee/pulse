//! 确定性回放：帧级状态摘要（`ReplayDigest`）与轨迹比对工具。
//!
//! 仿真是确定性的：同一 `McuProfile` + 同一固件 + 同一输入（引脚/按键/UART RX），
//! 以相同的 `run_frame` 预算切分运行，应产生逐帧完全一致的 Wire v2 状态帧。
//! 本模块用零外部依赖的 FNV-1a 对每帧做摘要，形成一个紧凑的“回放指纹”：
//! 一次运行（可能数十万周期）被压缩为几十个 u64，可入库为黄金值做回归，
//! 也可用于排查“同一固件两次运行结果是否一致”的确定性回归。
//!
//! 存储的是**每帧摘要**而非完整帧，避免把数百 KB 的 Wire 帧提交进仓库；
//! 摘要相等即说明所有帧字节完全一致（含寄存器、内存、外设、事件流）。

/// 零依赖 FNV-1a 64 位哈希（与 `pulse-qemu-bridge::sha256` 的用途不同：
/// 这里只需要快速、稳定、跨平台一致的帧摘要）。
#[inline]
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash = OFFSET;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(PRIME);
    }
    hash
}

/// 一帧的确定性摘要：帧字节的 FNV-1a 哈希 + 该帧的累计周期数与 PC（便于人工比对）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameDigest {
    pub hash: u64,
    pub pc: u32,
    pub total_cycles: u64,
}

impl FrameDigest {
    /// 从一帧 Wire v2 字节构造摘要
    pub fn from_frame(frame: &[u8], pc: u32, total_cycles: u64) -> Self {
        Self {
            hash: fnv1a64(frame),
            pc,
            total_cycles,
        }
    }
}

/// 一次运行的完整回放指纹（帧边界由调用方的 `run_frame` 预算决定）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayDigest {
    /// 运行开始时使用的 `McuProfile::id`，防止跨型号误比
    pub mcu_id: String,
    /// 每帧预算（周期），必须与生成指纹时一致
    pub frame_budget: u64,
    pub frames: Vec<FrameDigest>,
}

impl ReplayDigest {
    pub fn new(mcu_id: impl Into<String>, frame_budget: u64) -> Self {
        Self {
            mcu_id: mcu_id.into(),
            frame_budget,
            frames: Vec::new(),
        }
    }

    pub fn push(&mut self, frame: &[u8], pc: u32, total_cycles: u64) {
        self.frames
            .push(FrameDigest::from_frame(frame, pc, total_cycles));
    }

    /// 整个轨迹的单一指纹，便于快速相等判断与入库
    pub fn overall_hash(&self) -> u64 {
        let mut h = Self::digest_string_seed(&self.mcu_id, self.frame_budget);
        for f in &self.frames {
            h = fnv1a64_u64(h, f.hash);
            h = fnv1a64_u64(h, f.pc as u64);
            h = fnv1a64_u64(h, f.total_cycles);
        }
        h
    }

    fn digest_string_seed(mcu_id: &str, frame_budget: u64) -> u64 {
        let mut h = fnv1a64(mcu_id.as_bytes());
        h = fnv1a64_u64(h, frame_budget);
        h
    }

    /// 逐帧比较两个指纹；返回首个分歧帧的 `(帧下标, 原因)`，完全一致返回 `None`
    ///
    /// 长度不同也会报告分歧（帧数不同意味着行为在某处已分叉）。
    pub fn first_divergence(&self, other: &Self) -> Option<(usize, String)> {
        if self.mcu_id != other.mcu_id {
            return Some((
                0,
                format!("MCU 不一致: {} vs {}", self.mcu_id, other.mcu_id),
            ));
        }
        if self.frame_budget != other.frame_budget {
            return Some((
                0,
                format!(
                    "帧预算不一致: {} vs {}",
                    self.frame_budget, other.frame_budget
                ),
            ));
        }
        let common = self.frames.len().min(other.frames.len());
        for i in 0..common {
            let (a, b) = (&self.frames[i], &other.frames[i]);
            if a != b {
                return Some((
                    i,
                    format!(
                        "帧 {i}: 期望 hash={:016x} pc={:08X} cycles={} / 实际 hash={:016x} pc={:08X} cycles={}",
                        a.hash, a.pc, a.total_cycles, b.hash, b.pc, b.total_cycles
                    ),
                ));
            }
        }
        if self.frames.len() != other.frames.len() {
            return Some((
                common,
                format!(
                    "帧数不一致: 期望 {} 帧 / 实际 {} 帧",
                    self.frames.len(),
                    other.frames.len()
                ),
            ));
        }
        None
    }
}

#[inline]
fn fnv1a64_u64(seed: u64, value: u64) -> u64 {
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut h = seed;
    for &b in value.to_le_bytes().iter() {
        h ^= b as u64;
        h = h.wrapping_mul(PRIME);
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a_matches_known_vectors() {
        // FNV-1a 64 标准测试向量
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(fnv1a64(b"foobar"), 0x8594_4171_f739_67e8);
    }

    #[test]
    fn digest_detects_frame_difference_and_length_mismatch() {
        let mut a = ReplayDigest::new("stc89c52rc", 100);
        a.push(b"frame-one", 0x10, 100);
        a.push(b"frame-two", 0x20, 200);

        let mut same = ReplayDigest::new("stc89c52rc", 100);
        same.push(b"frame-one", 0x10, 100);
        same.push(b"frame-two", 0x20, 200);
        assert_eq!(a.first_divergence(&same), None);
        assert_eq!(a.overall_hash(), same.overall_hash());

        // 内容不同 -> 在对应帧报告
        let mut diff = same.clone();
        diff.frames[1].hash ^= 1;
        let (idx, reason) = a.first_divergence(&diff).unwrap();
        assert_eq!(idx, 1);
        assert!(reason.contains("帧 1"));

        // 帧数不同 -> 报告长度
        let mut shorter = ReplayDigest::new("stc89c52rc", 100);
        shorter.push(b"frame-one", 0x10, 100);
        let (idx, reason) = a.first_divergence(&shorter).unwrap();
        assert_eq!(idx, 1);
        assert!(reason.contains("帧数不一致"));

        // 型号 / 帧预算不一致
        let other_mcu = ReplayDigest::new("at89c51", 100);
        assert!(a.first_divergence(&other_mcu).unwrap().1.contains("MCU"));
        let other_budget = ReplayDigest::new("stc89c52rc", 200);
        assert!(a
            .first_divergence(&other_budget)
            .unwrap()
            .1
            .contains("帧预算"));
    }

    #[test]
    fn overall_hash_changes_with_mcu_budget_and_content() {
        let mk = |mcu: &str, budget: u64, body: &[u8]| {
            let mut d = ReplayDigest::new(mcu, budget);
            d.push(body, 0x100, budget);
            d.overall_hash()
        };
        assert_ne!(mk("stc89c52rc", 100, b"x"), mk("at89c51", 100, b"x"));
        assert_ne!(mk("stc89c52rc", 100, b"x"), mk("stc89c52rc", 200, b"x"));
        assert_ne!(mk("stc89c52rc", 100, b"x"), mk("stc89c52rc", 100, b"y"));
        assert_eq!(mk("stc89c52rc", 100, b"x"), mk("stc89c52rc", 100, b"x"));
    }
}
