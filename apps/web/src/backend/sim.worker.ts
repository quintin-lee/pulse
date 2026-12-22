/// <reference lib="webworker" />
import init, { WasmSimulator } from "../wasm/pulse_wasm";
import type { WorkerCommand, WorkerMessage } from "./protocol";

let sim: WasmSimulator | null = null;
const pendingCommands: WorkerCommand[] = [];

function post(msg: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

/** 获取 Wire v2 二进制帧并零拷贝转发给主线程 */
function sendFrame(deltaCycles: number) {
  if (!sim) return;
  const frame = sim.take_frame();
  post({ type: "frame", frameCycles: deltaCycles, frame }, [frame.buffer]);
}

function dispatchCommand(cmd: WorkerCommand) {
  if (!sim) return;
  try {
    switch (cmd.type) {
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
      case "getDebugInfo": {
        post({ type: "debugInfo", reqId: cmd.reqId, json: sim.get_debug_info_json() });
        break;
      }
      case "getCallStack": {
        post({ type: "getCallStack", reqId: cmd.reqId, tsv: sim.get_call_stack() });
        break;
      }
      case "getFrameLocals": {
        post({
          type: "getFrameLocals",
          reqId: cmd.reqId,
          tsv: sim.get_frame_locals(cmd.frameIdx),
        });
        break;
      }
      case "disassemble": {
        const tsv = sim.disassemble(cmd.start_pc, cmd.count);
        post({ type: "disasm", tsv, reqId: cmd.reqId });
        break;
      }
      case "fetchFrame": {
        const frame = sim.peek_frame ? sim.peek_frame() : sim.take_frame();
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
      case "loadDeclarativePlugin":
        try {
          const summary = sim.load_declarative_plugin
            ? sim.load_declarative_plugin(cmd.manifestJson)
            : "{}";
          post({ type: "pluginLoaded", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "pluginError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "listLoadedPlugins":
        post({
          type: "pluginsListed",
          reqId: cmd.reqId,
          json: sim.list_loaded_plugins ? sim.list_loaded_plugins() : "[]",
        });
        break;
      case "clearPlugins":
        sim.clear_plugins?.();
        break;
      case "attachTft":
        sim.attach_tft?.(
          cmd.controller,
          cmd.width,
          cmd.height,
          cmd.xOffset,
          cmd.yOffset,
          cmd.round,
          cmd.spiChannel,
          cmd.dcPin,
          cmd.csPin,
          cmd.rstPin,
          cmd.blPin,
        );
        break;
      case "detachTft":
        sim.detach_tft?.();
        break;
      case "takeTftDirtyFrame": {
        const bytes = sim.take_tft_dirty_frame ? sim.take_tft_dirty_frame() : new Uint8Array(0);
        post({ type: "tftDirtyFrame", reqId: cmd.reqId, bytes }, [bytes.buffer]);
        break;
      }
      case "setCycleAccurateTiming":
        sim.set_cycle_accurate_timing?.(cmd.enabled);
        break;
      case "getCycleAccurateTiming":
        post({
          type: "cycleAccurateTiming",
          reqId: cmd.reqId,
          enabled: sim.get_cycle_accurate_timing ? sim.get_cycle_accurate_timing() : false,
        });
        break;
      case "configureEthLan":
        try {
          const summary = sim.configure_eth_lan ? sim.configure_eth_lan(cmd.enabled) : "off";
          post({ type: "backendConfigured", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "backendError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "configureSdImage":
        try {
          const summary = sim.configure_sd_image ? sim.configure_sd_image(cmd.data) : "off";
          post({ type: "backendConfigured", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "backendError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "detachSdImage":
        sim.detach_sd_image?.();
        break;
      case "exportSdImage": {
        const bytes = sim.export_sd_image ? sim.export_sd_image() : new Uint8Array(0);
        post({ type: "sdImageExported", reqId: cmd.reqId, bytes }, [bytes.buffer]);
        break;
      }
      case "configureUsbHost":
        try {
          const summary = sim.configure_usb_host ? sim.configure_usb_host(cmd.mode) : "off";
          post({ type: "backendConfigured", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "backendError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "usbHostWrite":
        sim.usb_host_write?.(cmd.data);
        break;
      case "usbHostTakeRx": {
        const bytes = sim.usb_host_take_rx ? sim.usb_host_take_rx() : new Uint8Array(0);
        post({ type: "usbHostRx", reqId: cmd.reqId, bytes }, [bytes.buffer]);
        break;
      }
      case "configureCameraBars":
        try {
          const summary = sim.configure_camera_bars
            ? sim.configure_camera_bars(cmd.width, cmd.height, cmd.sensor)
            : "off";
          post({ type: "backendConfigured", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "backendError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "configureCameraPpm":
        try {
          const summary = sim.configure_camera_ppm
            ? sim.configure_camera_ppm(cmd.ppmBytes, cmd.sensor)
            : "off";
          post({ type: "backendConfigured", reqId: cmd.reqId, summary });
        } catch (err) {
          post({ type: "backendError", reqId: cmd.reqId, message: String(err) });
        }
        break;
      case "detachCamera":
        sim.detach_camera?.();
        break;
      case "dcmiTriggerCapture":
        post({
          type: "dcmiCaptureTriggered",
          reqId: cmd.reqId,
          captured: sim.dcmi_trigger_capture ? sim.dcmi_trigger_capture() : false,
        });
        break;
      case "dcmiPreviewFrame": {
        const bytes = sim.dcmi_preview_frame ? sim.dcmi_preview_frame() : new Uint8Array(0);
        post({ type: "dcmiPreviewFrame", reqId: cmd.reqId, bytes }, [bytes.buffer]);
        break;
      }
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

void bootstrap().catch((err) => {
  post({ type: "error", message: `WASM 初始化失败: ${String(err)}` });
});
