use pulse_sim::{debug_map::SourceStepMode, FirmwareImage, PinLevel, SimSession, Simulator};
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

    /// 统一多格式固件加载：format = "ihx" | "hex" | "elf" | "bin" | "esp-flash"
    pub fn load_firmware_bytes(
        &mut self,
        format: &str,
        data: &[u8],
        base_addr: u32,
    ) -> Result<usize, JsValue> {
        let image = FirmwareImage::from_bytes(format, data, base_addr)
            .map_err(|e| JsValue::from_str(&e))?;
        self.sim
            .load_firmware(image)
            .map_err(|e| JsValue::from_str(&format!("{e}")))
    }

    pub fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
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

    /// 通用单引脚电平/模拟输入（level: 0=Low, 1=High, 2=Floating, 3=Analog）
    pub fn set_pin_input(&mut self, pin_id: u16, level: u8, analog_mv: u16) {
        self.sim
            .set_pin_input(pin_id, PinLevel::from_raw(level, analog_mv));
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

    /// 统一 Wire v2 帧传输：一次调用返回 [32B 公共头 | TLV | 12B EventV2]
    pub fn take_frame(&mut self) -> Vec<u8> {
        self.sim.take_frame()
    }

    /// 无副作用读取当前 Wire v2 快照帧（不清空待消费事件，供 fetchFrame/面板刷新使用）
    pub fn peek_frame(&mut self) -> Vec<u8> {
        self.sim.peek_frame()
    }

    /// 暂停态调试改值：写 IRAM / SFR / XRAM / PC 指定地址。
    /// space: 0=iram, 1=sfr, 2=xram, 3=pc
    pub fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        self.sim.write_register_or_mem(space, addr, value);
    }

    /// 读取 ROM / XRAM 指定区域，供内存查看器使用。
    pub fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        self.sim.read_memory(space, addr, len)
    }

    /// 解析 SDCC .cdb 文本，供前端拖入 .cdb 文件时调用。
    pub fn load_cdb(&mut self, cdb: &str) {
        self.sim.load_cdb(cdb);
    }

    /// 当前 PC 对应的源码位置（TSV：file\tline，无则空串）
    pub fn lookup_pc(&self, pc: u32) -> String {
        match self.sim.lookup_pc(pc) {
            Some(loc) => format!("{}\t{}", loc.file, loc.line),
            None => String::new(),
        }
    }

    /// 前端点击源码行设/取消断点，返回绑定 ROM/Flash 地址（无映射则 0xFFFFFFFF 表示失败）
    pub fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> u32 {
        self.sim
            .toggle_source_breakpoint(file, line, enabled)
            .unwrap_or(u32::MAX)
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

    /// 导出与桌面端 DebugInfoDto 同构的调试信息 JSON（供 Web/WASM ELF/DWARF 源码调试使用）
    pub fn get_debug_info_json(&self) -> String {
        self.sim.debug_info_json()
    }

    /// 返回当前调用栈（TSV：pc_hex\tsp_hex\tfunc\toffset\tfile\tline）
    pub fn get_call_stack(&self) -> String {
        self.sim.get_call_stack_tsv()
    }

    /// 返回指定帧局部变量实时值（TSV：name\tlocation\tsize\tvalue_hex\tis_param）
    pub fn get_frame_locals(&self, frame_idx: usize) -> String {
        self.sim.get_frame_locals_tsv(frame_idx)
    }

    /// 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本
    pub fn disassemble(&self, start_pc: u32, count: usize) -> String {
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

    /// 运行时加载声明式 JSON 外设插件（`kind`: `"i2c"` 或 `"pin"`）
    pub fn load_declarative_plugin(&mut self, manifest_json: &str) -> Result<String, JsValue> {
        self.sim
            .load_declarative_plugin(manifest_json)
            .map_err(|e| JsValue::from_str(&e))
    }

    /// 查询当前已挂载的外设插件 JSON 数组
    pub fn list_loaded_plugins(&self) -> String {
        self.sim.list_loaded_plugins_json()
    }

    /// 清空所有动态挂载的外设插件
    pub fn clear_plugins(&mut self) {
        self.sim.clear_plugins();
    }

    /// 绑定 SPI 彩色 TFT 显示屏（cs_pin/rst_pin/bl_pin < 0 表示未连接）
    #[allow(clippy::too_many_arguments)]
    pub fn attach_tft(
        &mut self,
        controller: &str,
        width: u16,
        height: u16,
        x_offset: u16,
        y_offset: u16,
        round: bool,
        spi_channel: u8,
        dc_pin: u8,
        cs_pin: i16,
        rst_pin: i16,
        bl_pin: i16,
    ) {
        self.sim
            .attach_tft(pulse_sim::display::SpiTftBinding::from_raw_params(
                controller,
                width,
                height,
                x_offset,
                y_offset,
                round,
                spi_channel,
                dc_pin,
                cs_pin,
                rst_pin,
                bl_pin,
            ));
    }

    /// 解绑当前 TFT 显示屏
    pub fn detach_tft(&mut self) {
        self.sim.detach_tft();
    }

    /// 取出当前 TFT 脏矩形 RGBA 帧：8 字节头 [x, y, w, h] (u16 LE) + RGBA8888；无变化返回空数组
    pub fn take_tft_dirty_frame(&mut self) -> Vec<u8> {
        self.sim
            .take_tft_dirty_rgba()
            .map(|(rect, rgba)| rect.encode_rgba_frame(&rgba))
            .unwrap_or_default()
    }

    pub fn tft_render_rgba(&self) -> Vec<u8> {
        self.sim.tft_render_rgba().unwrap_or_default()
    }

    pub fn set_semihosting(&mut self, enabled: bool) {
        self.sim.set_semihosting(enabled);
    }

    pub fn take_semihost_output(&mut self) -> Vec<u8> {
        self.sim.take_semihost_output()
    }

    pub fn semihost_exit_code(&self) -> Option<i32> {
        self.sim.semihost_exit_code()
    }

    pub fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        self.sim.set_cycle_accurate_timing(enabled);
    }

    pub fn get_cycle_accurate_timing(&self) -> bool {
        self.sim.cycle_accurate_timing()
    }

    pub fn configure_eth_lan(&mut self, enabled: bool) -> Result<String, JsValue> {
        self.sim
            .configure_eth_lan(enabled)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn configure_sd_image(&mut self, data: &[u8]) -> Result<String, JsValue> {
        self.sim
            .configure_sd_image(Some(data.to_vec()))
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn detach_sd_image(&mut self) {
        let _ = self.sim.configure_sd_image(None);
    }

    pub fn export_sd_image(&self) -> Vec<u8> {
        self.sim.export_sd_image().unwrap_or_default()
    }

    pub fn configure_usb_host(&mut self, mode: &str) -> Result<String, JsValue> {
        self.sim
            .configure_usb_host(mode)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn usb_host_write(&mut self, data: &[u8]) {
        self.sim.usb_host_write(data);
    }

    pub fn usb_host_take_rx(&mut self) -> Vec<u8> {
        self.sim.usb_host_take_rx()
    }

    pub fn configure_camera_bars(
        &mut self,
        width: u16,
        height: u16,
        sensor: &str,
    ) -> Result<String, JsValue> {
        self.sim
            .configure_camera_bars(width, height, sensor)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn configure_camera_ppm(
        &mut self,
        ppm_bytes: &[u8],
        sensor: &str,
    ) -> Result<String, JsValue> {
        self.sim
            .configure_camera_ppm(ppm_bytes, sensor)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn detach_camera(&mut self) {
        self.sim.detach_camera();
    }

    pub fn dcmi_trigger_capture(&mut self) -> bool {
        self.sim.dcmi_trigger_capture()
    }

    pub fn dcmi_preview_frame(&self) -> Vec<u8> {
        self.sim.dcmi_preview_frame()
    }
}

impl Default for WasmSimulator {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_simulator_native_smoke_and_peek_frame_is_non_destructive() {
        let mut sim = WasmSimulator::new();
        assert!(sim.list_mcu_profiles().contains("stc89c52rc"));
        assert!(sim.get_mcu_profile().contains("stc89c52rc"));

        // Trigger a PinChange event via external input on P1.0 (pin_id 8)
        sim.set_pin_input(8, 0, 0);
        let peek1 = sim.peek_frame();
        let peek2 = sim.peek_frame();
        assert_eq!(peek1, peek2);
        let taken = sim.take_frame();
        assert_eq!(taken, peek1);
        // After take_frame drains events, subsequent peek_frame differs (no pending events)
        let after = sim.peek_frame();
        assert!(after.len() <= peek1.len());

        sim.write_register_or_mem(0, 0x20, 0x5A);
        sim.reset();
        assert_eq!(sim.step(), 1);
        assert_eq!(sim.run_frame(4), 0);
        assert_eq!(sim.read_memory(0, 0, 4).len(), 4);

        sim.sim.select_mcu("stm32f103c8t6").unwrap();
        sim.attach_tft("st7789", 8, 8, 0, 0, false, 1, 2, 3, -1, -1);
        let dirty = sim.take_tft_dirty_frame();
        assert!(dirty.len() >= 8);
        assert!(sim.take_tft_dirty_frame().is_empty());
        sim.detach_tft();

        sim.sim.select_mcu("stm32f407zet6").unwrap();
        sim.set_cycle_accurate_timing(true);
        assert!(sim.get_cycle_accurate_timing());
        assert_eq!(
            sim.configure_eth_lan(true).unwrap(),
            "virtual-lan:192.168.1.1"
        );
        assert!(sim.configure_sd_image(&[]).unwrap().contains("size=1024KB"));
        assert_eq!(sim.export_sd_image().len(), 1024 * 1024);
        sim.detach_sd_image();
        assert_eq!(sim.configure_usb_host("cdc").unwrap(), "cdc");
        sim.usb_host_write(b"abc");
        assert!(sim.usb_host_take_rx().is_empty());
        assert_eq!(
            sim.configure_camera_bars(8, 4, "ov7670").unwrap(),
            "bars:8x4"
        );
        assert!(sim.dcmi_trigger_capture());
        assert_eq!(sim.dcmi_preview_frame().len(), 4 + 8 * 4 * 4);
        sim.detach_camera();
    }

    #[test]
    fn wasm_stub_exports_stay_in_sync_with_wasm_simulator() {
        let methods = exported_methods();
        let stub_src = include_str!("../../../apps/desktop/wasm-stub/pulse_wasm.ts");
        assert!(
            methods.len() >= 30,
            "expected >=30 exported WasmSimulator methods, found {}",
            methods.len()
        );
        for m in methods {
            assert!(
                stub_src.contains(&format!("{m}(")),
                "apps/desktop/wasm-stub/pulse_wasm.ts is missing WasmSimulator::{m}"
            );
        }
    }

    /// Guard: the committed `apps/web/src/wasm/pulse_wasm.d.ts` must expose every
    /// `#[wasm_bindgen]` method of `WasmSimulator`. The `.d.ts` is generated by
    /// `wasm-pack` (see `pnpm build:wasm`); if you add/rename a `pub fn` here
    /// without regenerating, this test fails and you must run `pnpm build:wasm`
    /// and commit the refreshed `pulse_wasm.d.ts`. This catches the drift where
    /// `sim.worker.ts` calls a method the stale `.d.ts` doesn't declare
    /// (surfacing locally as TS2339).
    #[test]
    fn committed_wasm_dts_exposes_all_wasm_simulator_methods() {
        let dts = include_str!("../../../apps/web/src/wasm/pulse_wasm.d.ts");
        let methods = exported_methods();
        assert!(
            methods.len() >= 30,
            "expected >=30 exported WasmSimulator methods, found {}",
            methods.len()
        );
        let mut missing = Vec::new();
        for m in methods {
            // wasm-pack emits each method as `name(` in the class body.
            if !dts.contains(&format!("{m}(")) {
                missing.push(m);
            }
        }
        assert!(
            missing.is_empty(),
            "apps/web/src/wasm/pulse_wasm.d.ts is stale: missing {} method(s) {}. \
             Run `pnpm build:wasm` and commit the regenerated pulse_wasm.d.ts.",
            missing.len(),
            missing.join(", ")
        );
    }

    /// Extract the exported method names (everything except the constructor `new`)
    /// from the `#[wasm_bindgen] impl WasmSimulator` block.
    fn exported_methods() -> Vec<&'static str> {
        let lib_src = include_str!("lib.rs");
        let impl_start = lib_src
            .find("impl WasmSimulator")
            .expect("impl WasmSimulator not found");
        let impl_end = lib_src[impl_start..]
            .find("impl Default for WasmSimulator")
            .expect("impl Default for WasmSimulator not found");
        let impl_block = &lib_src[impl_start..impl_start + impl_end];

        let mut methods = Vec::new();
        for line in impl_block.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("pub fn ") {
                if let Some((name, _)) = rest.split_once('(') {
                    if name != "new" {
                        methods.push(name);
                    }
                }
            }
        }
        methods
    }
}
