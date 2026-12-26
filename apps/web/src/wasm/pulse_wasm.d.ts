/* tslint:disable */
/* eslint-disable */

export class WasmSimulator {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 绑定 SPI 彩色 TFT 显示屏（cs_pin/rst_pin/bl_pin < 0 表示未连接）
     */
    attach_tft(controller: string, width: number, height: number, x_offset: number, y_offset: number, round: boolean, spi_channel: number, dc_pin: number, cs_pin: number, rst_pin: number, bl_pin: number): void;
    /**
     * 清空所有动态挂载的外设插件
     */
    clear_plugins(): void;
    configure_camera_bars(width: number, height: number, sensor: string): string;
    configure_camera_ppm(ppm_bytes: Uint8Array | number[], sensor: string): string;
    configure_eth_lan(enabled: boolean): string;
    configure_sd_image(data: Uint8Array | number[]): string;
    configure_usb_host(mode: string): string;
    dcmi_preview_frame(): Uint8Array;
    dcmi_trigger_capture(): boolean;
    detach_camera(): void;
    detach_sd_image(): void;
    /**
     * 解绑当前 TFT 显示屏
     */
    detach_tft(): void;
    /**
     * 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本
     */
    disassemble(start_pc: number, count: number): string;
    export_sd_image(): Uint8Array;
    /**
     * 查询外部总线器件状态串（分号分隔 key=value），索引无效返回空串
     */
    get_bus_device_state(index: number): string;
    /**
     * 返回当前调用栈（TSV：pc_hex\tsp_hex\tfunc\toffset\tfile\tline）
     */
    get_call_stack(): string;
    get_cycle_accurate_timing(): boolean;
    /**
     * 导出与桌面端 DebugInfoDto 同构的调试信息 JSON（供 Web/WASM ELF/DWARF 源码调试使用）
     */
    get_debug_info_json(): string;
    /**
     * 返回指定帧局部变量实时值（TSV：name\tlocation\tsize\tvalue_hex\tis_param）
     */
    get_frame_locals(frame_idx: number): string;
    /**
     * 返回 .cdb 解析出的全局变量表（TSV：name\tspace\taddr\tsize）
     */
    get_globals(): string;
    get_mcu_profile(): string;
    /**
     * 查询当前已挂载的外设插件 JSON 数组
     */
    list_loaded_plugins(): string;
    list_mcu_profiles(): string;
    /**
     * 解析 SDCC .cdb 文本，供前端拖入 .cdb 文件时调用。
     */
    load_cdb(cdb: string): void;
    /**
     * 运行时加载声明式 JSON 外设插件（`kind`: `"i2c"` 或 `"pin"`）
     */
    load_declarative_plugin(manifest_json: string): string;
    /**
     * 统一多格式固件加载：format = "ihx" | "hex" | "elf" | "bin" | "esp-flash"
     */
    load_firmware_bytes(format: string, data: Uint8Array | number[], base_addr: number): number;
    /**
     * 当前 PC 对应的源码位置（TSV：file\tline，无则空串）
     */
    lookup_pc(pc: number): string;
    constructor();
    /**
     * 无副作用读取当前 Wire v2 快照帧（不清空待消费事件，供 fetchFrame/面板刷新使用）
     */
    peek_frame(): Uint8Array;
    /**
     * 读取 ROM / XRAM 指定区域，供内存查看器使用。
     */
    read_memory(space: number, addr: number, len: number): Uint8Array;
    reset(): void;
    /**
     * 帧批处理入口：全速运行 budget 个机器周期
     */
    run_frame(budget: bigint): number;
    semihost_exit_code(): number | undefined;
    set_breakpoint(addr: number, enabled: boolean): void;
    /**
     * 设置外部总线器件参数（ds18b20 `temp_mc` / ds1302 `epoch` / at24c02 `clear`）
     */
    set_bus_device_param(index: number, key: string, value: number): void;
    /**
     * 替换全部外部总线器件：换行分隔，行序即器件索引；空串 = 卸载
     */
    set_bus_devices(spec: string): void;
    /**
     * 设置晶振频率（Hz）：外部总线器件据此换算 µs 时隙与 RTC 走时
     */
    set_clock_hz(hz: number): void;
    set_cycle_accurate_timing(enabled: boolean): void;
    set_mcu_model(model_id: string): string;
    /**
     * 通用单引脚电平/模拟输入（level: 0=Low, 1=High, 2=Floating, 3=Analog）
     */
    set_pin_input(pin_id: number, level: number, analog_mv: number): void;
    /**
     * 供前端虚拟按键 / 开关设置外部引脚电平（port: 0..=3 对应 P0..P3）
     */
    set_port_external_in(port: number, value: number): void;
    /**
     * 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下）
     */
    set_port_keypad_mask(port: number, mask: number): void;
    set_semihosting(enabled: boolean): void;
    /**
     * 单步执行一条指令（调试模式用）
     */
    step(): number;
    /**
     * C 源码级单步：mode = 0 into / 1 over / 2 out，返回 0=BudgetReached 1=BreakpointHit
     */
    step_source(mode: number): number;
    /**
     * 统一 Wire v2 帧传输：一次调用返回 [32B 公共头 | TLV | 12B EventV2]
     */
    take_frame(): Uint8Array;
    take_semihost_output(): Uint8Array;
    /**
     * 取出当前 TFT 脏矩形 RGBA 帧：8 字节头 [x, y, w, h] (u16 LE) + RGBA8888；无变化返回空数组
     */
    take_tft_dirty_frame(): Uint8Array;
    tft_render_rgba(): Uint8Array;
    /**
     * 前端点击源码行设/取消断点，返回绑定 ROM/Flash 地址（无映射则 0xFFFFFFFF 表示失败）
     */
    toggle_source_breakpoint(file: string, line: number, enabled: boolean): number;
    /**
     * 宿主机串口终端批量注入字节到单片机 RX FIFO，返回成功入队字节数
     */
    uart_rx_bytes(bytes: Uint8Array | number[]): number;
    usb_host_take_rx(): Uint8Array;
    usb_host_write(data: Uint8Array | number[]): void;
    /**
     * 暂停态调试改值：写 IRAM / SFR / XRAM / PC 指定地址。
     * space: 0=iram, 1=sfr, 2=xram, 3=pc
     */
    write_register_or_mem(space: number, addr: number, value: number): void;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmsimulator_free: (a: number, b: number) => void;
    readonly wasmsimulator_attach_tft: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => void;
    readonly wasmsimulator_clear_plugins: (a: number) => void;
    readonly wasmsimulator_configure_camera_bars: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmsimulator_configure_camera_ppm: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmsimulator_configure_eth_lan: (a: number, b: number) => [number, number, number, number];
    readonly wasmsimulator_configure_sd_image: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmsimulator_configure_usb_host: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmsimulator_dcmi_preview_frame: (a: number) => [number, number];
    readonly wasmsimulator_dcmi_trigger_capture: (a: number) => number;
    readonly wasmsimulator_detach_camera: (a: number) => void;
    readonly wasmsimulator_detach_sd_image: (a: number) => void;
    readonly wasmsimulator_detach_tft: (a: number) => void;
    readonly wasmsimulator_disassemble: (a: number, b: number, c: number) => [number, number];
    readonly wasmsimulator_export_sd_image: (a: number) => [number, number];
    readonly wasmsimulator_get_bus_device_state: (a: number, b: number) => [number, number];
    readonly wasmsimulator_get_call_stack: (a: number) => [number, number];
    readonly wasmsimulator_get_cycle_accurate_timing: (a: number) => number;
    readonly wasmsimulator_get_debug_info_json: (a: number) => [number, number];
    readonly wasmsimulator_get_frame_locals: (a: number, b: number) => [number, number];
    readonly wasmsimulator_get_globals: (a: number) => [number, number];
    readonly wasmsimulator_get_mcu_profile: (a: number) => [number, number];
    readonly wasmsimulator_list_loaded_plugins: (a: number) => [number, number];
    readonly wasmsimulator_list_mcu_profiles: (a: number) => [number, number];
    readonly wasmsimulator_load_cdb: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_load_declarative_plugin: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmsimulator_load_firmware_bytes: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly wasmsimulator_lookup_pc: (a: number, b: number) => [number, number];
    readonly wasmsimulator_new: () => number;
    readonly wasmsimulator_peek_frame: (a: number) => [number, number];
    readonly wasmsimulator_read_memory: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasmsimulator_reset: (a: number) => void;
    readonly wasmsimulator_run_frame: (a: number, b: bigint) => number;
    readonly wasmsimulator_semihost_exit_code: (a: number) => number;
    readonly wasmsimulator_set_breakpoint: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_set_bus_device_param: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly wasmsimulator_set_bus_devices: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_set_clock_hz: (a: number, b: number) => void;
    readonly wasmsimulator_set_cycle_accurate_timing: (a: number, b: number) => void;
    readonly wasmsimulator_set_mcu_model: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmsimulator_set_pin_input: (a: number, b: number, c: number, d: number) => void;
    readonly wasmsimulator_set_port_external_in: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_set_port_keypad_mask: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_set_semihosting: (a: number, b: number) => void;
    readonly wasmsimulator_step: (a: number) => number;
    readonly wasmsimulator_step_source: (a: number, b: number) => number;
    readonly wasmsimulator_take_frame: (a: number) => [number, number];
    readonly wasmsimulator_take_semihost_output: (a: number) => [number, number];
    readonly wasmsimulator_take_tft_dirty_frame: (a: number) => [number, number];
    readonly wasmsimulator_tft_render_rgba: (a: number) => [number, number];
    readonly wasmsimulator_toggle_source_breakpoint: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly wasmsimulator_uart_rx_bytes: (a: number, b: number, c: number) => number;
    readonly wasmsimulator_usb_host_take_rx: (a: number) => [number, number];
    readonly wasmsimulator_usb_host_write: (a: number, b: number, c: number) => void;
    readonly wasmsimulator_write_register_or_mem: (a: number, b: number, c: number, d: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
