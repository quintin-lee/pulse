import { TauriSimulatorBackend } from "./tauriBackend";
import { WasmSimulatorBackend } from "./wasmBackend";
import type { FramePayload } from "./wasmBackend";

export type SimulatorBackend = WasmSimulatorBackend | TauriSimulatorBackend;

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend(): SimulatorBackend {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}

export type { FramePayload };
