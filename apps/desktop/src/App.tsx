import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { createSimulatorBackend } from "./backend/index";
import { BoardRenderer } from "./devices/boardRenderer";
import { MatrixKeypadDevice } from "./devices/matrixKeypad";
import { LogicAnalyzerDevice } from "./devices/logicAnalyzer";
import type { SimulatorBackend } from "./backend/index";

export type { SimulatorBackend };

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

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [backend, setBackend] = useState<BackendLike | null>(null);
  const [status, setStatus] = useState("初始化…");
  const [pc, setPc] = useState(0);
  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());

  useEffect(() => {
    const sim = createSimulatorBackend() as BackendLike;

    const board = new BoardRenderer(canvasRef.current!, 760, 480);

    const keypad = new MatrixKeypadDevice({
      port: 1,
      x: 380,
      y: 120,
      labels: [
        "1", "2", "3", "A",
        "4", "5", "6", "B",
        "7", "8", "9", "C",
        "*", "0", "#", "D",
      ],
      onKeyMaskChange: (port, mask) => {
        sim.setPortKeypadMask(port, mask);
      },
    });

    const analyzer = new LogicAnalyzerDevice({
      port: 1,
      x: 16,
      y: 300,
      width: 700,
      height: 160,
      windowCycles: 10_000,
    });

    board.addDevice(keypad);
    board.addDevice(analyzer);

    sim.onReady = () => {
      setStatus("就绪");
      sim.reset();
    };

    sim.onFrame = ({ snapshot, events, frameCycles }: any) => {
      setPc(snapshot.pc);
      board.onFrame({ snapshot, events, frameCycles });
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

    // 画布交互：矩阵键盘指针 + 逻辑分析仪滚轮缩放
    const canvas = canvasRef.current!;
    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      const px = (e.clientX - rect.left) * scaleX;
      const py = (e.clientY - rect.top) * scaleY;
      keypad.onPointerDown(px, py);
    };
    const onPointerUp = () => keypad.onPointerUp();
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      analyzer.zoom(e.deltaY > 0 ? 1.25 : 0.8);
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      sim.dispose();
    };
  }, []);

  return (
    <div style={{ display: "flex", height: "100vh", background: "#0f1216", color: "#cbd5e1", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      {/* 左侧：画布与控制 */}
      <div style={{ flex: 1, padding: 16, display: "flex", flexDirection: "column", gap: 12, overflow: "auto" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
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
          width={760}
          height={480}
          style={{ border: "1px solid #334155", borderRadius: 8, background: "#0b0d11", display: "block" }}
        />
      </div>

      {/* 右侧：说明 */}
      <div style={{ width: 300, padding: 16, borderLeft: "1px solid #334155", background: "#161b22", overflow: "auto" }}>
        <h2 style={{ fontSize: 16, marginTop: 0, color: "#38bdf8" }}>Pulse51 8051 仿真器</h2>
        <p style={{ fontSize: 13, color: "#94a3b8" }}>
          左侧画板集成两个交互外设：
        </p>
        <ul style={{ fontSize: 13, color: "#cbd5e1", lineHeight: "1.6" }}>
          <li><strong>4×4 矩阵键盘</strong> (P1)：点击按键模拟按下，支持 8051 固件高速行/列扫描。</li>
          <li><strong>8 通道逻辑分析仪</strong> (P1)：记录 PinChange 边沿，支持滚轮缩放时间轴。</li>
        </ul>
        <p style={{ fontSize: 12, color: "#64748b", marginTop: 16 }}>
          后端自动选择 Tauri（桌面）或 WASM（浏览器 Worker）。
        </p>
      </div>
    </div>
  );
}
