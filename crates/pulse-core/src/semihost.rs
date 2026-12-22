//! 零外部依赖 ARM / RISC-V Semihosting 运行时状态与系统调用处理。

pub const SYS_WRITEC: u32 = 0x03;
pub const SYS_WRITE0: u32 = 0x04;
pub const SYS_WRITE: u32 = 0x05;
pub const SYS_READC: u32 = 0x07;
pub const SYS_CLOCK: u32 = 0x10;
pub const SYS_EXIT: u32 = 0x18;
pub const SYS_EXIT_EXTENDED: u32 = 0x20;

pub const ADP_STOPPED_APPLICATION_EXIT: u32 = 0x20026;

const MAX_WRITE0_LEN: usize = 4096;
const MAX_WRITE_LEN: u32 = 65536;

/// 每个 MCU 内核持有的 Semihosting 运行时状态
#[derive(Debug, Default, Clone)]
pub struct SemihostState {
    pub enabled: bool,
    pub output: Vec<u8>,
    pub exit_code: Option<i32>,
    pub clock_start_cycles: u64,
}

impl SemihostState {
    pub fn new() -> Self {
        Self::default()
    }

    /// 复位运行态（保留 `enabled` 开关，清空输出与退出码）
    pub fn reset_run_state(&mut self) {
        self.output.clear();
        self.exit_code = None;
        self.clock_start_cycles = 0;
    }

    pub fn take_output(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.output)
    }
}

/// 统一处理 ARM `BKPT #0xAB` 与 RISC-V 三指令魔数 `EBREAK` 的 Semihosting 调用。
/// `read_mem(addr, len)` 应当执行无 watchpoint 副作用的内存读取。
pub fn handle_semihost_call<F>(
    state: &mut SemihostState,
    op: u32,
    param: u32,
    total_cycles: u64,
    clock_hz: u32,
    read_mem: F,
) -> u32
where
    F: Fn(u32, u32) -> Vec<u8>,
{
    match op {
        SYS_WRITEC => {
            let bytes = read_mem(param, 1);
            if let Some(&b) = bytes.first() {
                state.output.push(b);
            }
            0
        }
        SYS_WRITE0 => {
            let mut addr = param;
            let mut read = 0usize;
            while read < MAX_WRITE0_LEN {
                let chunk_len = (MAX_WRITE0_LEN - read).min(64) as u32;
                let chunk = read_mem(addr, chunk_len);
                if chunk.is_empty() {
                    break;
                }
                if let Some(pos) = chunk.iter().position(|&b| b == 0) {
                    state.output.extend_from_slice(&chunk[..pos]);
                    break;
                }
                state.output.extend_from_slice(&chunk);
                read += chunk.len();
                addr = addr.wrapping_add(chunk.len() as u32);
            }
            0
        }
        SYS_WRITE => {
            let args = read_mem(param, 12);
            if args.len() < 12 {
                return u32::MAX;
            }
            let ptr = u32::from_le_bytes([args[4], args[5], args[6], args[7]]);
            let len = u32::from_le_bytes([args[8], args[9], args[10], args[11]]).min(MAX_WRITE_LEN);
            if len > 0 {
                let data = read_mem(ptr, len);
                state.output.extend_from_slice(&data);
            }
            0
        }
        SYS_READC => 0,
        SYS_CLOCK => {
            let elapsed = total_cycles.saturating_sub(state.clock_start_cycles);
            let hz = clock_hz.max(1) as u64;
            (elapsed.saturating_mul(100) / hz) as u32
        }
        SYS_EXIT => {
            let code = if param == ADP_STOPPED_APPLICATION_EXIT {
                0
            } else {
                1
            };
            state.exit_code = Some(code);
            0
        }
        SYS_EXIT_EXTENDED => {
            let args = read_mem(param, 8);
            if args.len() >= 8 {
                let reason = u32::from_le_bytes([args[0], args[1], args[2], args[3]]);
                let subcode = u32::from_le_bytes([args[4], args[5], args[6], args[7]]);
                let code = if reason == ADP_STOPPED_APPLICATION_EXIT {
                    subcode as i32
                } else {
                    1
                };
                state.exit_code = Some(code);
            } else {
                state.exit_code = Some(1);
            }
            0
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_reader(base: u32, buf: &[u8]) -> impl Fn(u32, u32) -> Vec<u8> + '_ {
        move |addr, len| {
            let Some(off) = addr.checked_sub(base) else {
                return Vec::new();
            };
            let start = off as usize;
            if start >= buf.len() {
                return Vec::new();
            }
            let end = start.saturating_add(len as usize).min(buf.len());
            buf[start..end].to_vec()
        }
    }

    #[test]
    fn handles_writec_write0_write_and_clock() {
        let mut st = SemihostState {
            enabled: true,
            ..Default::default()
        };
        let mut mem = vec![0u8; 64];
        mem[0] = b'!';
        mem[4..10].copy_from_slice(b"hello\0");
        // SYS_WRITE args @ 16: fd=1, ptr=0x2000_0020, len=5
        mem[16..20].copy_from_slice(&1u32.to_le_bytes());
        mem[20..24].copy_from_slice(&0x2000_0020u32.to_le_bytes());
        mem[24..28].copy_from_slice(&5u32.to_le_bytes());
        mem[32..37].copy_from_slice(b"world");

        let r = mem_reader(0x2000_0000, &mem);
        assert_eq!(
            handle_semihost_call(&mut st, SYS_WRITE0, 0x2000_0004, 0, 1000, &r),
            0
        );
        assert_eq!(
            handle_semihost_call(&mut st, SYS_WRITE, 0x2000_0010, 0, 1000, &r),
            0
        );
        assert_eq!(
            handle_semihost_call(&mut st, SYS_WRITEC, 0x2000_0000, 0, 1000, &r),
            0
        );
        assert_eq!(st.take_output(), b"helloworld!");
        assert_eq!(
            handle_semihost_call(&mut st, SYS_CLOCK, 0, 50_000_000, 100_000_000, &r),
            50
        );
    }

    #[test]
    fn handles_exit_and_exit_extended() {
        let mut st = SemihostState {
            enabled: true,
            ..Default::default()
        };
        let mut mem = vec![0u8; 16];
        mem[0..4].copy_from_slice(&ADP_STOPPED_APPLICATION_EXIT.to_le_bytes());
        mem[4..8].copy_from_slice(&7u32.to_le_bytes());
        let r = mem_reader(0x2000_0000, &mem);

        handle_semihost_call(&mut st, SYS_EXIT, ADP_STOPPED_APPLICATION_EXIT, 0, 1, &r);
        assert_eq!(st.exit_code, Some(0));

        st.reset_run_state();
        assert_eq!(st.exit_code, None);
        assert!(st.enabled);

        handle_semihost_call(&mut st, SYS_EXIT, 0x20024, 0, 1, &r);
        assert_eq!(st.exit_code, Some(1));

        handle_semihost_call(&mut st, SYS_EXIT_EXTENDED, 0x2000_0000, 0, 1, &r);
        assert_eq!(st.exit_code, Some(7));
    }
}
