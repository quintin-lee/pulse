import { TauriSimulatorBackend } from "./tauriBackend";
import { WasmSimulatorBackend } from "./wasmBackend";
import type { FramePayload, HexLoadedInfo, SimulatorBackend } from "./types";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend(): SimulatorBackend {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}

export { TauriSimulatorBackend, WasmSimulatorBackend };
export type { FramePayload, HexLoadedInfo, SimulatorBackend };
export type {
  CompileResult,
  DebugInfo,
  SourceFile,
  SourceLoc,
  SourceStepMode,
} from "./tauriBackend";
