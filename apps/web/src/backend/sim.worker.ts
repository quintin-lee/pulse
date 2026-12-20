/// <reference lib="webworker" />
import init, { WasmSimulator } from "../wasm/pulse51_wasm";
import type { WorkerCommand, WorkerMessage } from "./protocol";

let sim: WasmSimulator | null = null;
const pendingCommands: WorkerCommand[] = [];

function post(msg: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

/** 获取二进制帧（Wire v1 或 Wire v2）并零拷贝转发给主线程 */
function sendFrame(deltaCycles: number) {
  if (!sim) return;
  const frame = sim.take_frame();
  post({ type: "frame", frameCycles: deltaCycles, frame }, [frame.buffer]);
}

function dispatchCommand(cmd: WorkerCommand) {
  if (!sim) return;
  try {
    switch (cmd.type) {
      case "loadHex": {
        try {
          const bytes = sim.load_hex(cmd.hex);
          post({ type: "loaded", reqId: cmd.reqId, bytes });
          sendFrame(0);
        } catch (err) {
          post({ type: "loadError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      }
      case "loadFirmware": {
        try {
          const bytes = sim.load_firmware_bytes(cmd.format, cmd.data, cmd.baseAddr);
          post({ type: "loaded", reqId: cmd.reqId, bytes });
          sendFrame(0);
        } catch (err) {
          post({ type: "loadError", reqId: cmd.reqId, message: String(err) });
        }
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
      case "setPinInput":
        sim.set_pin_input(cmd.pinId, cmd.level, cmd.analogMv ?? 0);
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
        sendFrame(0);
        post({ type: "stepSource", reqId: cmd.reqId, status });
        break;
      }
      case "getGlobals": {
        post({ type: "getGlobals", reqId: cmd.reqId, tsv: sim.get_globals() });
        break;
      }
      case "getCallStack": {
        const fn = (sim as unknown as { get_call_stack?: () => string }).get_call_stack;
        post({ type: "getCallStack", reqId: cmd.reqId, tsv: typeof fn === "function" ? fn.call(sim) : "" });
        break;
      }
      case "getFrameLocals": {
        const fn = (sim as unknown as { get_frame_locals?: (idx: number) => string }).get_frame_locals;
        post({
          type: "getFrameLocals",
          reqId: cmd.reqId,
          tsv: typeof fn === "function" ? fn.call(sim, cmd.frameIdx) : "",
        });
        break;
      }
      case "disassemble": {
        const tsv = sim.disassemble(cmd.start_pc, cmd.count);
        post({ type: "disasm", tsv, reqId: cmd.reqId });
        break;
      }
      case "fetchFrame": {
        const frame = sim.take_frame();
        post(
          { type: "fetchFrame", reqId: cmd.reqId, snapshot: frame },
          [frame.buffer],
        );
        break;
      }
      case "listMcuProfiles": {
        post({ type: "mcuProfiles", reqId: cmd.reqId, json: sim.list_mcu_profiles() });
        break;
      }
      case "getMcuProfile": {
        post({ type: "mcuProfile", reqId: cmd.reqId, json: sim.get_mcu_profile() });
        break;
      }
      case "setMcuModel": {
        try {
          const json = sim.set_mcu_model(cmd.modelId);
          post({ type: "mcuModelSet", reqId: cmd.reqId, json });
          sendFrame(0);
        } catch (err) {
          post({ type: "mcuModelError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      }
      case "setClockHz":
        sim.set_clock_hz(cmd.hz);
        break;
      case "setBusDevices":
        sim.set_bus_devices(cmd.spec);
        break;
      case "setBusDeviceParam":
        sim.set_bus_device_param(cmd.index, cmd.key, cmd.value);
        break;
      case "getBusDeviceState":
        post({ type: "busDeviceState", reqId: cmd.reqId, state: sim.get_bus_device_state(cmd.index) });
        break;
    }
  } catch (err) {
    post({ type: "error", message: String(err) });
  }
}

async function bootstrap() {
  await init();
  sim = new WasmSimulator();
  post({ type: "ready" });
  sendFrame(0);
  while (pendingCommands.length > 0) {
    dispatchCommand(pendingCommands.shift()!);
  }
}

self.onmessage = (e: MessageEvent<WorkerCommand>) => {
  if (!sim) {
    pendingCommands.push(e.data);
    return;
  }
  dispatchCommand(e.data);
};

bootstrap();
