import { useEffect, useRef, useState, useCallback } from "preact/hooks";
import { createSimulatorBackend, type SimulatorBackend } from "./backend/index";
import { loadBoardFromConfig, type LoadedBoard } from "./board/loader";
import { BOARD_PRESETS } from "./board/presets";
import { validateBoardConfig, type BoardConfig } from "./board/schema";
import { EXAMPLE_FIRMWARE, type ExampleFirmware } from "./examples/firmware";
import RegisterPanel from "./components/RegisterPanel";

const PRESET_IDS = Object.keys(BOARD_PRESETS);

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 后端生命周期独立于板卡：仅首次挂载创建一次，切换板卡不销毁 Worker
  const simRef = useRef<SimulatorBackend | null>(null);
  const boardRef = useRef<LoadedBoard | null>(null);
  const boardInitRef = useRef(false);
  const [backend, setBackend] = useState<SimulatorBackend | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [exampleId, setExampleId] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState("初始化…");
  const [pc, setPc] = useState(0);
  const [running, setRunning] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<import("./backend/index").CpuSnapshot | null>(null);
  const [speed, setSpeed] = useState(1);

  /** 加载板卡到画布；保留后端实例，仅重建虚拟外设 */
  const applyBoardConfig = useCallback(
    (config: BoardConfig, id: string | null) => {
      const canvas = canvasRef.current!;
      const sim = simRef.current!;
      if (boardRef.current) boardRef.current.dispose();

      const loaded = loadBoardFromConfig(canvas, config, {
        clockHz: sim.clockHz,
        setPortKeypadMask: (port, mask) => sim.setPortKeypadMask(port, mask),
      });
      boardRef.current = loaded;
      sim.clockHz = config.mcu.clockHz;

      setPresetId(id);
      setStatus(
        `已加载板卡: ${config.name} (${config.mcu.clockHz / 1e6}MHz ${config.mcu.clockMode})`,
      );
    },
    [],
  );

  const loadBoard = useCallback(
    (id: string) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      const config = BOARD_PRESETS[id];
      if (!config) {
        setStatus(`未知板卡预设: ${id}`);
        setPresetId(null);
        return;
      }
      applyBoardConfig(config, id);
    },
    [applyBoardConfig],
  );

  /** 拖拽导入自定义 board.json */
  const importBoardFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim || !canvasRef.current) return;
      if (!file.name.toLowerCase().endsWith(".json")) {
        setStatus("仅支持 .json 板卡配置文件");
        return;
      }
      try {
        const text = await file.text();
        const config = JSON.parse(text) as BoardConfig;
        const { warnings } = validateBoardConfig(config);
        applyBoardConfig(config, null);
        if (warnings.length > 0) {
          setStatus(
            `已导入板卡: ${config.name}（共享引脚提示：${warnings.join("；")}）`,
          );
        }
      } catch (err) {
        setStatus(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [applyBoardConfig],
  );

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      const file = e.dataTransfer.files[0];
      if (!file) return;
      const name = file.name.toLowerCase();
      if (name.endsWith(".json")) {
        await importBoardFromFile(file);
        return;
      }
      if (name.endsWith(".hex") || name.endsWith(".ihx")) {
        const sim = simRef.current;
        if (!sim) return;
        try {
          const hexText = await file.text();
          sim.loadHex(hexText);
          setStatus(`已加载固件: ${file.name}`);
        } catch (err) {
          setStatus(`固件加载失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      if (name.endsWith(".cdb")) {
        const sim = simRef.current;
        if (!sim || !sim.loadCdb) return;
        try {
          const cdbText = await file.text();
          sim.loadCdb(cdbText);
          setStatus(`已加载调试信息: ${file.name}`);
        } catch (err) {
          setStatus(`调试信息加载失败: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      setStatus("不支持的文件类型：仅支持 .json / .hex / .ihx / .cdb");
    },
    [importBoardFromFile],
  );

  /** 加载示例固件 */
  const loadExample = useCallback(
    (id: string) => {
      const sim = simRef.current;
      if (!sim) return;
      setExampleId(id);
      const ex = EXAMPLE_FIRMWARE.find((e) => e.id === id);
      if (!ex) return;
      // 若推荐板卡与当前不同，先切换板卡
      if (ex.recommendedBoard && ex.recommendedBoard !== presetId) {
        loadBoard(ex.recommendedBoard);
      }
      sim.loadHex(ex.hexText);
      sim.reset();
      setStatus(`已加载示例: ${ex.name}`);
    },
    [loadBoard, presetId],
  );

  /** 加载本地 .hex/.ihx 文件 */
  const importFirmwareFromFile = useCallback(
    async (file: File) => {
      const sim = simRef.current;
      if (!sim) return;
      try {
        const hexText = await file.text();
        sim.loadHex(hexText);
        setStatus(`已加载固件: ${file.name}`);
      } catch (err) {
        setStatus(`固件加载失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) importFirmwareFromFile(file);
      e.target.value = "";
    },
    [importFirmwareFromFile],
  );

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragActive(false);
  }, []);

  // 后端仅在首次挂载时创建一次；cleanup 只销毁后端，板卡清理在卸载时单独处理
  useEffect(() => {
    const sim = createSimulatorBackend();
    simRef.current = sim;

    sim.onReady = () => {
      setStatus("就绪");
      sim.reset();
      if (!boardInitRef.current && canvasRef.current) {
        boardInitRef.current = true;
        const config = BOARD_PRESETS[PRESET_IDS[0]];
        if (config) {
          loadBoard(PRESET_IDS[0]);
        }
      }
    };

    sim.onFrame = (payload: { snapshot: any }) => {
      setPc(payload.snapshot.pc);
      setLastSnapshot(payload.snapshot);
      if (boardRef.current) {
        boardRef.current.renderer.onFrame(payload);
      }
    };

    sim.onBreakpoint = (bpPc: number) => {
      setStatus(`断点命中 PC=0x${bpPc.toString(16).padStart(4, "0")}`);
      sim.pause();
      setRunning(false);
    };

    sim.onError = (msg: string) => {
      setStatus(`错误: ${msg}`);
      sim.pause();
      setRunning(false);
    };

    setBackend(sim);

    return () => {
      sim.dispose();
      simRef.current = null;
      boardRef.current?.dispose();
      boardRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
            松手以导入 board.json / .hex / .ihx / .cdb
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {/* 示例固件下拉 */}
          <select
            value={exampleId}
            onChange={(e) => loadExample(e.target.value)}
            disabled={!backend}
            style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #334155", background: "#161b22", color: "#cbd5e1", width: 180 }}
            title="内置经典示例固件"
          >
            <option value="">📦 示例固件…</option>
            {EXAMPLE_FIRMWARE.map((ex) => (
              <option key={ex.id} value={ex.id}>{ex.name}</option>
            ))}
          </select>

          {/* 本地固件文件选择 */}
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={!backend}
            style={{ padding: "6px 12px", background: "#8b5cf6", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer", fontSize: 13 }}
            title="选择本地 .hex/.ihx 固件文件"
          >
            📂 加载固件
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".hex,.ihx,.cdb"
            style={{ display: "none" }}
            onChange={handleFileInput}
          />

          <span style={{ color: "#334155", fontSize: 20 }}>│</span>

          {/* 板卡下拉 */}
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
            onClick={() => { backend?.play(); setRunning(true); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#22c55e", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ▶ 运行
          </button>
          <button
            onClick={() => { backend?.pause(); setRunning(false); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#ef4444", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ■ 暂停
          </button>
          <button
            onClick={() => { backend?.step(); setRunning(false); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#3b82f6", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ‣ 单步
          </button>
          <button
            onClick={() => { backend?.reset(); setRunning(false); setLastSnapshot(null); }}
            disabled={!backend}
            style={{ padding: "6px 14px", background: "#64748b", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer" }}
          >
            ↺ 复位
          </button>
          <span style={{ marginLeft: 12, fontSize: 12, color: "#94a3b8" }}>{status}</span>
        </div>

        <div style={{ marginTop: 8, fontSize: 12, color: "#94a3b8" }}>
          PC: 0x{pc.toString(16).toUpperCase().padStart(4, "0")}
        </div>

        <canvas
          ref={canvasRef}
          style={{ border: "1px solid #334155", borderRadius: 8, background: "#0b0d11", display: "block" }}
        />
      </div>

      {/* 右侧：寄存器面板 + 说明 */}
      <div style={{ width: 340, padding: 16, borderLeft: "1px solid #334155", background: "#161b22", overflow: "auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <h2 style={{ fontSize: 16, margin: 0, color: "#38bdf8" }}>寄存器监视器</h2>
        {backend && (
          <RegisterPanel
            backend={backend}
            snapshot={lastSnapshot}
            running={running}
            onSpeedChange={setSpeed}
          />
        )}
        <div style={{ borderTop: "1px solid #334155", paddingTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: "0 0 8px", color: "#38bdf8" }}>说明</h2>
          <ul style={{ fontSize: 12, color: "#cbd5e1", lineHeight: "1.6", margin: 0, paddingLeft: 16 }}>
            <li><strong>外设类型：</strong> led-array、seven-seg-4、lcd1602、matrix-keypad、logic-analyzer</li>
            <li><strong>示例固件：</strong> P1 流水灯、4 位数码管计数器、LCD1602 文字、UART 回显 + 键盘扫描</li>
            <li><strong>本地固件：</strong> 拖拽 .hex/.ihx 文件到画布，或点击"加载固件"按钮</li>
            <li><strong>调试信息：</strong> 拖拽 .cdb 文件加载 C 源码映射（Tauri 端由编译器生成）</li>
            <li><strong>双击改值：</strong> 暂停态下双击 SFR 可编辑，修改立即写入并刷新</li>
          </ul>
          <p style={{ fontSize: 11, color: "#64748b", marginTop: 8 }}>
            后端自动选择 Tauri（桌面）或 WASM（浏览器 Worker）。
          </p>
        </div>
      </div>
    </div>
  );
}
