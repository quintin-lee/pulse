// 桌面端 Tauri 环境不使用 WASM 后端，此文件仅为构建占位符
// 实际运行时使用 TauriSimulatorBackend，不会加载此模块
const init = () => Promise.resolve();
export default init;
export class WasmSimulator {
  list_mcu_profiles(): string {
    return "[]";
  }
  get_mcu_profile(): string {
    return "{}";
  }
  set_mcu_model(_model_id: string): string {
    return "{}";
  }
  reset(): void {}
  load_firmware_bytes(_format: string, _data: Uint8Array, _base_addr: number): number {
    return 0;
  }
  set_breakpoint(_addr: number, _enabled: boolean): void {}
  set_port_external_in(_port: number, _value: number): void {}
  set_port_keypad_mask(_port: number, _mask: number): void {}
  set_pin_input(_pin_id: number, _level: number, _analog_mv: number): void {}
  uart_rx_bytes(_bytes: Uint8Array): number {
    return 0;
  }
  step(): number {
    return 0;
  }
  run_frame(_budget: bigint): number {
    return 0;
  }
  take_frame(): Uint8Array {
    return new Uint8Array(0);
  }
  peek_frame(): Uint8Array {
    return new Uint8Array(0);
  }
  write_register_or_mem(_space: number, _addr: number, _value: number): void {}
  read_memory(_space: number, _addr: number, _len: number): Uint8Array {
    return new Uint8Array(0);
  }
  load_cdb(_cdb: string): void {}
  lookup_pc(_pc: number): string {
    return "";
  }
  toggle_source_breakpoint(_file: string, _line: number, _enabled: boolean): number {
    return 0xffffffff;
  }
  step_source(_mode: number): number {
    return 0;
  }
  get_globals(): string {
    return "";
  }
  get_debug_info_json(): string {
    return '{"files":[]}';
  }
  get_call_stack(): string {
    return "";
  }
  get_frame_locals(_frame_idx: number): string {
    return "";
  }
  disassemble(_start_pc: number, _count: number): string {
    return "";
  }
  set_clock_hz(_hz: number): void {}
  set_bus_devices(_spec: string): void {}
  set_bus_device_param(_index: number, _key: string, _value: number): void {}
  get_bus_device_state(_index: number): string {
    return "";
  }
  load_declarative_plugin(_manifest_json: string): string {
    return "{}";
  }
  list_loaded_plugins(): string {
    return "[]";
  }
  clear_plugins(): void {}
  attach_tft(
    _controller: string,
    _width: number,
    _height: number,
    _x_offset: number,
    _y_offset: number,
    _round: boolean,
    _spi_channel: number,
    _dc_pin: number,
    _cs_pin: number,
    _rst_pin: number,
    _bl_pin: number,
  ): void {}
  detach_tft(): void {}
  take_tft_dirty_frame(): Uint8Array {
    return new Uint8Array(0);
  }
  tft_render_rgba(): Uint8Array {
    return new Uint8Array(0);
  }
  set_semihosting(_enabled: boolean): void {}
  take_semihost_output(): Uint8Array {
    return new Uint8Array(0);
  }
  semihost_exit_code(): number | undefined {
    return undefined;
  }
  set_cycle_accurate_timing(_enabled: boolean): void {}
  get_cycle_accurate_timing(): boolean {
    return false;
  }
  configure_eth_lan(_enabled: boolean): string {
    return "off";
  }
  configure_sd_image(_data: Uint8Array): string {
    return "off";
  }
  detach_sd_image(): void {}
  export_sd_image(): Uint8Array {
    return new Uint8Array(0);
  }
  configure_usb_host(_mode: string): string {
    return "off";
  }
  usb_host_write(_data: Uint8Array): void {}
  usb_host_take_rx(): Uint8Array {
    return new Uint8Array(0);
  }
  configure_camera_bars(_width: number, _height: number, _sensor: string): string {
    return "off";
  }
  configure_camera_ppm(_ppm_bytes: Uint8Array, _sensor: string): string {
    return "off";
  }
  detach_camera(): void {}
  dcmi_trigger_capture(): boolean {
    return false;
  }
  dcmi_preview_frame(): Uint8Array {
    return new Uint8Array(0);
  }
}
