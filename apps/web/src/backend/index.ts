import { TauriSimulatorBackend } from "./tauriBackend";
import { WasmSimulatorBackend } from "./wasmBackend";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend() {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}
