use pulse51_core::{debug_map::SourceStepMode, Simulator};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSimulator {
    sim: Simulator,
}

#[wasm_bindgen]
impl WasmSimulator {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            sim: Simulator::new(),
        }
    }

    pub fn list_mcu_profiles(&self) -> String {
        Simulator::profiles_json()
    }

    pub fn get_mcu_profile(&self) -> String {
        self.sim.profile_json()
    }

    pub fn set_mcu_model(&mut self, model_id: &str) -> Result<String, JsValue> {
        self.sim
            .select_mcu(model_id)
            .map(|p| p.to_json())
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn reset(&mut self) {
        self.sim.reset();
    }

    pub fn load_hex(&mut self, hex: &str) -> Result<usize, JsValue> {
        self.sim
            .load_hex(hex)
            .map_err(|e| JsValue::from_str(&format!("Intel HEX 解析错误: {:?}", e)))
    }

    pub fn set_breakpoint(&mut self, addr: u16, enabled: bool) {
        self.sim.set_breakpoint(addr, enabled);
    }

    /// 供前端虚拟按键 / 开关设置外部引脚电平（port: 0..=3 对应 P0..P3）
    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        self.sim.set_port_external_in(port, value);
    }

    /// 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下）
    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        self.sim.set_port_keypad_mask(port, mask);
    }

    /// 宿主机串口终端批量注入字节到单片机 RX FIFO，返回成功入队字节数
    pub fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize {
        self.sim.uart_rx_bytes(bytes)
    }

    /// 单步执行一条指令（调试模式用）
    pub fn step(&mut self) -> u8 {
        self.sim.step()
    }

    /// 帧批处理入口：全速运行 budget 个机器周期
    pub fn run_frame(&mut self, budget: u64) -> u8 {
        self.sim.run_frame(budget)
    }

    /// 导出 404 字节紧凑状态快照（小端序）
    pub fn take_snapshot(&mut self) -> Vec<u8> {
        let frame = self.sim.take_frame();
        frame[..404].to_vec()
    }

    /// 导出本帧所有事件（每条 8 字节，小端序）
    pub fn take_events(&mut self) -> Vec<u8> {
        let frame = self.sim.take_frame();
        frame[404..].to_vec()
    }

    /// 统一帧传输：一次调用返回 [快照 404B | 事件 N×8B]，与 Tauri 协议完全一致
    pub fn take_frame(&mut self) -> Vec<u8> {
        self.sim.take_frame()
    }

    /// 暂停态调试改值：写 IRAM / SFR / XRAM / PC 指定地址。
    /// space: 0=iram, 1=sfr, 2=xram, 3=pc
    pub fn write_register_or_mem(&mut self, space: u8, addr: u16, value: u16) {
        self.sim.write_register_or_mem(space, addr, value);
    }

    /// 读取 ROM / XRAM 指定区域，供内存查看器使用。
    pub fn read_memory(&self, space: u8, addr: u16, len: u16) -> Vec<u8> {
        self.sim.read_memory(space, addr, len)
    }

    /// 解析 SDCC .cdb 文本，供前端拖入 .cdb 文件时调用。
    pub fn load_cdb(&mut self, cdb: &str) {
        self.sim.load_cdb(cdb);
    }

    /// 当前 PC 对应的 C 源码位置（TSV：file\tline，无则空串）
    pub fn lookup_pc(&self, pc: u16) -> String {
        match self.sim.lookup_pc(pc) {
            Some(loc) => format!("{}\t{}", loc.file, loc.line),
            None => String::new(),
        }
    }

    /// 前端点击 C 源码行设/取消断点，返回绑定 ROM 地址（无映射则 0xFFFF 表示失败）
    pub fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> u16 {
        self.sim
            .toggle_source_breakpoint(file, line, enabled)
            .unwrap_or(0xFFFF)
    }

    /// C 源码级单步：mode = 0 into / 1 over / 2 out，返回 0=BudgetReached 1=BreakpointHit
    pub fn step_source(&mut self, mode: u8) -> u8 {
        let m = match mode {
            1 => SourceStepMode::Over,
            2 => SourceStepMode::Out,
            _ => SourceStepMode::Into,
        };
        self.sim.step_source(m, 2_000_000)
    }

    /// 返回 .cdb 解析出的全局变量表（TSV：name\tspace\taddr\tsize）
    pub fn get_globals(&self) -> String {
        self.sim.get_globals_tsv()
    }

    /// 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本
    pub fn disassemble(&self, start_pc: u16, count: usize) -> String {
        self.sim.disassemble(start_pc, count)
    }

    /// 设置晶振频率（Hz）：外部总线器件据此换算 µs 时隙与 RTC 走时
    pub fn set_clock_hz(&mut self, hz: u32) {
        self.sim.set_clock_hz(hz);
    }

    /// 替换全部外部总线器件：换行分隔，行序即器件索引；空串 = 卸载
    pub fn set_bus_devices(&mut self, spec: &str) {
        self.sim.set_bus_devices(spec);
    }

    /// 设置外部总线器件参数（ds18b20 `temp_mc` / ds1302 `epoch` / at24c02 `clear`）
    pub fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        self.sim.set_bus_device_param(index, key, value);
    }

    /// 查询外部总线器件状态串（分号分隔 key=value），索引无效返回空串
    pub fn get_bus_device_state(&mut self, index: usize) -> String {
        self.sim.bus_device_state(index)
    }
}

impl Default for WasmSimulator {
    fn default() -> Self {
        Self::new()
    }
}
