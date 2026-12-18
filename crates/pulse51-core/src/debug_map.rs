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
    pub size: u8,
}

/// 从 SDCC .cdb Symbol 记录 `name$0$0({N}...)` 提取字节尺寸（默认 1，限制 1..=4）
fn parse_cdb_size(rest: &str) -> u8 {
    let Some(open) = rest.find("({") else {
        return 1;
    };
    let after = &rest[open + 2..];
    let Some(close) = after.find('}') else {
        return 1;
    };
    after[..close]
        .parse::<u8>()
        .map(|n| n.clamp(1, 4))
        .unwrap_or(1)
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
        use std::collections::HashSet;

        let mut map = Self::default();
        let mut sym_space: HashMap<String, (MemSpace, u8)> = HashMap::new();
        // (sym_key, bare_name, mod_name_opt, addr)
        let mut var_addrs: Vec<(String, String, Option<String>, u16)> = Vec::new();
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

            // 2. 变量存储空间与字节宽度: S:G$sink$0$0({2}SI:U),E,0,0 或 S:Fmod$tick$0$0({1}SC:U),E,0,0
            //    排除函数记录 ({N}DF...) 与 SFR 记录 (space == 'I')
            if let Some(rest) = line.strip_prefix("S:") {
                let scope_key = if let Some(g_rest) = rest.strip_prefix("G$") {
                    g_rest
                        .split('$')
                        .next()
                        .filter(|n| !n.is_empty())
                        .map(|n| format!("G:{n}"))
                } else if let Some(f_rest) = rest.strip_prefix('F') {
                    let mut parts = f_rest.split('$');
                    match (parts.next(), parts.next()) {
                        (Some(m), Some(n)) if !m.is_empty() && !n.is_empty() => {
                            Some(format!("F:{m}${n}"))
                        }
                        _ => None,
                    }
                } else {
                    None
                };

                if let Some(key) = scope_key {
                    if let Some((type_part, after_paren)) = rest.split_once("),") {
                        if type_part.contains("}DF") {
                            continue;
                        }
                        let space = match after_paren.as_bytes().first() {
                            Some(b'D') | Some(b'E') | Some(b'G') => Some(MemSpace::Iram),
                            Some(b'F') => Some(MemSpace::Xram),
                            Some(b'C') => Some(MemSpace::Code),
                            _ => None,
                        };
                        if let Some(sp) = space {
                            sym_space.insert(key, (sp, parse_cdb_size(rest)));
                        }
                    }
                }
                continue;
            }

            // 3. 全局与静态函数起止范围 + 全局/文件静态变量地址（支持乱序出现）
            if let Some(rest) = line.strip_prefix("L:G$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u16::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_starts.insert(format!("G:{name}"), addr);
                        var_addrs.push((format!("G:{name}"), name.to_string(), None, addr));
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:XG$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u16::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_ends.insert(format!("G:{name}"), addr);
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:F") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let Ok(addr) = u16::from_str_radix(addr_hex.trim(), 16) {
                        func_starts.insert(format!("F:{meta}"), addr);
                        let mut parts = meta.split('$');
                        if let (Some(m), Some(n)) = (parts.next(), parts.next()) {
                            if !m.is_empty() && !n.is_empty() {
                                var_addrs.push((
                                    format!("F:{m}${n}"),
                                    n.to_string(),
                                    Some(m.to_string()),
                                    addr,
                                ));
                            }
                        }
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:XF") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let Ok(addr) = u16::from_str_radix(addr_hex.trim(), 16) {
                        func_ends.insert(format!("F:{meta}"), addr);
                    }
                }
            }
        }

        // 先筛选出具备已知存储空间的变量并统计同名数量（用于静态变量同名消歧）
        let mut resolved_vars: Vec<(String, Option<String>, MemSpace, u16, u8)> = Vec::new();
        let mut name_counts: HashMap<String, usize> = HashMap::new();
        let mut seen_keys: HashSet<(String, u16)> = HashSet::new();
        for (sym_key, bare_name, mod_name, addr) in var_addrs {
            if let Some(&(space, size)) = sym_space.get(&sym_key) {
                if !seen_keys.insert((sym_key, addr)) {
                    continue;
                }
                *name_counts.entry(bare_name.clone()).or_insert(0) += 1;
                resolved_vars.push((bare_name, mod_name, space, addr, size));
            }
        }

        for (bare_name, mod_name, space, addr, size) in resolved_vars {
            let dup = name_counts.get(&bare_name).copied().unwrap_or(0) > 1;
            let display_name = match (dup, mod_name) {
                (true, Some(m)) => format!("{m}::{bare_name}"),
                _ => bare_name,
            };
            map.globals.push(GlobalVar {
                name: display_name,
                space,
                addr,
                size,
            });
        }

        for (key, start) in func_starts {
            if let Some(&end) = func_ends.get(&key) {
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

    /// 是否未加载任何源码行映射
    pub fn is_empty(&self) -> bool {
        self.addr_lines.is_empty()
    }

    /// 出现在行号映射中的全部源文件（按名称排序、去重）
    pub fn files(&self) -> Vec<String> {
        let mut files: Vec<String> = self.line_to_addr.keys().map(|(f, _)| f.clone()).collect();
        files.sort();
        files.dedup();
        files
    }

    /// 指定文件中可设断点的行及其首个 ROM 地址（按行号升序）
    pub fn line_addrs(&self, file: &str) -> Vec<(u32, u16)> {
        let mut v: Vec<(u32, u16)> = self
            .line_to_addr
            .iter()
            .filter(|((f, _), _)| f == file)
            .map(|((_, line), &addr)| (*line, addr))
            .collect();
        v.sort_unstable();
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CDB: &str = "\
M:main
F:G$main$0_0$0({2}DF,SV:S),Z,0,0,0,0,0
S:G$counter$0_0$0({1}SC:U),E,0,0
L:G$counter$0_0$0:8
L:G$delay$0_0$0:30
L:XG$delay$0_0$0:3F
L:G$main$0_0$0:40
L:XG$main$0_0$0:5F
L:C$main.c$4$0_0$1:30
L:C$main.c$5$1_0$2:34
L:C$main.c$6$1_0$2:3E
L:C$main.c$10$0_0$4:40
L:C$main.c$12$1_0$5:43
L:C$main.c$13$1_0$5:48
L:C$main.c$12$1_0$5:50
";

    #[test]
    fn parse_lines_files_and_lookup() {
        let m = DebugMap::parse_cdb(CDB);
        assert!(!m.is_empty());
        assert_eq!(m.files(), vec!["main.c".to_string()]);
        // 同一行多段代码取最小地址
        assert_eq!(
            m.line_addrs("main.c"),
            vec![
                (4, 0x30),
                (5, 0x34),
                (6, 0x3E),
                (10, 0x40),
                (12, 0x43),
                (13, 0x48)
            ]
        );
        assert_eq!(m.addr_for_line("main.c", 12), Some(0x43));
        assert_eq!(m.lookup_pc(0x49).map(|l| l.line), Some(13));
        assert_eq!(m.lookup_pc(0x52).map(|l| l.line), Some(12));
        // CRT0 区域（不在任何函数范围内）无源码位置
        assert_eq!(m.lookup_pc(0x0010), None);
        assert_eq!(m.globals.len(), 1);
        assert_eq!(m.globals[0].size, 1);
        assert!(DebugMap::default().is_empty());
    }

    #[test]
    fn parse_static_functions_out_of_order_globals_and_sizes() {
        let cdb = "\
L:G$word_var$0_0$0:20
S:G$word_var$0_0$0({2}SI:U),E,0,0
S:G$P1$0_0$0({1}SC:U),I,0,0
L:G$P1$0_0$0:90
S:Fmod$tick$0$0({2}SI:U),E,0,0
L:Fmod$tick$0$0:24
L:Fmod$tick$0$0:24
S:Fmod$shared$0$0({1}SC:U),F,0,0
L:Fmod$shared$0$0:10
S:G$shared$0$0({1}SC:U),E,0,0
L:G$shared$0$0:30
L:Fmod$helper$0$0:80
L:XFmod$helper$0$0:8F
L:C$main.c$3$0_0$1:80
";
        let m = DebugMap::parse_cdb(cdb);
        // SFR (space I) 与 static 函数不计入 Watch；支持 file static 变量、重复去重与同名消歧
        assert_eq!(m.globals.len(), 4);
        assert_eq!(m.globals[0].name, "word_var");
        assert_eq!(m.globals[0].size, 2);
        assert_eq!(m.globals[1].name, "tick");
        assert_eq!(m.globals[1].addr, 0x24);
        assert_eq!(m.globals[1].size, 2);
        assert_eq!(m.globals[2].name, "mod::shared");
        assert_eq!(m.globals[2].space, MemSpace::Xram);
        assert_eq!(m.globals[3].name, "shared");
        assert_eq!(m.globals[3].space, MemSpace::Iram);
        // static 函数范围内 PC 可定位源码行
        assert_eq!(m.lookup_pc(0x84).map(|l| l.line), Some(3));
        assert_eq!(m.lookup_pc(0x90), None);
    }
}
