/// <reference lib="webworker" />
import init, { WasmSimulator } from "../wasm/pulse51_wasm";
import type { WorkerCommand, WorkerMessage } from "./protocol";

const SNAPSHOT_BYTES = 404;

let sim: WasmSimulator | null = null;

function post(msg: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

/** 拆分 take_frame() 返回的 [快照 | 事件] 并转发给主线程（零拷贝传输） */
function sendFrame(deltaCycles: number) {
  if (!sim) return;
  const frame = sim.take_frame();
  const snapshot = new Uint8Array(frame.buffer, frame.byteOffset, SNAPSHOT_BYTES);
  const events = new Uint8Array(
    frame.buffer,
    frame.byteOffset + SNAPSHOT_BYTES,
    frame.byteLength - SNAPSHOT_BYTES,
  );
  post(
    { type: "frame", frameCycles: deltaCycles, snapshot, events },
    [frame.buffer],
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
      case "readMemory": {
        const data = sim.read_memory(cmd.space, cmd.addr, cmd.len);
        post({ type: "readMemory", reqId: cmd.reqId, data }, [data.buffer]);
        break;
      }
      case "writeRegisterOrMem": {
        sim.write_register_or_mem(cmd.space, cmd.addr, cmd.value);
        break;
      }
      case "loadCdb": {
        sim.load_cdb(cmd.cdb);
        break;
      }
      case "lookupPc": {
        post({ type: "lookupPc", reqId: cmd.reqId, tsv: sim.lookup_pc(cmd.pc) });
        break;
      }
      case "toggleSourceBreakpoint": {
        const addr = sim.toggle_source_breakpoint(cmd.file, cmd.line, cmd.enabled);
        post({ type: "toggleSourceBreakpoint", reqId: cmd.reqId, addr });
        break;
      }
      case "stepSource": {
        const status = sim.step_source(cmd.mode);
        post({ type: "stepSource", reqId: cmd.reqId, status });
        sendFrame(0);
        break;
      }
      case "getGlobals": {
        post({ type: "getGlobals", reqId: cmd.reqId, tsv: sim.get_globals() });
        break;
      }
      case "disassemble": {
        const tsv = sim.disassemble(cmd.start_pc, cmd.count);
        post({ type: "disasm", tsv, reqId: cmd.reqId });
        break;
      }
      case "fetchFrame": {
        // 按需拉取最新快照（零周期推进），供寄存器监视器双击改值后局部刷新
        const frame = sim.take_frame();
        post(
          { type: "fetchFrame", reqId: cmd.reqId, snapshot: frame },
          [frame.buffer],
        );
        break;
      }
    }
  } catch (err) {
    post({ type: "error", message: String(err) });
  }
};

bootstrap();
