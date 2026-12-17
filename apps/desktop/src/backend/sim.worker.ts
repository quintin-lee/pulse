/// <reference lib="webworker" />
import init, { WasmSimulator } from "../wasm/pulse51_wasm";
import type { WorkerCommand, WorkerMessage } from "./protocol";

let sim: WasmSimulator | null = null;

function post(msg: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

function sendFrame(frameCycles: number) {
  if (!sim) return;
  const snapshot = sim.take_snapshot();
  const events = sim.take_events();
  post(
    { type: "frame", frameCycles, snapshot, events },
    [snapshot.buffer, events.buffer],
  );
}

async function bootstrap() {
  await init();
  sim = new WasmSimulator();
  post({ type: "ready" });
  sendFrame(0);
}

self.onmessage = (e: MessageEvent<WorkerCommand>) => {
  if (!sim) return;
  const cmd = e.data;
  try {
    switch (cmd.type) {
      case "loadHex": {
        const bytes = sim.load_hex(cmd.hex);
        post({ type: "loaded", bytes });
        sendFrame(0);
        break;
      }
      case "reset":
        sim.reset();
        sendFrame(0);
        break;
      case "step": {
        const cycles = sim.step();
        sendFrame(cycles);
        break;
      }
      case "runFrame":
        sim.run_frame(BigInt(cmd.budget));
        sendFrame(cmd.budget);
        break;
      case "setBreakpoint":
        sim.set_breakpoint(cmd.addr, cmd.enabled);
        break;
      case "setPortIn":
        sim.set_port_external_in(cmd.port, cmd.value);
        break;
      case "setKeypadMask":
        sim.set_port_keypad_mask(cmd.port, cmd.mask);
        break;
      case "uartRx":
        sim.uart_rx_bytes(cmd.bytes);
        break;
      case "disassemble": {
        const tsv = sim.disassemble(cmd.start_pc, cmd.count);
        post({ type: "disasm", tsv });
        break;
      }
    }
  } catch (err) {
    post({ type: "error", message: String(err) });
  }
};

bootstrap();
