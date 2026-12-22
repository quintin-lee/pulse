import { useEffect, useRef, useState } from "preact/hooks";
import type { LoadedBoard } from "../board/loader";
import type { BoardConfig } from "../board/schema";
import type { Board3DScene, CameraPreset } from "../scene3d/Board3DScene";

interface Props {
  board: LoadedBoard | null;
  config: BoardConfig | null;
  mcuLabel: string;
  clockLabel: string;
  boardRev: number;
  running: boolean;
  snapshotSeq?: number;
  cameraReq: { preset: CameraPreset; seq: number } | null;
}

/**
 * 3D 板卡视图容器：动态按需导入 Three.js 场景模块，避免增大 2D 初始首屏体积。
 */
export default function Board3DCanvas({
  board,
  config,
  mcuLabel,
  clockLabel,
  boardRev,
  running,
  snapshotSeq,
  cameraReq,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Board3DScene | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sceneReadySeq, setSceneReadySeq] = useState(0);
  const [hintOpen, setHintOpen] = useState(false);

  // 初始化并销毁 WebGL 3D 场景
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    import("../scene3d/Board3DScene")
      .then(({ Board3DScene: SceneCtor }) => {
        if (cancelled) return;
        const sc = new SceneCtor(el);
        sceneRef.current = sc;
        setLoading(false);
        setSceneReadySeq((n) => n + 1);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        setErrorMsg(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
      if (sceneRef.current) {
        sceneRef.current.dispose();
        sceneRef.current = null;
      }
    };
  }, []);

  // 同步当前板卡与 MCU / 晶振标识到 3D 场景
  const lastBoardRevRef = useRef(-1);
  useEffect(() => {
    const sc = sceneRef.current;
    if (!sc || !board || !config) return;
    const isNewBoard = lastBoardRevRef.current !== boardRev;
    lastBoardRevRef.current = boardRev;
    sc.setBoard(board, config, mcuLabel, clockLabel, isNewBoard);
  }, [sceneReadySeq, board, config, mcuLabel, clockLabel, boardRev]);

  // 同步运行态：暂停且相机静止时停止重复 WebGL 渲染以降低 GPU 占用
  useEffect(() => {
    sceneRef.current?.setRunning(running);
  }, [sceneReadySeq, running]);

  // 暂停态单步/复位/快照刷新时触发一次按需重绘
  useEffect(() => {
    if (!running) sceneRef.current?.requestRender();
  }, [sceneReadySeq, running, snapshotSeq]);

  // 响应斜视 / 俯视视角预设请求
  useEffect(() => {
    if (!cameraReq || !sceneRef.current) return;
    sceneRef.current.setCameraPreset(cameraReq.preset);
  }, [cameraReq]);

  return (
    <div className="board-3d-stage">
      <div ref={containerRef} className="board-3d-canvas-host" />
      {loading && (
        <div className="board-3d-overlay">正在加载 3D 开发板引擎…</div>
      )}
      {errorMsg && (
        <div className="board-3d-overlay error">
          3D WebGL 初始化失败：{errorMsg}
        </div>
      )}
      {!loading && !errorMsg && (
        <div className={`board-3d-hint${hintOpen ? " is-open" : ""}`}>
          {hintOpen ? (
            <>
              <span>左键拖拽旋转 · 右键拖拽平移 · 滚轮缩放 · 点击器件交互</span>
              <button
                type="button"
                className="board-3d-hint-btn"
                aria-label="收起 3D 操作提示"
                onClick={() => setHintOpen(false)}
              >
                ×
              </button>
            </>
          ) : (
            <button
              type="button"
              className="board-3d-hint-btn"
              aria-label="展开 3D 操作提示"
              title="查看 3D 操作提示"
              onClick={() => setHintOpen(true)}
            >
              ? 提示
            </button>
          )}
        </div>
      )}
    </div>
  );
}
