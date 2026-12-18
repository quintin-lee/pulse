use std::fmt::Write;

/// MCU 架构族标识
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McuArch {
    Mcs51,
}

impl McuArch {
    pub const fn as_str(&self) -> &'static str {
        match self {
            McuArch::Mcs51 => "mcs51",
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

/// 芯片硬件特性开关（决定外设与指令/内存行为）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McuFeatures {
    pub has_timer2: bool,
    pub has_upper_iram: bool,
    pub has_auxr: bool,
    pub has_1t_timers: bool,
    pub has_wdt: bool,
    pub has_dual_dptr: bool,
}

/// MCU 型号配置档案（单一事实来源）
#[derive(Debug, Clone, Copy)]
pub struct McuProfile {
    pub id: &'static str,
    pub name: &'static str,
    pub vendor: &'static str,
    pub arch: McuArch,
    pub family: &'static str,
    pub description: &'static str,
    pub default_clock_hz: u32,
    pub clock_mode: ClockMode,
    pub rom_size: usize,
    pub iram_size: usize,
    pub xram_size: usize,
    pub has_external_bus: bool,
    pub port_count: u8,
    pub irq_count: u8,
    pub features: McuFeatures,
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

/// 标准 8052 Timer 2 SFR
pub static TIMER2_SFRS: &[SfrDesc] = &[
    SfrDesc {
        addr: 0xC8,
        name: "T2CON",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCB,
        name: "RCAP2H",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCA,
        name: "RCAP2L",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCD,
        name: "TH2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCC,
        name: "TL2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
];

/// STC89 系列扩展 SFR（含 Timer 2 + AUXR/AUXR1/IPH/WDT_CONTR）
pub static STC89_EXTRA_SFRS: &[SfrDesc] = &[
    SfrDesc {
        addr: 0xC8,
        name: "T2CON",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCB,
        name: "RCAP2H",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCA,
        name: "RCAP2L",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCD,
        name: "TH2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCC,
        name: "TL2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8E,
        name: "AUXR",
        reset_value: 0x00,
        group: "sys",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xA2,
        name: "AUXR1",
        reset_value: 0x00,
        group: "sys",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xB7,
        name: "IPH",
        reset_value: 0x00,
        group: "irq",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xE1,
        name: "WDT_CONTR",
        reset_value: 0x00,
        group: "wdt",
        watch: true,
        editable: true,
    },
];

/// STC12C5A60S2 1T 系列扩展 SFR
pub static STC12_EXTRA_SFRS: &[SfrDesc] = &[
    SfrDesc {
        addr: 0xC8,
        name: "T2CON",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCB,
        name: "RCAP2H",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCA,
        name: "RCAP2L",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCD,
        name: "TH2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xCC,
        name: "TL2",
        reset_value: 0x00,
        group: "timer2",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x8E,
        name: "AUXR",
        reset_value: 0x00,
        group: "sys",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xA2,
        name: "AUXR1",
        reset_value: 0x00,
        group: "sys",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xB7,
        name: "IPH",
        reset_value: 0x00,
        group: "irq",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0xC1,
        name: "WDT_CONTR",
        reset_value: 0x00,
        group: "wdt",
        watch: true,
        editable: true,
    },
    SfrDesc {
        addr: 0x93,
        name: "P0M1",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x94,
        name: "P0M0",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x91,
        name: "P1M1",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x92,
        name: "P1M0",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x95,
        name: "P2M1",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0x96,
        name: "P2M0",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xB1,
        name: "P3M1",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
    SfrDesc {
        addr: 0xB2,
        name: "P3M0",
        reset_value: 0x00,
        group: "port_mode",
        watch: false,
        editable: true,
    },
];

pub static PROFILE_STC89C52RC: McuProfile = McuProfile {
    id: "stc89c52rc",
    name: "STC89C52RC",
    vendor: "STC",
    arch: McuArch::Mcs51,
    family: "8052",
    description: "经典 STC89C52RC（12T，8KB Flash，256B IRAM + 512B XRAM，含 Timer2 与双 DPTR）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T12,
    rom_size: 8 * 1024,
    iram_size: 256,
    xram_size: 512,
    has_external_bus: true,
    port_count: 4,
    irq_count: 6,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: true,
        has_auxr: true,
        has_1t_timers: false,
        has_wdt: true,
        has_dual_dptr: true,
    },
    extra_sfrs: STC89_EXTRA_SFRS,
};

pub static PROFILE_STC89C52RC_6T: McuProfile = McuProfile {
    id: "stc89c52rc-6t",
    name: "STC89C52RC (6T)",
    vendor: "STC",
    arch: McuArch::Mcs51,
    family: "8052",
    description: "STC89C52RC 双倍速 6T 模式（每机器周期 6 个时钟，其余资源同 STC89C52RC）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T6,
    rom_size: 8 * 1024,
    iram_size: 256,
    xram_size: 512,
    has_external_bus: true,
    port_count: 4,
    irq_count: 6,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: true,
        has_auxr: true,
        has_1t_timers: false,
        has_wdt: true,
        has_dual_dptr: true,
    },
    extra_sfrs: STC89_EXTRA_SFRS,
};

pub static PROFILE_AT89C51: McuProfile = McuProfile {
    id: "at89c51",
    name: "AT89C51",
    vendor: "Atmel",
    arch: McuArch::Mcs51,
    family: "8051",
    description: "标准 MCS-51（12T，4KB ROM，128B IRAM，无片上 XRAM 与 Timer2）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T12,
    rom_size: 4 * 1024,
    iram_size: 128,
    xram_size: 0,
    has_external_bus: true,
    port_count: 4,
    irq_count: 5,
    features: McuFeatures {
        has_timer2: false,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: false,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: &[],
};

pub static PROFILE_AT89C52: McuProfile = McuProfile {
    id: "at89c52",
    name: "AT89C52",
    vendor: "Atmel",
    arch: McuArch::Mcs51,
    family: "8052",
    description: "标准 8052（12T，8KB ROM，256B IRAM，无片上 XRAM，含 Timer2）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T12,
    rom_size: 8 * 1024,
    iram_size: 256,
    xram_size: 0,
    has_external_bus: true,
    port_count: 4,
    irq_count: 6,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: true,
        has_auxr: false,
        has_1t_timers: false,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: TIMER2_SFRS,
};

pub static PROFILE_STC12C5A60S2: McuProfile = McuProfile {
    id: "stc12c5a60s2",
    name: "STC12C5A60S2 (1T)",
    vendor: "STC",
    arch: McuArch::Mcs51,
    family: "STC12",
    description: "增强型 1T 8051（60KB Flash，256B IRAM + 1280B XRAM，支持 AUXR.T0x12/T1x12 与推挽端口寄存器）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T1,
    rom_size: 60 * 1024,
    iram_size: 256,
    xram_size: 1280,
    has_external_bus: true,
    port_count: 4,
    irq_count: 6,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: true,
        has_auxr: true,
        has_1t_timers: true,
        has_wdt: true,
        has_dual_dptr: true,
    },
    extra_sfrs: STC12_EXTRA_SFRS,
};

pub static PROFILE_GENERIC_8052: McuProfile = McuProfile {
    id: "generic-8052",
    name: "Generic 8052 (64KB)",
    vendor: "Generic",
    arch: McuArch::Mcs51,
    family: "8052",
    description: "通用 8052 满配模型（12T，64KB ROM，256B IRAM，64KB XRAM，含 Timer2）",
    default_clock_hz: 11_059_200,
    clock_mode: ClockMode::T12,
    rom_size: 64 * 1024,
    iram_size: 256,
    xram_size: 64 * 1024,
    has_external_bus: true,
    port_count: 4,
    irq_count: 6,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: true,
        has_auxr: false,
        has_1t_timers: false,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: TIMER2_SFRS,
};

/// 全部内置 MCU 型号静态注册表（单点真源）
pub static MCU_PROFILES: &[McuProfile] = &[
    PROFILE_STC89C52RC,
    PROFILE_STC89C52RC_6T,
    PROFILE_AT89C51,
    PROFILE_AT89C52,
    PROFILE_STC12C5A60S2,
    PROFILE_GENERIC_8052,
];

/// Simulator 门面默认使用的主流型号
pub const fn default_mcu_profile() -> &'static McuProfile {
    &PROFILE_STC89C52RC
}

/// 按 ID 或旧别名查找 MCU 型号（忽略大小写）
pub fn find_mcu_profile(id: &str) -> Option<&'static McuProfile> {
    let key = id.trim().to_ascii_lowercase();
    for p in MCU_PROFILES {
        if p.id == key {
            return Some(p);
        }
    }
    match key.as_str() {
        "8051" => Some(&PROFILE_AT89C51),
        "8052" | "stc89c52" => Some(&PROFILE_STC89C52RC),
        "mcs51" => Some(&PROFILE_GENERIC_8052),
        _ => None,
    }
}

impl McuProfile {
    /// 查询该芯片型号下指定 SFR 地址（0x80..=0xFF）对应的符号名
    pub fn sfr_name(&self, addr: u8) -> Option<&'static str> {
        for s in self.extra_sfrs {
            if s.addr == addr {
                return Some(s.name);
            }
        }
        for s in BASE_8051_SFRS {
            if s.addr == addr {
                return Some(s.name);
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

    fn write_json(&self, out: &mut String) {
        out.push('{');
        push_kv_str(out, "id", self.id, true);
        push_kv_str(out, "name", self.name, false);
        push_kv_str(out, "vendor", self.vendor, false);
        push_kv_str(out, "arch", self.arch.as_str(), false);
        push_kv_str(out, "family", self.family, false);
        push_kv_str(out, "description", self.description, false);
        let _ = write!(out, ",\"defaultClockHz\":{}", self.default_clock_hz);
        push_kv_str(out, "clockMode", self.clock_mode.as_str(), false);
        let _ = write!(
            out,
            ",\"cyclesPerMachine\":{}",
            self.clock_mode.cycles_per_machine()
        );
        let _ = write!(out, ",\"romSize\":{}", self.rom_size);
        let _ = write!(out, ",\"iramSize\":{}", self.iram_size);
        let _ = write!(out, ",\"xramSize\":{}", self.xram_size);
        let _ = write!(out, ",\"hasExternalBus\":{}", self.has_external_bus);
        let _ = write!(out, ",\"portCount\":{}", self.port_count);
        let _ = write!(out, ",\"irqCount\":{}", self.irq_count);
        let _ = write!(
            out,
            ",\"features\":{{\"hasTimer2\":{},\"hasUpperIram\":{},\"hasAuxr\":{},\"has1tTimers\":{},\"hasWdt\":{},\"hasDualDptr\":{}}}",
            self.features.has_timer2,
            self.features.has_upper_iram,
            self.features.has_auxr,
            self.features.has_1t_timers,
            self.features.has_wdt,
            self.features.has_dual_dptr
        );
        out.push_str(",\"sfrs\":[");
        let mut first = true;
        for s in BASE_8051_SFRS.iter().chain(self.extra_sfrs.iter()) {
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

/// 序列化全部已注册 MCU 型号列表为 JSON 数组
pub fn profiles_json() -> String {
    let mut out = String::with_capacity(MCU_PROFILES.len() * 1024);
    out.push('[');
    for (i, p) in MCU_PROFILES.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        p.write_json(&mut out);
    }
    out.push(']');
    out
}

fn push_kv_str(out: &mut String, key: &str, val: &str, first: bool) {
    if !first {
        out.push(',');
    }
    out.push('"');
    push_escaped(out, key);
    out.push_str("\":\"");
    push_escaped(out, val);
    out.push('"');
}

fn push_escaped(out: &mut String, s: &str) {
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
