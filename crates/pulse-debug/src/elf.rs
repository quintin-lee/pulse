use pulse_core::arch::McuArch;
use pulse_core::debug_map::{DebugMap, GlobalVar, MemSpace};
use pulse_core::firmware::FirmwareError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ElfMachine {
    Arm,
    Riscv,
    Xtensa,
    Unknown(u16),
}

impl ElfMachine {
    pub const fn from_raw(e_machine: u16) -> Self {
        match e_machine {
            40 => ElfMachine::Arm,
            243 => ElfMachine::Riscv,
            94 => ElfMachine::Xtensa,
            other => ElfMachine::Unknown(other),
        }
    }

    pub const fn as_str(&self) -> &'static str {
        match self {
            ElfMachine::Arm => "ARM (e_machine=40)",
            ElfMachine::Riscv => "RISC-V (e_machine=243)",
            ElfMachine::Xtensa => "Xtensa (e_machine=94)",
            ElfMachine::Unknown(_) => "Unknown ELF machine",
        }
    }

    pub fn validate_for(&self, expected: McuArch) -> Result<(), FirmwareError> {
        let ok = matches!(
            (expected, self),
            (McuArch::ArmCortexM, ElfMachine::Arm)
                | (McuArch::Riscv32, ElfMachine::Riscv)
                | (McuArch::Xtensa, ElfMachine::Xtensa)
        );
        if ok {
            Ok(())
        } else {
            Err(FirmwareError::ArchMismatch {
                expected,
                detected: self.as_str(),
            })
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ElfSegment<'a> {
    pub vaddr: u32,
    pub paddr: u32,
    pub filesz: u32,
    pub memsz: u32,
    pub flags: u32,
    pub data: &'a [u8],
}

#[derive(Debug, Clone)]
pub struct ElfSection {
    pub name: String,
    pub sh_type: u32,
    pub addr: u32,
    pub offset: u32,
    pub size: u32,
    pub entsize: u32,
    pub link: u32,
}

#[derive(Debug)]
pub struct ElfImage<'a> {
    pub bytes: &'a [u8],
    pub machine: ElfMachine,
    pub entry: u32,
    pub segments: Vec<ElfSegment<'a>>,
    pub sections: Vec<ElfSection>,
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> Result<u16, FirmwareError> {
    let end = off
        .checked_add(2)
        .ok_or_else(|| FirmwareError::InvalidFormat("ELF offset overflow".into()))?;
    let slice = bytes
        .get(off..end)
        .ok_or_else(|| FirmwareError::InvalidFormat("truncated ELF header/table".into()))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> Result<u32, FirmwareError> {
    let end = off
        .checked_add(4)
        .ok_or_else(|| FirmwareError::InvalidFormat("ELF offset overflow".into()))?;
    let slice = bytes
        .get(off..end)
        .ok_or_else(|| FirmwareError::InvalidFormat("truncated ELF header/table".into()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_cstr(bytes: &[u8], off: usize) -> String {
    let Some(tail) = bytes.get(off..) else {
        return String::new();
    };
    let end = tail.iter().position(|&b| b == 0).unwrap_or(tail.len());
    String::from_utf8_lossy(&tail[..end]).into_owned()
}

impl<'a> ElfImage<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, FirmwareError> {
        if bytes.len() < 52 {
            return Err(FirmwareError::InvalidFormat(
                "ELF shorter than 52 bytes".into(),
            ));
        }
        if &bytes[0..4] != b"\x7FELF" {
            return Err(FirmwareError::InvalidFormat(
                "missing \\x7FELF magic".into(),
            ));
        }
        if bytes[4] != 1 {
            return Err(FirmwareError::InvalidFormat(
                "only ELF32 is supported".into(),
            ));
        }
        if bytes[5] != 1 {
            return Err(FirmwareError::InvalidFormat(
                "only little-endian ELF is supported".into(),
            ));
        }

        let machine = ElfMachine::from_raw(read_u16_le(bytes, 18)?);
        let entry = read_u32_le(bytes, 24)?;
        let phoff = read_u32_le(bytes, 28)? as usize;
        let shoff = read_u32_le(bytes, 32)? as usize;
        let phentsize = read_u16_le(bytes, 42)? as usize;
        let phnum = read_u16_le(bytes, 44)? as usize;
        let shentsize = read_u16_le(bytes, 46)? as usize;
        let shnum = read_u16_le(bytes, 48)? as usize;
        let shstrndx = read_u16_le(bytes, 50)? as usize;

        let mut segments = Vec::new();
        if phoff > 0 && phnum > 0 {
            if phentsize < 32 {
                return Err(FirmwareError::InvalidFormat("invalid ELF phentsize".into()));
            }
            for i in 0..phnum {
                let off = i
                    .checked_mul(phentsize)
                    .and_then(|d| phoff.checked_add(d))
                    .ok_or_else(|| FirmwareError::InvalidFormat("ELF phoff overflow".into()))?;
                let p_type = read_u32_le(bytes, off)?;
                if p_type != 1 {
                    // 仅加载 PT_LOAD
                    continue;
                }
                let p_offset = read_u32_le(bytes, off + 4)? as usize;
                let vaddr = read_u32_le(bytes, off + 8)?;
                let paddr = read_u32_le(bytes, off + 12)?;
                let filesz = read_u32_le(bytes, off + 16)?;
                let memsz = read_u32_le(bytes, off + 20)?;
                let flags = read_u32_le(bytes, off + 24)?;
                let end = p_offset
                    .checked_add(filesz as usize)
                    .ok_or_else(|| FirmwareError::InvalidFormat("ELF segment overflow".into()))?;
                let data = bytes.get(p_offset..end).ok_or_else(|| {
                    FirmwareError::InvalidFormat("ELF segment out of file bounds".into())
                })?;
                segments.push(ElfSegment {
                    vaddr,
                    paddr,
                    filesz,
                    memsz,
                    flags,
                    data,
                });
            }
        }

        let mut raw_sections = Vec::new();
        if shoff > 0 && shnum > 0 {
            if shentsize < 40 {
                return Err(FirmwareError::InvalidFormat("invalid ELF shentsize".into()));
            }
            for i in 0..shnum {
                let off = i
                    .checked_mul(shentsize)
                    .and_then(|d| shoff.checked_add(d))
                    .ok_or_else(|| FirmwareError::InvalidFormat("ELF shoff overflow".into()))?;
                let sh_name = read_u32_le(bytes, off)?;
                let sh_type = read_u32_le(bytes, off + 4)?;
                let sh_addr = read_u32_le(bytes, off + 12)?;
                let sh_offset = read_u32_le(bytes, off + 16)?;
                let sh_size = read_u32_le(bytes, off + 20)?;
                let sh_link = read_u32_le(bytes, off + 24)?;
                let sh_entsize = read_u32_le(bytes, off + 36)?;
                raw_sections.push((
                    sh_name, sh_type, sh_addr, sh_offset, sh_size, sh_link, sh_entsize,
                ));
            }
        }

        let shstrtab: &[u8] = raw_sections
            .get(shstrndx)
            .and_then(|&(_, _, _, off, sz, _, _)| {
                let start = off as usize;
                let end = start.checked_add(sz as usize)?;
                bytes.get(start..end)
            })
            .unwrap_or(&[]);

        let sections = raw_sections
            .into_iter()
            .map(
                |(sh_name, sh_type, addr, offset, size, link, entsize)| ElfSection {
                    name: read_cstr(shstrtab, sh_name as usize),
                    sh_type,
                    addr,
                    offset,
                    size,
                    entsize,
                    link,
                },
            )
            .collect();

        Ok(Self {
            bytes,
            machine,
            entry,
            segments,
            sections,
        })
    }

    pub fn section_data(&self, name: &str) -> Option<&'a [u8]> {
        let sec = self.sections.iter().find(|s| s.name == name)?;
        if sec.sh_type == 8 {
            // SHT_NOBITS (.bss) 无文件数据
            return None;
        }
        let start = sec.offset as usize;
        let end = start.checked_add(sec.size as usize)?;
        self.bytes.get(start..end)
    }

    /// 提取 .symtab 中的函数区间 (STT_FUNC=2) 与全局对象 (STT_OBJECT=1) 写入 DebugMap
    pub fn populate_symbols(&self, map: &mut DebugMap) {
        // SHT_SYMTAB = 2
        let Some(symtab_sec) = self.sections.iter().find(|s| s.sh_type == 2) else {
            return;
        };
        let sym_start = symtab_sec.offset as usize;
        let Some(sym_end) = sym_start.checked_add(symtab_sec.size as usize) else {
            return;
        };
        let Some(symtab) = self.bytes.get(sym_start..sym_end) else {
            return;
        };

        let strtab: &[u8] = self
            .sections
            .get(symtab_sec.link as usize)
            .and_then(|s| {
                let start = s.offset as usize;
                let end = start.checked_add(s.size as usize)?;
                self.bytes.get(start..end)
            })
            .unwrap_or(&[]);

        let entsize = if symtab_sec.entsize >= 16 {
            symtab_sec.entsize as usize
        } else {
            16
        };
        let count = symtab.len() / entsize;
        for i in 0..count {
            let off = i * entsize;
            if off + 13 > symtab.len() {
                break;
            }
            let Ok(st_name) = read_u32_le(symtab, off) else {
                continue;
            };
            let Ok(st_value) = read_u32_le(symtab, off + 4) else {
                continue;
            };
            let Ok(st_size) = read_u32_le(symtab, off + 8) else {
                continue;
            };
            let st_info = symtab[off + 12];
            let st_type = st_info & 0x0F;

            if st_type == 2 && st_size > 0 {
                // STT_FUNC: 清除 Thumb LSB 并保留函数名
                let start = st_value & !1;
                let end = start.saturating_add(st_size.saturating_sub(1));
                let name = read_cstr(strtab, st_name as usize);
                map.add_func_symbol(name, start, end);
            } else if st_type == 1 && st_size > 0 {
                // STT_OBJECT
                let name = read_cstr(strtab, st_name as usize);
                if name.is_empty() {
                    continue;
                }
                let space = match self.machine {
                    ElfMachine::Riscv => {
                        if st_value >= 0x6000_0000 {
                            MemSpace::Mmio
                        } else if (0x3FC8_0000..0x3FD0_0000).contains(&st_value)
                            || (0x4037_C000..0x403E_0000).contains(&st_value)
                        {
                            MemSpace::Sram
                        } else {
                            MemSpace::Flash
                        }
                    }
                    ElfMachine::Xtensa => {
                        if (0x3FF0_0000..0x3FF8_0000).contains(&st_value) || st_value >= 0x6000_0000
                        {
                            MemSpace::Mmio
                        } else if (0x3FB0_0000..0x4000_0000).contains(&st_value)
                            || (0x4007_0000..0x400C_0000).contains(&st_value)
                            || (0x4037_0000..0x4040_0000).contains(&st_value)
                        {
                            MemSpace::Sram
                        } else {
                            MemSpace::Flash
                        }
                    }
                    _ => {
                        if st_value >= 0x4000_0000 {
                            MemSpace::Mmio
                        } else if st_value >= 0x2000_0000 {
                            MemSpace::Sram
                        } else {
                            MemSpace::Flash
                        }
                    }
                };
                map.add_global(GlobalVar {
                    name,
                    space,
                    addr: st_value,
                    size: st_size.clamp(1, 4) as u8,
                });
            }
        }
    }
}
