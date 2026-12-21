import type { ComponentChildren } from "preact";
import type { DeviceConfig } from "../../board/schema";

export const QUICK_COLORS = ["#22c55e", "#38bdf8", "#ef4444", "#f59e0b", "#a855f7", "#ec4899", "#ffffff"];

export interface GenericForm {
  pins: Array<{ key: string; label: string; kind: "pin" | "port"; optional?: boolean }>;
  selects?: Array<{
    key: string;
    label: string;
    def: string;
    options: Array<{ value: string; label: string }>;
    patchProps?: (value: string) => Record<string, unknown>;
  }>;
  flags?: Array<{ key: string; label: string; def: boolean }>;
  numbers?: Array<{ key: string; label: string; def: number; min: number; max: number; step: number }>;
  texts?: Array<{ key: string; label: string; placeholder?: string }>;
  colors?: Array<{ key: string; label: string; def: string }>;
}

export const GENERIC_FORMS: Partial<Record<DeviceConfig["type"], GenericForm>> = {
  "led-matrix-8x8": {
    pins: [
      { key: "rows", label: "行端口 (ROW0–7)", kind: "port" },
      { key: "cols", label: "列端口 (COL0–7)", kind: "port" },
    ],
    flags: [
      { key: "rowActiveHigh", label: "行高电平有效（接阳极）", def: true },
      { key: "colActiveLow", label: "列低电平有效（接阴极）", def: true },
    ],
    colors: [{ key: "color", label: "点阵发光颜色", def: "#ef4444" }],
  },
  "shift-595": {
    pins: [
      { key: "ser", label: "SER 串行数据 (DS)", kind: "pin" },
      { key: "sck", label: "SRCLK 移位时钟 (SHCP)", kind: "pin" },
      { key: "rck", label: "RCLK 锁存时钟 (STCP)", kind: "pin" },
    ],
    flags: [{ key: "activeLow", label: "输出低电平点亮 LED", def: false }],
    colors: [{ key: "color", label: "输出 LED 颜色", def: "#22c55e" }],
  },
  stepper: {
    pins: [
      { key: "a", label: "IN1 → 线圈 A", kind: "pin" },
      { key: "b", label: "IN2 → 线圈 B", kind: "pin" },
      { key: "c", label: "IN3 → 线圈 C", kind: "pin" },
      { key: "d", label: "IN4 → 线圈 D", kind: "pin" },
    ],
    flags: [{ key: "activeHigh", label: "高电平使能线圈 (ULN2003)", def: true }],
    numbers: [{ key: "stepsPerRev", label: "每圈整步数", def: 2048, min: 4, max: 10000, step: 1 }],
  },
  "rgb-led": {
    pins: [
      { key: "r", label: "R 引脚", kind: "pin" },
      { key: "g", label: "G 引脚", kind: "pin" },
      { key: "b", label: "B 引脚", kind: "pin" },
    ],
    flags: [{ key: "commonAnode", label: "共阳极（低电平点亮）", def: true }],
  },
  "dc-motor": {
    pins: [
      { key: "pwm", label: "PWM 使能引脚", kind: "pin" },
      { key: "dir", label: "方向引脚（可选）", kind: "pin", optional: true },
    ],
    flags: [{ key: "activeHigh", label: "PWM 高电平有效", def: true }],
    numbers: [{ key: "maxRpm", label: "满占空比转速 (rpm)", def: 3000, min: 10, max: 30000, step: 10 }],
  },
  "rotary-encoder": {
    pins: [
      { key: "a", label: "A 相 (CLK)", kind: "pin" },
      { key: "b", label: "B 相 (DT)", kind: "pin" },
      { key: "sw", label: "按压开关 SW", kind: "pin" },
    ],
  },
  ds18b20: {
    pins: [{ key: "dq", label: "DQ 单总线数据", kind: "pin" }],
    numbers: [{ key: "tempC", label: "初始温度 (°C)", def: 25, min: -55, max: 125, step: 0.5 }],
  },
  at24c02: {
    pins: [
      { key: "scl", label: "SCL 时钟", kind: "pin" },
      { key: "sda", label: "SDA 数据", kind: "pin" },
    ],
    numbers: [{ key: "addr", label: "地址引脚 A2..A0", def: 0, min: 0, max: 7, step: 1 }],
  },
  ds1302: {
    pins: [
      { key: "rst", label: "RST / CE", kind: "pin" },
      { key: "sclk", label: "SCLK 时钟", kind: "pin" },
      { key: "io", label: "I/O 数据", kind: "pin" },
    ],
    flags: [{ key: "syncHostTime", label: "加载时同步电脑时间", def: true }],
  },
  "oled-ssd1306": {
    pins: [
      { key: "scl", label: "I2C SCL", kind: "pin" },
      { key: "sda", label: "I2C SDA", kind: "pin" },
    ],
    numbers: [{ key: "i2cAddr", label: "7-bit I2C 地址 (0x3C=60)", def: 60, min: 0, max: 127, step: 1 }],
    colors: [{ key: "color", label: "OLED 像素颜色", def: "#38bdf8" }],
  },
  "tft-lcd": {
    pins: [
      { key: "sck", label: "SPI SCK 时钟", kind: "pin" },
      { key: "mosi", label: "SPI MOSI 数据", kind: "pin" },
      { key: "dc", label: "D/C 命令/数据", kind: "pin" },
      { key: "cs", label: "CS 片选（可选）", kind: "pin", optional: true },
      { key: "rst", label: "RST 复位（可选）", kind: "pin", optional: true },
      { key: "bl", label: "BL 背光（可选）", kind: "pin", optional: true },
    ],
    selects: [
      {
        key: "controller",
        label: "TFT 控制器型号",
        def: "st7789",
        options: [
          { value: "st7789", label: "ST7789 (240×240)" },
          { value: "ili9341", label: "ILI9341 (240×320)" },
          { value: "st7735", label: "ST7735 (128×160)" },
          { value: "gc9a01", label: "GC9A01 (240×240 圆形表盘)" },
        ],
        patchProps: (v) => {
          switch (v) {
            case "ili9341":
              return { width: 240, height: 320, round: false };
            case "st7735":
              return { width: 128, height: 160, round: false };
            case "gc9a01":
              return { width: 240, height: 240, round: true };
            default:
              return { width: 240, height: 240, round: false };
          }
        },
      },
    ],
    numbers: [
      { key: "width", label: "面板宽度 (px)", def: 240, min: 16, max: 480, step: 1 },
      { key: "height", label: "面板高度 (px)", def: 240, min: 16, max: 480, step: 1 },
      { key: "xOffset", label: "X 偏移", def: 0, min: 0, max: 120, step: 1 },
      { key: "yOffset", label: "Y 偏移", def: 0, min: 0, max: 120, step: 1 },
      { key: "spiChannel", label: "SPI 通道号 (STM32=1 / ESP32=2)", def: 1, min: 0, max: 3, step: 1 },
    ],
    flags: [{ key: "round", label: "圆形表盘裁切 (GC9A01)", def: false }],
  },
  "ws2812-strip": {
    pins: [{ key: "din", label: "DIN 数据/PWM 引脚", kind: "pin" }],
    numbers: [
      { key: "count", label: "灯珠数量", def: 8, min: 1, max: 16, step: 1 },
      { key: "channel", label: "RMT/PWM 通道", def: 0, min: 0, max: 7, step: 1 },
    ],
  },
  "adc-pot": {
    pins: [{ key: "pin", label: "模拟输入引脚", kind: "pin" }],
    texts: [{ key: "label", label: "电位器标签", placeholder: "如 POT1 / VR1" }],
    numbers: [{ key: "initialMv", label: "初始电压 (mV)", def: 1650, min: 0, max: 3300, step: 50 }],
  },
  "traffic-light": {
    pins: [
      { key: "red", label: "红灯引脚", kind: "pin" },
      { key: "yellow", label: "黄灯引脚", kind: "pin" },
      { key: "green", label: "绿灯引脚", kind: "pin" },
    ],
    flags: [{ key: "activeLow", label: "低电平点亮（8051 推荐）", def: true }],
  },
  "servo-sg90": {
    pins: [{ key: "pwm", label: "PWM 控制引脚", kind: "pin" }],
    numbers: [{ key: "initialAngle", label: "初始角度 (0–180°)", def: 90, min: 0, max: 180, step: 5 }],
  },
  "env-sensor": {
    pins: [{ key: "pin", label: "DO/ADC 引脚", kind: "pin" }],
    selects: [
      {
        key: "kind",
        label: "传感器类型",
        def: "light",
        options: [
          { value: "light", label: "光敏电阻（光线 %）" },
          { value: "sound", label: "声音传感器（dB）" },
          { value: "distance", label: "超声波测距（cm）" },
        ],
      },
    ],
    texts: [{ key: "label", label: "显示名称", placeholder: "留空使用默认名称" }],
    numbers: [
      { key: "initialValue", label: "初始值 (0–100)", def: 40, min: 0, max: 100, step: 1 },
      { key: "threshold", label: "触发阈值 (0–100)", def: 50, min: 0, max: 100, step: 1 },
    ],
    flags: [{ key: "activeLow", label: "触发时输出低电平 (DO)", def: true }],
  },
};

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <FieldRow label={label}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
        <input
          type="color"
          value={value}
          onInput={(e) => onChange(e.currentTarget.value)}
          style={{ width: 28, height: 24, padding: 0, border: "none", background: "transparent", cursor: "pointer" }}
        />
        {QUICK_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            onClick={() => onChange(hex)}
            title={hex}
            style={{
              width: 16,
              height: 16,
              borderRadius: "50%",
              border: value.toLowerCase() === hex.toLowerCase() ? "2px solid #fff" : "1px solid var(--border-strong)",
              background: hex,
              cursor: "pointer",
              padding: 0,
            }}
          />
        ))}
      </div>
    </FieldRow>
  );
}

export function FieldRow({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{label}</span>
      {children}
    </div>
  );
}

export const miniBtnStyle = {
  width: 18,
  height: 14,
  padding: 0,
  border: "1px solid var(--border-subtle)",
  borderRadius: 3,
  background: "var(--bg-inset)",
  color: "var(--text-secondary)",
  fontSize: 8,
  lineHeight: 1,
  cursor: "pointer",
} as const;

export function inputStyle(width: number | string) {
  return {
    width,
    padding: "4px 7px",
    borderRadius: 4,
    border: "1px solid var(--border-strong)",
    background: "var(--bg-inset)",
    color: "var(--text-primary)",
    fontSize: 12,
    fontFamily: "var(--font-mono)",
  } as const;
}
