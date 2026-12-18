import type { FramePayload } from "../backend/wasmBackend";
import type { VirtualDevice } from "./types";
export class BoardRenderer {
  private ctx: CanvasRenderingContext2D;
  private devices: VirtualDevice[] = [];
  private prevPins = new Uint8Array([0xFF, 0xFF, 0xFF, 0xFF]);
  public onFramePayload?: (payload: FramePayload) => void;

  constructor(private canvas: HTMLCanvasElement, width = 560, height = 220) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D 上下文初始化失败");
    ctx.scale(dpr, dpr);
    this.ctx = ctx;
  }

  public addDevice(device: VirtualDevice) {
    this.devices.push(device);
  }

  public reset() {
    this.prevPins.fill(0xFF);
    for (const dev of this.devices) dev.reset();
    // 复位后主动重绘初始态，避免切换板卡或复位后画布留白
    this.renderOnly();
  }

  private clearCanvas() {
    const { ctx, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  /** 仅重绘画布（用于暂停态用户点击虚拟按键/开关/逻辑分析仪控制条后的即时反馈） */
  public renderOnly() {
    this.clearCanvas();
    for (const dev of this.devices) {
      dev.render(this.ctx);
    }
  }

  public onFrame({ snapshot, events, frameCycles }: FramePayload) {
    // 1. 依次更新所有虚拟外设状态
    for (const dev of this.devices) {
      dev.update(events, this.prevPins, snapshot, frameCycles);
    }
    // 2. 保存本帧末尾引脚电平作为下一帧起点
    this.prevPins.set(snapshot.pins);

    // 3. 绘制虚拟开发板画布
    this.clearCanvas();
    for (const dev of this.devices) {
      dev.render(this.ctx);
    }

    // 4. 向外部回调汇报本帧（供 App 层同步 PC 等状态）
    this.onFramePayload?.({ snapshot, events, frameCycles });
  }
}
