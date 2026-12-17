use std::collections::HashMap;

/// C 源码位置（文件 + 行号）
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SourceLoc {
    pub file: String,
    pub line: u32,
}

/// C 源码级单步模式
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceStepMode {
    /// 步入：进入下一条 C 语句对应的任何指令（包括函数调用内部）
    Into,
    /// 步过：执行完当前 C 语句，不进入子函数（SP 不增加时才算完成）
    Over,
    /// 跳出：直到当前函数返回（SP 小于起始 SP）
    Out,
}

/// 变量所在存储区
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemSpace {
    Iram, // IRAM 直接寻址区
    Xram, // 外部 RAM
    Code, // Code ROM（常量）
}

/// 全局变量地址（供 Watch 窗口实时读取）
#[derive(Debug, Clone)]
pub struct GlobalVar {
    pub name: String,
    pub space: MemSpace,
    pub addr: u16,
}

/// SDCC .cdb 调试信息解析后的映射表
#[derive(Debug, Default)]
pub struct DebugMap {
    /// 按 ROM 起始地址升序排列，支持二分定位任意 PC 所属的 C 代码行
    addr_lines: Vec<(u16, SourceLoc)>,
    /// 反向映射：(file, line) -> 首个 ROM 地址（前端点击源码行号设断点用）
    line_to_addr: HashMap<(String, u32), u16>,
    /// 函数地址范围表（防止 CRT0 等无源码区误匹配到最后一行）
    func_ranges: Vec<(u16, u16)>,
    /// 全局变量地址表
    pub globals: Vec<GlobalVar>,
}

impl DebugMap {
    /// 解析 SDCC --debug 生成的 .cdb 文件文本
    pub fn parse_cdb(cdb: &str) -> Self {
        let mut map = Self::default();
        let mut sym_space: HashMap<String, MemSpace> = HashMap::new();
        let mut func_starts: HashMap<String, u16> = HashMap::new();
        let mut func_ends: HashMap<String, u16> = HashMap::new();

        for raw in cdb.lines() {
            let line = raw.trim();

            // 1. C 源码行号映射: L:C$main.c$18$1$3:004B
            if let Some(rest) = line.strip_prefix("L:C$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    let parts: Vec<&str> = meta.split('$').collect();
                    if parts.len() >= 2 {
                        if let (Ok(line_no), Ok(addr)) = (
                            parts[1].parse::<u32>(),
                            u16::from_str_radix(addr_hex.trim(), 16),
                        ) {
                            let loc = SourceLoc {
                                file: parts[0].to_string(),
                                line: line_no,
                            };
                            map.addr_lines.push((addr, loc.clone()));
                            map.line_to_addr
                                .entry((loc.file, loc.line))
                                .and_modify(|a| *a = (*a).min(addr))
                                .or_insert(addr);
                        }
                    }
                }
                continue;
            }

            // 2. 变量存储空间: S:G$sink$0$0({...}),D,0,0
            if let Some(rest) = line.strip_prefix("S:G$") {
                if let Some(name) = rest.split('$').next() {
                    if let Some((_, after_paren)) = rest.split_once("),") {
                        let space = match after_paren.as_bytes().first() {
                            Some(b'D') | Some(b'E') | Some(b'I') => Some(MemSpace::Iram),
                            Some(b'F') => Some(MemSpace::Xram),
                            Some(b'C') => Some(MemSpace::Code),
                            _ => None,
                        };
                        if let Some(sp) = space {
                            sym_space.insert(name.to_string(), sp);
                        }
                    }
                }
                continue;
            }

            // 3. 全局符号/函数起始地址: L:G$main$0$0:0048
            if let Some(rest) = line.strip_prefix("L:G$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u16::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_starts.insert(name.to_string(), addr);
                        if let Some(&space) = sym_space.get(name) {
                            map.globals.push(GlobalVar {
                                name: name.to_string(),
                                space,
                                addr,
                            });
                        }
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:XG$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u16::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_ends.insert(name.to_string(), addr);
                    }
                }
            }
        }

        for (name, start) in func_starts {
            if let Some(&end) = func_ends.get(&name) {
                if end >= start {
                    map.func_ranges.push((start, end));
                }
            }
        }

        map.addr_lines.sort_by_key(|(addr, _)| *addr);
        map
    }

    /// 将当前 PC 映射到对应的 C 文件与行号。
    /// 若 PC 位于 CRT0 启动代码等无源码区则返回 None。
    pub fn lookup_pc(&self, pc: u16) -> Option<&SourceLoc> {
        if !self.func_ranges.is_empty()
            && !self.func_ranges.iter().any(|&(s, e)| pc >= s && pc <= e)
        {
            return None;
        }
        let idx = self.addr_lines.partition_point(|(addr, _)| *addr <= pc);
        if idx == 0 {
            None
        } else {
            Some(&self.addr_lines[idx - 1].1)
        }
    }

    /// 前端点击 C 源码某行时，查询对应的 ROM 断点地址
    pub fn addr_for_line(&self, file: &str, line: u32) -> Option<u16> {
        self.line_to_addr.get(&(file.to_string(), line)).copied()
    }
}
