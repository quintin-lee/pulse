use core::fmt::Write as _;

/// MCU 架构族标识
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McuArch {
    Mcs51 = 1,
    ArmCortexM = 2,
    Riscv32 = 3,
    Xtensa = 4,
}

impl McuArch {
    pub const fn as_str(&self) -> &'static str {
        match self {
            McuArch::Mcs51 => "mcs51",
            McuArch::ArmCortexM => "arm-cm",
            McuArch::Riscv32 => "riscv32",
            McuArch::Xtensa => "xtensa",
        }
    }

    pub const fn arch_id(&self) -> u8 {
        *self as u8
    }

    pub const fn from_arch_id(id: u8) -> Option<Self> {
        match id {
            1 => Some(McuArch::Mcs51),
            2 => Some(McuArch::ArmCortexM),
            3 => Some(McuArch::Riscv32),
            4 => Some(McuArch::Xtensa),
            _ => None,
        }
    }
}

/// 仿真运行时引擎类型
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeEngine {
    RustNative,
    Qemu,
}

impl RuntimeEngine {
    pub const fn as_str(&self) -> &'static str {
        match self {
            RuntimeEngine::RustNative => "rust-native",
            RuntimeEngine::Qemu => "qemu",
        }
    }
}

/// 通用 GPIO 外部引脚电平/模拟输入
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinLevel {
    Low,
    High,
    Floating,
    Analog(u16),
}

impl PinLevel {
    pub const fn from_raw(level: u8, analog_mv: u16) -> Self {
        match level {
            0 => PinLevel::Low,
            1 => PinLevel::High,
            3 => PinLevel::Analog(analog_mv),
            _ => PinLevel::Floating,
        }
    }
}

/// 机器周期时钟分频模式
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClockMode {
    T12 = 12,
    T6 = 6,
    T1 = 1,
}

impl ClockMode {
    pub const fn cycles_per_machine(&self) -> u8 {
        *self as u8
    }

    pub const fn as_str(&self) -> &'static str {
        match self {
            ClockMode::T12 => "12T",
            ClockMode::T6 => "6T",
            ClockMode::T1 => "1T",
        }
    }
}

/// 特殊功能寄存器（SFR）描述
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SfrDesc {
    pub addr: u8,
    pub name: &'static str,
    pub reset_value: u8,
    pub group: &'static str,
    pub watch: bool,
    pub editable: bool,
}

/// MCS-51 硬件特性开关（决定外设与指令/内存行为）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mcs51Features {
    pub has_timer2: bool,
    pub has_upper_iram: bool,
    pub has_auxr: bool,
    pub has_1t_timers: bool,
    pub has_wdt: bool,
    pub has_dual_dptr: bool,
}

impl Mcs51Features {
    pub const NONE: Self = Self {
        has_timer2: false,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: false,
        has_wdt: false,
        has_dual_dptr: false,
    };
}

/// ARM Cortex-M 硬件特性开关
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArmCmFeatures {
    pub has_fpu: bool,
    pub has_dma: bool,
    pub has_ccm_ram: bool,
    pub has_iwdg: bool,
    /// STM32 profile 级能力掩码（见 pulse-arm-cm `periph::caps`）；其他架构变体不使用
    pub caps: u64,
}

/// RISC-V RV32IMC (ESP32-C3) 硬件特性开关
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Riscv32Features {
    pub has_usb_jtag: bool,
    pub has_ledc: bool,
    pub has_sar_adc: bool,
}

/// Xtensa (ESP32 / ESP32-S3 QEMU) 硬件特性开关
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XtensaFeatures {
    pub dual_core: bool,
    pub has_openeth: bool,
    pub has_psram: bool,
}

/// 按架构特化的硬件特性集合（避免 32 位架构填充无意义的 8051 占位标志）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchFeatures {
    Mcs51(Mcs51Features),
    ArmCm(ArmCmFeatures),
    Riscv32(Riscv32Features),
    Xtensa(XtensaFeatures),
}

impl ArchFeatures {
    pub const fn mcs51(&self) -> Option<Mcs51Features> {
        match self {
            ArchFeatures::Mcs51(f) => Some(*f),
            _ => None,
        }
    }

    pub const fn mcs51_or_default(&self) -> Mcs51Features {
        match self {
            ArchFeatures::Mcs51(f) => *f,
            _ => Mcs51Features::NONE,
        }
    }
}

/// MCU 型号配置档案（单一事实来源）
#[derive(Debug, Clone, Copy)]
pub struct McuProfile {
    pub id: &'static str,
    pub name: &'static str,
    pub vendor: &'static str,
    pub arch: McuArch,
    pub runtime_engine: RuntimeEngine,
    pub family: &'static str,
    pub description: &'static str,
    pub default_clock_hz: u32,
    pub clock_mode: ClockMode,
    pub flash_base: u32,
    pub ram_base: u32,
    pub rom_size: usize,
    pub iram_size: usize,
    pub xram_size: usize,
    pub has_external_bus: bool,
    pub port_count: u8,
    pub pin_count: u16,
    pub irq_count: u8,
    pub supports_wifi: bool,
    pub features: ArchFeatures,
    pub extra_sfrs: &'static [SfrDesc],
}

/// 标准 8051 基础 SFR 列表（0x80..=0xFF）
pub static BASE_8051_SFRS: &[SfrDesc] = &[
    SfrDesc {
        addr: 0x80,
        name: "P0",
        reset_value: 0xFF,
        group: "port",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x81,
        name: "SP",
        reset_value: 0x07,
        group: "core",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x82,
        name: "DPL",
        reset_value: 0x00,
        group: "core",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x83,
        name: "DPH",
        reset_value: 0x00,
        group: "core",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x87,
        name: "PCON",
        reset_value: 0x00,
        group: "power",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x88,
        name: "TCON",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x89,
        name: "TMOD",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8A,
        name: "TL0",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8B,
        name: "TL1",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8C,
        name: "TH0",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8D,
        name: "TH1",
        reset_value: 0x00,
        group: "timer",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x90,
        name: "P1",
        reset_value: 0xFF,
        group: "port",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x98,
        name: "SCON",
        reset_value: 0x00,
        group: "uart",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x99,
        name: "SBUF",
        reset_value: 0x00,
        group: "uart",
        watch: false,
        editable: false,
    },
    SfrDesc {
        addr: 0xA0,
        name: "P2",
        reset_value: 0xFF,
        group: "port",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xA8,
        name: "IE",
        reset_value: 0x00,
        group: "irq",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xB0,
        name: "P3",
        reset_value: 0xFF,
        group: "port",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xB8,
        name: "IP",
        reset_value: 0x00,
        group: "irq",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xD0,
        name: "PSW",
        reset_value: 0x00,
        group: "core",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xE0,
        name: "ACC",
        reset_value: 0x00,
        group: "core",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xF0,
        name: "B",
        reset_value: 0x00,
        group: "core",
        watch: false,
        editable: true,
    },
];

impl McuProfile {
    /// 查询该芯片型号下指定 SFR 地址（0x80..=0xFF）对应的符号名
    pub fn sfr_name(&self, addr: u8) -> Option<&'static str> {
        for s in self.extra_sfrs {
            if s.addr == addr {
                return Some(s.name);
            }
        }
        if self.arch == McuArch::Mcs51 {
            for s in BASE_8051_SFRS {
                if s.addr == addr {
                    return Some(s.name);
                }
            }
        }
        None
    }

    /// 零依赖序列化为与前端 McuProfileInfo 对齐的 JSON 字符串
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(1024);
        self.write_json(&mut out);
        out
    }

    pub fn write_json(&self, out: &mut String) {
        out.push('{');
        push_kv_str(out, "id", self.id, true);
        push_kv_str(out, "name", self.name, false);
        push_kv_str(out, "vendor", self.vendor, false);
        push_kv_str(out, "arch", self.arch.as_str(), false);
        push_kv_str(out, "runtimeEngine", self.runtime_engine.as_str(), false);
        push_kv_str(out, "family", self.family, false);
        push_kv_str(out, "description", self.description, false);
        let _ = write!(out, ",\"defaultClockHz\":{}", self.default_clock_hz);
        push_kv_str(out, "clockMode", self.clock_mode.as_str(), false);
        let _ = write!(
            out,
            ",\"cyclesPerMachine\":{}",
            self.clock_mode.cycles_per_machine()
        );
        let _ = write!(out, ",\"flashBase\":{}", self.flash_base);
        let _ = write!(out, ",\"ramBase\":{}", self.ram_base);
        let _ = write!(out, ",\"romSize\":{}", self.rom_size);
        let _ = write!(out, ",\"iramSize\":{}", self.iram_size);
        let _ = write!(out, ",\"xramSize\":{}", self.xram_size);
        let _ = write!(out, ",\"hasExternalBus\":{}", self.has_external_bus);
        let _ = write!(out, ",\"portCount\":{}", self.port_count);
        let _ = write!(out, ",\"pinCount\":{}", self.pin_count);
        let _ = write!(out, ",\"irqCount\":{}", self.irq_count);
        let _ = write!(out, ",\"supportsWifi\":{}", self.supports_wifi);
        match self.features {
            ArchFeatures::Mcs51(f) => {
                let _ = write!(
                    out,
                    ",\"features\":{{\"arch\":\"mcs51\",\"hasTimer2\":{},\"hasUpperIram\":{},\"hasAuxr\":{},\"has1tTimers\":{},\"hasWdt\":{},\"hasDualDptr\":{}}}",
                    f.has_timer2,
                    f.has_upper_iram,
                    f.has_auxr,
                    f.has_1t_timers,
                    f.has_wdt,
                    f.has_dual_dptr
                );
            }
            ArchFeatures::ArmCm(f) => {
                let _ = write!(
                    out,
                    ",\"features\":{{\"arch\":\"arm-cm\",\"hasFpu\":{},\"hasDma\":{},\"hasCcmRam\":{},\"hasIwdg\":{},\"caps\":{}}}",
                    f.has_fpu, f.has_dma, f.has_ccm_ram, f.has_iwdg, f.caps
                );
            }
            ArchFeatures::Riscv32(f) => {
                let _ = write!(
                    out,
                    ",\"features\":{{\"arch\":\"riscv32\",\"hasUsbJtag\":{},\"hasLedc\":{},\"hasSarAdc\":{}}}",
                    f.has_usb_jtag, f.has_ledc, f.has_sar_adc
                );
            }
            ArchFeatures::Xtensa(f) => {
                let _ = write!(
                    out,
                    ",\"features\":{{\"arch\":\"xtensa\",\"dualCore\":{},\"hasOpeneth\":{},\"hasPsram\":{}}}",
                    f.dual_core, f.has_openeth, f.has_psram
                );
            }
        }
        out.push_str(",\"sfrs\":[");
        let base: &[SfrDesc] = if self.arch == McuArch::Mcs51 {
            BASE_8051_SFRS
        } else {
            &[]
        };
        let mut first = true;
        for s in base.iter().chain(self.extra_sfrs.iter()) {
            if !first {
                out.push(',');
            }
            first = false;
            out.push('{');
            let _ = write!(out, "\"addr\":{}", s.addr);
            push_kv_str(out, "name", s.name, false);
            let _ = write!(out, ",\"resetValue\":{}", s.reset_value);
            push_kv_str(out, "group", s.group, false);
            let _ = write!(out, ",\"watch\":{}", s.watch);
            let _ = write!(out, ",\"editable\":{}", s.editable);
            out.push('}');
        }
        out.push_str("]}");
    }
}

fn push_kv_str(out: &mut String, key: &str, val: &str, first: bool) {
    if !first {
        out.push(',');
    }
    out.push('"');
    push_json_escaped(out, key);
    out.push_str("\":\"");
    push_json_escaped(out, val);
    out.push('"');
}

pub(crate) fn push_json_escaped(out: &mut String, s: &str) {
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
}
