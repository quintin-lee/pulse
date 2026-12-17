import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { createSimulatorBackend } from "./backend/index";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import type { SimulatorBackend } from "./backend/index";

// 后端接口（Wasm 与 Tauri 保持一致）
interface BackendLike {
  clockHz: number;
  speedMultiplier: number;
  onReady?: () => void;
  onFrame?: (payload: any) => void;
  onUartTx?: (text: string, rawBytes: Uint8Array) => void;
  onBreakpoint?: (pc: number) => void;
  onError?: (msg: string) => void;
  play(): void;
  pause(): void;
  step(): void;
  reset(): void;
  setBreakpoint(addr: number, enabled: boolean): void;
  setPortIn(port: number, value: number): void;
  setPortKeypadMask(port: number, mask: number): void;
  sendUartText(text: string): void;
  disassemble(startPc: number, count: number): Promise<string>;
  dispose(): void;
}

const PRESET_IDS = Object.keys(BOARD_PRESETS);

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [backend, setBackend] = useState<BackendLike | null>(null);
  const [board, setBoard] = useState<LoadedBoard | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState("初始化…");
  const [pc, setPc] = useState(0);
  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());

  const loadBoard = useCallback(
    (id: string) => {
      const canvas = canvasRef.current!;
      if (board) board.dispose();

      const config = BOARD_PRESETS[id];
      if (!config) {
        setStatus(`未知板卡预设: ${id}`);
        setPresetId(null);
        return;
      }

      const sim = backend!;
      const loaded = loadBoardFromConfig(canvas, config, {
        clockHz: sim.clockHz,
        setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
      });

      sim.clockHz = config.mcu.clockHz;

      setBoard(loaded);
      setPresetId(id);
      setStatus(`已加载板卡: ${config.name} (${config.mcu.clockHz / 1e6}MHz ${config.mcu.clockMode})`);
    },
    [backend, board],
  );

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith(".json")) {
        setStatus("仅支持 .json 板卡配置文件");
        return;
      }
      const canvas = canvasRef.current!;
      if (board) board.dispose();

      try {
        const text = await file.text();
        const config = JSON.parse(text) as BoardConfig;

        // 校验并收集共享引脚提示（不阻断）
        const { warnings } = validateBoardConfig(config);

        const sim = backend!;
        const loaded = loadBoardFromConfig(canvas, config, {
          clockHz: sim.clockHz,
          setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
        });

        sim.clockHz = config.mcu.clockHz;

        setBoard(loaded);
        setPresetId(null);
        setStatus(
          `已导入板卡: ${config.name}` +
            (warnings.length
              ? " （共享引脚提示：" + warnings.join("；") + "）"
              : ""),
        );
      } catch (err) {
        setStatus(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [backend, board],
  );

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      const file = e.dataTransfer.files[0];
      if (file) await importBoardFromFile(file);
    },
    [importBoardFromFile],
  );

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragActive(false);
  }, []);

  useEffect(() => {
    const sim = createSimulatorBackend() as BackendLike;

    sim.onReady = () => {
      setStatus("就绪");
      sim.reset();
      if (!board) loadBoard(PRESET_IDS[0]);
    };

    sim.onFrame = ({ snapshot, events, frameCycles }: any) => {
      setPc(snapshot.pc);
      if (board) {
        board.renderer.onFrame({ snapshot, events, frameCycles });
      }
    };

    sim.onBreakpoint = (bpPc: number) => {
      setStatus(`断点命中 PC=0x${bpPc.toString(16).padStart(4, "0")}`);
      sim.pause();
    };

    sim.onError = (msg: string) => {
      setStatus(`错误: ${msg}`);
      sim.pause();
    };

    setBackend(sim);

    return () => {
      if (board) board.dispose();
      sim.dispose();
    };
  }, [board, loadBoard, PRESET_IDS]);

  return (
    <div style={{ display: "flex", height: "100vh", background: "#0f1216", color: "#cbd5e1", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      {/* 左侧：画布与控制 */}
      <div
        style={{
          flex: 1,
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          overflow: "auto",
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {dragActive && (
          <div
            style={{
              padding: 8,
              border: "2px dashed #3b82f6",
              borderRadius: 6,
              background: "rgba(59,130,246,0.1)",
              color: "#3b82f6",
              fontSize: 12,
              textAlign: "center",
              marginBottom: 8,
            }}
          >
            松手以导入 board.json
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select
            value={presetId ?? ""}
            onChange={(e) => loadBoard(e.target.value)}
            disabled={!backend}
            style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #334155", background: "#161b22", color: "#cbd5e1" }}
          >
            {PRESET_IDS.map((id) => (
              <option key={id} value={id}>{BOARD_PRESETS[id].name}</option>
            ))}
          </select>
          <button
            onClick={() => backend?.play()}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#22c55e", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ▶ 运行
          </button>
          <button
            onClick={() => backend?.pause()}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#ef4444", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ■ 暂停
          </button>
          <button
            onClick={() => backend?.step()}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#3b82f6", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ‣ 单步
          </button>
          <button
            onClick={() => backend?.reset()}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#64748b", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ↺ 复位
          </button>
          <span style={{ marginLeft: 12, fontSize: 12, color: "#94a3b8" }}>{status}</span>
        </div>

        <div style={{ marginTop: 8, fontSize: 12, color: "#94a3b8" }}>
          PC: 0x{pc.toString(16).toUpperCase().padStart(4, "0")} &nbsp;|&nbsp;
          断点: {breakpoints.size} 个
        </div>

        <canvas
          ref={canvasRef}
          style={{ border: "1px solid #334155", borderRadius: 8, background: "#0b0d11", display: "block" }}
        />
      </div>

      {/* 右侧：说明 */}
      <div style={{ width: 300, padding: 16, borderLeft: "1px solid #334155", background: "#161b22", overflow: "auto" }}>
        <h2 style={{ fontSize: 16, marginTop: 0, color: "#38bdf8" }}>Pulse51 8051 仿真器</h2>
        <p style={{ fontSize: 13, color: "#94a3b8" }}>
          左侧画板由 board.json 声明式配置驱动，切换板卡时自动重建外设与画布监听。支持拖拽自定义 board.json 导入。
        </p>
        <ul style={{ fontSize: 13, color: "#cbd5e1", lineHeight: "1.6" }}>
          <li><strong>支持外设类型：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、logic-analyzer</li>
          <li><strong>引脚表示：</strong> 人类可读 "P1"、"P2.6"、"P2.0..3"，自动解析端口与位偏移</li>
          <li><strong>共享引脚提示：</strong> 多路复用仅给出温和警告，不阻断加载</li>
          <li><strong>板卡切换：</strong> 下拉框切换预设，或拖拽 .json 导入自定义板卡</li>
        </ul>
        <p style={{ fontSize: 12, color: "#64748b", marginTop: 16 }}>
          后端自动选择 Tauri（桌面）或 WASM（浏览器 Worker）。
        </p>
      </div>
    </div>
  );
}
