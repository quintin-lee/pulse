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
  set_mcu_model(): string {
    return "{}";
  }
}
