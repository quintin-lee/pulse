import type { ComponentChildren } from "preact";
import type { DeviceConfig, PinName, PortName } from "../../board/schema";

const MCS51_PORTS: PortName[] = ["P0", "P1", "P2", "P3"];
const MCS51_PINS: PinName[] = MCS51_PORTS.flatMap((p) =>
  Array.from({ length: 8 }, (_, b) => `${p}.${b}` as PinName),
);
const STM32_PORTS_BASE: PortName[] = ["PA", "PB", "PC"];
const STM32_PORTS_F4: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF", "PG", "PH", "PI"];

export function getArchPinChoices(model: string): {
  ports: PortName[];
  pins: PinName[];
  isArm: boolean;
  isEsp: boolean;
} {
  const m = model.trim().toLowerCase();
  if (m.startsWith("stm32f4")) {
    const pins = STM32_PORTS_F4.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_F4, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32")) {
    const pins = STM32_PORTS_BASE.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_BASE, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("esp32")) {
    const count = m.includes("c3") ? 22 : m.includes("s3") ? 49 : 40;
    const pins = Array.from({ length: count }, (_, i) => `GPIO${i}` as PinName);
    return { ports: MCS51_PORTS, pins, isArm: false, isEsp: true };
  }
  return { ports: MCS51_PORTS, pins: MCS51_PINS, isArm: false, isEsp: false };
}

export const QUICK_COLORS = ["#22c55e", "#38bdf8", "#ef4444", "#f59e0b", "#a855f7", "#ec4899", "#ffffff"];

export interface GenericForm {
  pins: Array<{ key: string; label: string; kind: "pin" | "port"; optional?: boolean }>;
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
