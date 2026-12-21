/**
 * Pulse 前端 ESM 外设插件示例（运行时导入，无需重新编译核心）。
 * 在「可视化板卡编辑器 → 外设插件」或命令面板「管理外设插件」中导入本文件即可使用。
 */
export default {
  apiVersion: 1,
  id: "pulse-heartbeat-led",
  name: "心跳灯模块",
  builderLabel: "脉冲心跳灯 (JS 插件)",
  shortTag: "HB",
  category: "display",
  color: "#a855f7",
  size: { w: 176, h: 64 },
  description: "监听指定引脚电平翻转并显示实时计数与呼吸发光效果",
  pins: [
    {
      key: "sig",
      label: "信号引脚 SIG",
      kind: "pin",
      default51: "P1.0",
      defaultArm: "PA1",
      defaultEsp: "GPIO2",
    },
  ],
  createDevice(config, host) {
    let lastLevel = false;
    let toggles = 0;
    const pinName = config.pins.sig ?? "";

    return {
      id: config.id,
      update(_events, _prevPins, snapshot) {
        const high = pinName ? host.readPinLevel(snapshot, pinName) : false;
        if (high !== lastLevel) {
          lastLevel = high;
          toggles += 1;
        }
      },
      reset() {
        lastLevel = false;
        toggles = 0;
      },
      render(ctx) {
        ctx.save();
        ctx.fillStyle = "#0f172a";
        ctx.strokeStyle = lastLevel ? "#a855f7" : "#334155";
        ctx.lineWidth = 1.5;
        ctx.fillRect(config.x, config.y, 176, 64);
        ctx.strokeRect(config.x, config.y, 176, 64);

        ctx.fillStyle = lastLevel ? "#c084fc" : "#1e293b";
        ctx.beginPath();
        ctx.arc(config.x + 28, config.y + 32, 13, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#f8fafc";
        ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
        ctx.fillText("心跳灯 (ESM)", config.x + 52, config.y + 26);

        ctx.fillStyle = "#94a3b8";
        ctx.font = "500 10px ui-monospace, monospace";
        ctx.fillText(`${pinName || "-"} · 翻转 ${toggles}`, config.x + 52, config.y + 44);
        ctx.restore();
      },
    };
  },
};
