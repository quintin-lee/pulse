use std::collections::{BTreeMap, BTreeSet};

/// C/Rust 源码位置（文件 + 行号）
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SourceLoc {
    pub file: String,
    pub line: u32,
}

/// 源码级单步模式
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceStepMode {
    /// 步入：进入下一条语句对应的任何指令（包括函数调用内部）
    Into,
    /// 步过：执行完当前语句，不进入子函数
    Over,
    /// 跳出：直到当前函数返回
    Out,
}

/// 变量所在存储区
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemSpace {
    Iram,  // 8051 IRAM 直接寻址区
    Xram,  // 8051 外部 RAM
    Code,  // 8051 Code ROM
    Sram,  // 32-bit SRAM / DRAM
    Flash, // 32-bit Flash / ROM
    Mmio,  // 外设寄存器区
}

/// 全局变量地址（供 Watch 窗口实时读取）
#[derive(Debug, Clone)]
pub struct GlobalVar {
    pub name: String,
    pub space: MemSpace,
    pub addr: u32,
    pub size: u8,
}

/// 局部变量所在位置（支持 8051 SDCC 与 32 位 DWARF 编码）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalVarLocation {
    /// 8051 IRAM 直接地址
    Direct(u32),
    /// 8051 XRAM 外部地址
    Xram(u32),
    /// 32 位 SRAM / 全局内存地址
    Sram(u32),
    /// 8051 寄存器列表（如 [r6, r7]，按小端字节序拼接）
    Regs(Vec<u8>),
    /// 32 位通用寄存器编号（ARM R0..R15 / RISC-V x0..x31）
    Reg32(u8),
    /// 相对帧基址/栈指针偏移（如 DWARF DW_OP_fbreg）
    FbReg(i32),
}

/// 局部变量 / 函数形参调试符号
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalVar {
    pub name: String,
    pub func: String,
    pub location: LocalVarLocation,
    pub size: u8,
    pub is_param: bool,
}

/// 函数符号范围（供地址标注、反汇编与调用定位使用）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FuncSymbol {
    pub name: String,
    pub start: u32,
    pub end: u32,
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

/// 调试信息映射表（同时服务 SDCC .cdb 与 ELF/DWARF 32 位地址）
#[derive(Debug, Default)]
pub struct DebugMap {
    /// 按指令起始地址升序排列，支持二分定位任意 PC 所属源码行
    addr_lines: Vec<(u32, SourceLoc)>,
    /// 反向映射：(file, line) -> 首个指令地址（前端点击源码行号设断点用）
    line_to_addr: BTreeMap<(String, u32), u32>,
    /// 函数符号及地址范围表（防止 CRT0 等无源码区误匹配，同时提供符号标注）
    funcs: Vec<FuncSymbol>,
    /// 全局变量地址表
    pub globals: Vec<GlobalVar>,
    /// 函数局部变量与形参表
    pub locals: Vec<LocalVar>,
}

/// 解析 SDCC `.cdb` 局部变量记录的 `mod.func$var$scope`，返回 `(func_name, var_name)`。
/// 过滤掉 `sloc*` 等编译器临时槽位。
fn parse_cdb_local_key(meta: &str) -> Option<(String, String)> {
    let mut parts = meta.split('$');
    let mod_func = parts.next()?;
    let var_name = parts.next()?;
    if var_name.is_empty() || var_name.starts_with("sloc") {
        return None;
    }
    let func_name = mod_func.rsplit('.').next().unwrap_or(mod_func);
    if func_name.is_empty() {
        return None;
    }
    Some((func_name.to_string(), var_name.to_string()))
}

/// 解析 SDCC `.cdb` 寄存器列表 `[r6,r7]` -> `[6, 7]`
fn parse_cdb_reg_list(after_paren: &str) -> Vec<u8> {
    let Some(start) = after_paren.find('[') else {
        return Vec::new();
    };
    let rest = &after_paren[start + 1..];
    let Some(end) = rest.find(']') else {
        return Vec::new();
    };
    let inner = rest[..end].trim();
    if inner.is_empty() {
        return Vec::new();
    }
    let mut regs = Vec::new();
    for tok in inner.split(',') {
        let t = tok.trim();
        if let Some(num_s) = t.strip_prefix('r').or_else(|| t.strip_prefix('R')) {
            if let Ok(r) = num_s.parse::<u8>() {
                if r < 8 {
                    regs.push(r);
                }
            }
        }
    }
    regs
}

impl DebugMap {
    /// 解析 SDCC --debug 生成的 .cdb 文件文本
    pub fn parse_cdb(cdb: &str) -> Self {
        let mut map = Self::default();
        let mut sym_space: BTreeMap<String, (MemSpace, u8)> = BTreeMap::new();
        let mut local_pending: BTreeMap<String, (String, String, MemSpace, u8)> = BTreeMap::new();
        let mut local_addrs: Vec<(String, u32)> = Vec::new();
        let mut seen_reg_locals: BTreeSet<(String, String, Vec<u8>)> = BTreeSet::new();
        let mut var_addrs: Vec<(String, String, Option<String>, u32)> = Vec::new();
        let mut func_starts: BTreeMap<String, u32> = BTreeMap::new();
        let mut func_ends: BTreeMap<String, u32> = BTreeMap::new();

        for raw in cdb.lines() {
            let line = raw.trim();

            if let Some(rest) = line.strip_prefix("L:C$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    let parts: Vec<&str> = meta.split('$').collect();
                    if parts.len() >= 2 {
                        if let (Ok(line_no), Ok(addr)) = (
                            parts[1].parse::<u32>(),
                            u32::from_str_radix(addr_hex.trim(), 16),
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

            if let Some(rest) = line.strip_prefix("S:") {
                if let Some(l_rest) = rest.strip_prefix('L') {
                    if let Some((type_part, after_paren)) = l_rest.split_once("),") {
                        if let Some(meta) = type_part.split("({").next() {
                            if let Some((func_name, var_name)) = parse_cdb_local_key(meta) {
                                let size = parse_cdb_size(l_rest);
                                match after_paren.as_bytes().first() {
                                    Some(b'R') => {
                                        let regs = parse_cdb_reg_list(after_paren);
                                        if !regs.is_empty()
                                            && seen_reg_locals.insert((
                                                func_name.clone(),
                                                var_name.clone(),
                                                regs.clone(),
                                            ))
                                        {
                                            map.locals.push(LocalVar {
                                                name: var_name,
                                                func: func_name,
                                                location: LocalVarLocation::Regs(regs),
                                                size,
                                                is_param: false,
                                            });
                                        }
                                    }
                                    Some(b'D') | Some(b'E') | Some(b'G') => {
                                        local_pending.insert(
                                            meta.to_string(),
                                            (func_name, var_name, MemSpace::Iram, size),
                                        );
                                    }
                                    Some(b'F') => {
                                        local_pending.insert(
                                            meta.to_string(),
                                            (func_name, var_name, MemSpace::Xram, size),
                                        );
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    continue;
                }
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

            if let Some(rest) = line.strip_prefix("L:G$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u32::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_starts.insert(format!("G:{name}"), addr);
                        var_addrs.push((format!("G:{name}"), name.to_string(), None, addr));
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:XG$") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let (Some(name), Ok(addr)) = (
                        meta.split('$').next(),
                        u32::from_str_radix(addr_hex.trim(), 16),
                    ) {
                        func_ends.insert(format!("G:{name}"), addr);
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:F") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let Ok(addr) = u32::from_str_radix(addr_hex.trim(), 16) {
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
                    if let Ok(addr) = u32::from_str_radix(addr_hex.trim(), 16) {
                        func_ends.insert(format!("F:{meta}"), addr);
                    }
                }
            } else if let Some(rest) = line.strip_prefix("L:L") {
                if let Some((meta, addr_hex)) = rest.split_once(':') {
                    if let Ok(addr) = u32::from_str_radix(addr_hex.trim(), 16) {
                        local_addrs.push((meta.to_string(), addr));
                    }
                }
            }
        }

        let mut seen_locals: BTreeSet<(String, String, u32)> = BTreeSet::new();
        for (meta, addr) in local_addrs {
            if let Some((func_name, var_name, space, size)) = local_pending.get(&meta) {
                if !seen_locals.insert((func_name.clone(), var_name.clone(), addr)) {
                    continue;
                }
                let location = match space {
                    MemSpace::Xram => LocalVarLocation::Xram(addr),
                    _ => LocalVarLocation::Direct(addr),
                };
                map.locals.push(LocalVar {
                    name: var_name.clone(),
                    func: func_name.clone(),
                    location,
                    size: *size,
                    is_param: false,
                });
            }
        }

        let mut resolved_vars: Vec<(String, Option<String>, MemSpace, u32, u8)> = Vec::new();
        let mut name_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut seen_keys: BTreeSet<(String, u32)> = BTreeSet::new();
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
                    let display_name = if let Some(g_name) = key.strip_prefix("G:") {
                        g_name.split('$').next().unwrap_or(g_name).to_string()
                    } else if let Some(f_rest) = key.strip_prefix("F:") {
                        let mut parts = f_rest.split('$');
                        match (parts.next(), parts.next()) {
                            (Some(_m), Some(n)) if !n.is_empty() => n.to_string(),
                            _ => f_rest.to_string(),
                        }
                    } else {
                        key
                    };
                    map.add_func_symbol(display_name, start, end);
                }
            }
        }

        map.finalize();
        map
    }

    pub fn add_line(&mut self, addr: u32, file: String, line: u32) {
        let loc = SourceLoc { file, line };
        self.addr_lines.push((addr, loc.clone()));
        self.line_to_addr
            .entry((loc.file, loc.line))
            .and_modify(|a| *a = (*a).min(addr))
            .or_insert(addr);
    }

    pub fn add_func_range(&mut self, start: u32, end: u32) {
        self.add_func_symbol("", start, end);
    }

    pub fn add_func_symbol(&mut self, name: impl Into<String>, start: u32, end: u32) {
        if end >= start {
            self.funcs.push(FuncSymbol {
                name: name.into(),
                start,
                end,
            });
        }
    }

    pub fn add_global(&mut self, var: GlobalVar) {
        self.globals.push(var);
    }

    pub fn add_local(&mut self, var: LocalVar) {
        self.locals.push(var);
    }

    /// 返回指定函数名对应的全部局部变量与形参符号
    pub fn locals_for_func(&self, func: &str) -> Vec<&LocalVar> {
        self.locals.iter().filter(|v| v.func == func).collect()
    }

    pub fn finalize(&mut self) {
        self.addr_lines.sort_by_key(|(addr, _)| *addr);
    }

    /// 将当前 PC 映射到对应的源码文件与行号。
    /// 若 PC 位于 CRT0 启动代码等无源码区则返回 None。
    pub fn lookup_pc(&self, pc: u32) -> Option<&SourceLoc> {
        if !self.funcs.is_empty() && !self.funcs.iter().any(|f| pc >= f.start && pc <= f.end) {
            return None;
        }
        let idx = self.addr_lines.partition_point(|(addr, _)| *addr <= pc);
        if idx == 0 {
            None
        } else {
            Some(&self.addr_lines[idx - 1].1)
        }
    }

    /// 查找 PC 所属函数符号名及函数内偏移（优先选择范围最紧凑的符号）
    pub fn lookup_func(&self, pc: u32) -> Option<(&str, u32)> {
        self.funcs
            .iter()
            .filter(|f| !f.name.is_empty() && pc >= f.start && pc <= f.end)
            .min_by_key(|f| f.end - f.start)
            .map(|f| (f.name.as_str(), pc - f.start))
    }

    /// 精确匹配函数入口地址对应的符号名（用于反汇编行首函数标签）
    pub fn func_at_start(&self, addr: u32) -> Option<&str> {
        self.funcs
            .iter()
            .find(|f| !f.name.is_empty() && f.start == addr)
            .map(|f| f.name.as_str())
    }

    /// 判断地址是否落入任意已知函数范围内（用于调用栈回溯合法性验证）
    pub fn has_func_containing(&self, pc: u32) -> bool {
        self.funcs.iter().any(|f| pc >= f.start && pc <= f.end)
    }

    /// 是否存在带范围的函数符号表
    pub fn has_funcs(&self) -> bool {
        !self.funcs.is_empty()
    }

    /// 前端点击源码某行时，查询对应的指令断点地址
    pub fn addr_for_line(&self, file: &str, line: u32) -> Option<u32> {
        self.line_to_addr.get(&(file.to_string(), line)).copied()
    }

    /// 是否存在任何源码行号映射（用于源码单步判定）
    pub fn has_line_info(&self) -> bool {
        !self.addr_lines.is_empty()
    }

    /// 是否完全未加载任何调试信息（行号映射、函数符号、全局变量与局部变量均为空）
    pub fn is_empty(&self) -> bool {
        self.addr_lines.is_empty()
            && self.funcs.is_empty()
            && self.globals.is_empty()
            && self.locals.is_empty()
    }

    /// 构造指定 PC / SP 对应的调用栈帧（供各架构 `call_stack` 复用）
    pub fn make_call_frame(&self, pc: u32, sp: u32) -> crate::machine::CallFrame {
        let (func, offset) = self
            .lookup_func(pc)
            .map(|(n, o)| (n.to_string(), o))
            .unwrap_or_default();
        let (file, line) = self
            .lookup_pc(pc)
            .map(|l| (l.file.clone(), l.line))
            .unwrap_or_default();
        crate::machine::CallFrame {
            pc,
            sp,
            func,
            offset,
            file,
            line,
        }
    }

    /// 出现在行号映射中的全部源文件（按名称排序、去重）
    pub fn files(&self) -> Vec<String> {
        let mut files: Vec<String> = self.line_to_addr.keys().map(|(f, _)| f.clone()).collect();
        files.sort();
        files.dedup();
        files
    }

    /// 指定文件中可设断点的行及其首个指令地址（按行号升序）
    pub fn line_addrs(&self, file: &str) -> Vec<(u32, u32)> {
        let mut v: Vec<(u32, u32)> = self
            .line_to_addr
            .iter()
            .filter(|((f, _), _)| f == file)
            .map(|((_, line), &addr)| (*line, addr))
            .collect();
        v.sort_unstable();
        v
    }

    /// 导出与桌面端 `DebugInfoDto` 同构的调试信息 JSON（零外部依赖）
    pub fn to_debug_info_json(&self) -> String {
        use core::fmt::Write as _;

        let mut out = String::from("{\"source\":null,\"files\":[");
        for (idx, name) in self.files().into_iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":\"");
            crate::arch::push_json_escaped(&mut out, &name);
            out.push_str("\",\"path\":null,\"text\":null,\"lines\":[");
            for (li, (line, addr)) in self.line_addrs(&name).into_iter().enumerate() {
                if li > 0 {
                    out.push(',');
                }
                let _ = write!(out, "[{line},{addr}]");
            }
            out.push_str("]}");
        }
        out.push_str("]}");
        out
    }

    /// 导出全局变量表 TSV：`"name\tspace\taddr_hex\tsize\n"`
    pub fn globals_tsv(&self) -> String {
        use core::fmt::Write as _;
        let mut out = String::new();
        for g in &self.globals {
            let sp = match g.space {
                MemSpace::Iram => "iram",
                MemSpace::Xram => "xram",
                MemSpace::Code => "rom",
                MemSpace::Sram => "sram",
                MemSpace::Flash => "flash",
                MemSpace::Mmio => "mmio",
            };
            let _ = writeln!(out, "{}\t{}\t{:04X}\t{}", g.name, sp, g.addr, g.size);
        }
        out
    }

    /// 对 32 位架构（ARM Cortex-M / RISC-V）的指定函数局部变量求值：
    /// 统一处理 `Sram`、`FbReg` 与 `Reg32` 三类位置描述。
    pub fn eval_locals_32(
        &self,
        func: &str,
        fp_base: u32,
        reg_prefix: char,
        mut read_sram_le: impl FnMut(u32, u8) -> Option<u32>,
        mut read_reg: impl FnMut(u8) -> Option<u32>,
    ) -> Vec<crate::machine::LocalVarValue> {
        let mut out = Vec::new();
        for v in self.locals_for_func(func) {
            let (loc_str, value) = match &v.location {
                LocalVarLocation::Sram(addr) => {
                    (format!("sram:0x{addr:08X}"), read_sram_le(*addr, v.size))
                }
                LocalVarLocation::FbReg(off) => {
                    let addr = (fp_base as i64 + *off as i64) as u32;
                    (format!("fp{off:+}"), read_sram_le(addr, v.size))
                }
                LocalVarLocation::Reg32(r) => (format!("{reg_prefix}{r}"), read_reg(*r)),
                _ => continue,
            };
            out.push(crate::machine::LocalVarValue {
                name: v.name.clone(),
                location: loc_str,
                size: v.size,
                value,
                is_param: v.is_param,
            });
        }
        out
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
        assert_eq!(m.lookup_pc(0x0010), None);
        assert_eq!(m.func_at_start(0x40), Some("main"));
        assert_eq!(m.lookup_func(0x49), Some(("main", 9)));
        assert_eq!(m.lookup_func(0x34), Some(("delay", 4)));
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
        assert_eq!(m.lookup_pc(0x84).map(|l| l.line), Some(3));
        assert_eq!(m.lookup_pc(0x90), None);
    }

    #[test]
    fn supports_32bit_addresses() {
        let mut m = DebugMap::default();
        m.add_func_symbol("reset_handler", 0x0800_0100, 0x0800_0200);
        m.add_line(0x0800_0104, "src/main.c".into(), 12);
        m.add_line(0x0800_0110, "src/main.c".into(), 15);
        m.finalize();

        assert_eq!(m.lookup_pc(0x0800_0108).map(|l| l.line), Some(12));
        assert_eq!(m.func_at_start(0x0800_0100), Some("reset_handler"));
        assert_eq!(m.lookup_func(0x0800_0108), Some(("reset_handler", 8)));
        assert_eq!(m.addr_for_line("src/main.c", 15), Some(0x0800_0110));
    }

    #[test]
    fn parses_sdcc_local_variables_and_registers() {
        let cdb = "\
S:Ldemo.main$count$1_0$10({2}SI:U),R,0,0,[r6,r7]
S:Ldemo.ee_read$buf$1_0$20({3}DG,SC:U),E,0,0
S:Ldemo.ee_read$sloc0$0_1$0({1}:U),E,0,0
S:Ldemo.lcd_cmd$cmd$1_0$30({1}SC:U),R,0,0,[]
S:Ldemo.page_test$tmp$1_0$40({1}SC:U),F,0,0
S:Ldemo.main$dup$4_0$47({1}SC:U),R,0,0,[r6]
S:Ldemo.main$dup$4_0$51({1}SC:U),R,0,0,[r6]
L:Ldemo.ee_read$buf$1_0$20:25
L:Ldemo.ee_read$sloc0$0_1$0:29
L:Ldemo.page_test$tmp$1_0$40:100
";
        let m = DebugMap::parse_cdb(cdb);
        let main_locals = m.locals_for_func("main");
        assert_eq!(main_locals.len(), 2);
        assert_eq!(main_locals[0].name, "count");
        assert_eq!(main_locals[0].location, LocalVarLocation::Regs(vec![6, 7]));
        assert_eq!(main_locals[0].size, 2);
        assert_eq!(main_locals[1].name, "dup");
        assert_eq!(main_locals[1].location, LocalVarLocation::Regs(vec![6]));

        let ee_locals = m.locals_for_func("ee_read");
        assert_eq!(ee_locals.len(), 1);
        assert_eq!(ee_locals[0].name, "buf");
        assert_eq!(ee_locals[0].location, LocalVarLocation::Direct(0x25));

        let page_locals = m.locals_for_func("page_test");
        assert_eq!(page_locals.len(), 1);
        assert_eq!(page_locals[0].location, LocalVarLocation::Xram(0x100));

        assert!(m.locals_for_func("lcd_cmd").is_empty());
    }

    #[test]
    fn distinguishes_line_info_from_symbol_only_debug_map() {
        let mut m = DebugMap::default();
        assert!(m.is_empty());
        assert!(!m.has_line_info());
        m.add_func_symbol("foo", 0x0800_0100, 0x0800_0120);
        assert!(!m.is_empty());
        assert!(!m.has_line_info());
        m.addr_lines.push((
            0x0800_0100,
            SourceLoc {
                file: "main.c".into(),
                line: 1,
            },
        ));
        assert!(m.has_line_info());
    }

    #[test]
    fn exports_debug_info_json_with_escaped_names() {
        let mut m = DebugMap::default();
        m.add_line(0x100, "dir\\a\"b.c".into(), 10);
        m.add_line(0x104, "dir\\a\"b.c".into(), 12);
        let json = m.to_debug_info_json();
        assert_eq!(
            json,
            "{\"source\":null,\"files\":[{\"name\":\"dir\\\\a\\\"b.c\",\"path\":null,\"text\":null,\"lines\":[[10,256],[12,260]]}]}"
        );
    }

    #[test]
    fn globals_tsv_formats_all_mem_spaces() {
        let mut m = DebugMap::default();
        for (name, space, addr, size) in [
            ("g_iram", MemSpace::Iram, 0x20, 1),
            ("g_xram", MemSpace::Xram, 0x0100, 2),
            ("g_rom", MemSpace::Code, 0x0040, 1),
            ("g_sram", MemSpace::Sram, 0x2000_0010, 4),
            ("g_flash", MemSpace::Flash, 0x0800_0200, 4),
            ("g_mmio", MemSpace::Mmio, 0x4001_0000, 4),
        ] {
            m.globals.push(GlobalVar {
                name: name.into(),
                space,
                addr,
                size,
            });
        }
        assert_eq!(
            m.globals_tsv(),
            "g_iram\tiram\t0020\t1\n\
             g_xram\txram\t0100\t2\n\
             g_rom\trom\t0040\t1\n\
             g_sram\tsram\t20000010\t4\n\
             g_flash\tflash\t8000200\t4\n\
             g_mmio\tmmio\t40010000\t4\n"
        );
    }

    #[test]
    fn eval_locals_32_handles_sram_fbreg_reg32_and_skips_8051_locs() {
        let m = DebugMap {
            locals: vec![
                LocalVar {
                    name: "s".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::Sram(0x2000_0010),
                    size: 4,
                    is_param: false,
                },
                LocalVar {
                    name: "p".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::FbReg(-4),
                    size: 4,
                    is_param: true,
                },
                LocalVar {
                    name: "q".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::FbReg(8),
                    size: 2,
                    is_param: false,
                },
                LocalVar {
                    name: "r".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::Reg32(10),
                    size: 4,
                    is_param: true,
                },
                LocalVar {
                    name: "ignored_direct".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::Direct(0x25),
                    size: 1,
                    is_param: false,
                },
                LocalVar {
                    name: "ignored_regs".into(),
                    func: "foo".into(),
                    location: LocalVarLocation::Regs(vec![6, 7]),
                    size: 2,
                    is_param: false,
                },
            ],
            ..Default::default()
        };

        let locals = m.eval_locals_32(
            "foo",
            0x2000_1000,
            'x',
            |addr, size| Some(addr.wrapping_add(size as u32)),
            |r| (r == 10).then_some(0xDEAD_BEEF),
        );
        assert_eq!(locals.len(), 4);
        assert_eq!(locals[0].name, "s");
        assert_eq!(locals[0].location, "sram:0x20000010");
        assert_eq!(locals[0].value, Some(0x2000_0014));
        assert_eq!(locals[1].name, "p");
        assert_eq!(locals[1].location, "fp-4");
        assert_eq!(locals[1].value, Some(0x2000_1000));
        assert!(locals[1].is_param);
        assert_eq!(locals[2].name, "q");
        assert_eq!(locals[2].location, "fp+8");
        assert_eq!(locals[2].value, Some(0x2000_100A));
        assert_eq!(locals[3].name, "r");
        assert_eq!(locals[3].location, "x10");
        assert_eq!(locals[3].value, Some(0xDEAD_BEEF));

        let arm_locals = m.eval_locals_32("foo", 0x2000_1000, 'r', |_, _| None, |_| None);
        assert_eq!(arm_locals[3].location, "r10");
        assert_eq!(arm_locals[3].value, None);
    }

    #[test]
    fn is_empty_includes_locals_and_make_call_frame_resolves_symbol() {
        let mut dbg = DebugMap::default();
        assert!(dbg.is_empty());
        dbg.add_local(LocalVar {
            name: "x".to_string(),
            func: "foo".to_string(),
            location: LocalVarLocation::Reg32(0),
            size: 4,
            is_param: false,
        });
        assert!(!dbg.is_empty());

        dbg.add_func_symbol("foo", 0x0800_0100, 0x0800_0120);
        dbg.add_line(0x0800_0108, "main.c".to_string(), 42);
        dbg.finalize();
        let frame = dbg.make_call_frame(0x0800_0108, 0x2000_1000);
        assert_eq!(frame.func, "foo");
        assert_eq!(frame.offset, 8);
        assert_eq!(frame.file, "main.c");
        assert_eq!(frame.line, 42);
        assert_eq!(frame.sp, 0x2000_1000);
    }
}
