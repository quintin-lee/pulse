import type { BoardBlockContext } from "../../blocks/boardContext";
import type { UiMode } from "../../hooks/storage";
import {
  BINARY_OPS,
  DS1302_FIELD_LABELS,
  TFT_TOUCH_FIELD_LABELS,
  type BinaryOp,
  type Ds1302Field,
  type ExprNode,
  type TftTouchField,
} from "../../blocks/types";

interface Props {
  value: ExprNode;
  ctx: BoardBlockContext;
  varNames: string[];
  onChange: (next: ExprNode) => void;
  compact?: boolean;
  uiMode?: UiMode;
  expectedType?: "bool" | "number";
}

const BITWISE_BINARY_OPS = new Set<BinaryOp>(["&", "|", "^", "<<", ">>"]);

type ExprKind = ExprNode["kind"];

function defaultExprForKind(kind: ExprKind, ctx: BoardBlockContext, varNames: string[]): ExprNode {
  switch (kind) {
    case "number":
      return { kind: "number", value: 1 };
    case "var":
      return { kind: "var", name: varNames[0] ?? "count" };
    case "pin_read":
      return { kind: "pin_read", pin: ctx.defaultPin };
    case "port_read":
      return { kind: "port_read", port: ctx.defaultPort };
    case "button_pressed":
      return {
        kind: "button_pressed",
        deviceId: ctx.pushButtons[0]?.id ?? "buttons",
        index: 0,
      };
    case "dip_read":
      return {
        kind: "dip_read",
        deviceId: ctx.dipSwitches[0]?.id ?? "dip",
        index: 0,
      };
    case "keypad_scan":
      return {
        kind: "keypad_scan",
        deviceId: ctx.matrixKeypads[0]?.id ?? "keypad",
      };
    case "ds18b20_read_c":
      return {
        kind: "ds18b20_read_c",
        deviceId: ctx.ds18b20s[0]?.id ?? "ds18b20",
      };
    case "at24c02_read":
      return {
        kind: "at24c02_read",
        deviceId: ctx.at24c02s[0]?.id ?? "eeprom",
        addr: { kind: "number", value: 0, hex: true },
      };
    case "ds1302_read":
      return {
        kind: "ds1302_read",
        deviceId: ctx.ds1302s[0]?.id ?? "ds1302",
        field: "second",
      };
    case "encoder_step":
      return {
        kind: "encoder_step",
        deviceId: ctx.rotaryEncoders[0]?.id ?? "encoder",
      };
    case "encoder_button":
      return {
        kind: "encoder_button",
        deviceId: ctx.rotaryEncoders[0]?.id ?? "encoder",
      };
    case "adc_read":
      return {
        kind: "adc_read",
        deviceId: ctx.adcPots[0]?.id ?? "pot",
      };
    case "env_sensor_read":
      return {
        kind: "env_sensor_read",
        deviceId: ctx.envSensors[0]?.id ?? "env",
      };
    case "tft_touch":
      return {
        kind: "tft_touch",
        deviceId: ctx.tfts[0]?.id ?? "tft",
        field: "pressed",
      };
    case "uart_available":
      return { kind: "uart_available" };
    case "uart_read":
      return { kind: "uart_read" };
    case "random_range":
      return {
        kind: "random_range",
        min: { kind: "number", value: 1 },
        max: { kind: "number", value: 6 },
      };
    case "map_range":
      return {
        kind: "map_range",
        value: { kind: "var", name: varNames[0] ?? "val" },
        inMin: 0,
        inMax: 100,
        outMin: 0,
        outMax: 255,
      };
    case "unary":
      return { kind: "unary", op: "!", operand: { kind: "var", name: varNames[0] ?? "count" } };
    case "binary":
      return {
        kind: "binary",
        op: "==",
        left: { kind: "var", name: varNames[0] ?? "count" },
        right: { kind: "number", value: 0 },
      };
  }
}

export default function ExprEditor({
  value,
  ctx,
  varNames,
  onChange,
  compact = false,
  uiMode = "pro",
  expectedType,
}: Props) {
  const isKids = uiMode === "kids";
  const switchKind = (nextKind: ExprKind) => {
    if (nextKind === value.kind) return;
    onChange(defaultExprForKind(nextKind, ctx, varNames));
  };
  const showLowLevelPin = !isKids || value.kind === "pin_read";
  const showLowLevelPort = !isKids || value.kind === "port_read";
  const binaryOpsToShow = isKids
    ? BINARY_OPS.filter((op) => !BITWISE_BINARY_OPS.has(op) || (value.kind === "binary" && value.op === op))
    : BINARY_OPS;

  return (
    <span className={`block-expr${compact ? " compact" : ""}${expectedType === "bool" ? " is-bool-slot" : ""}`}>
      <select
        className="block-pill-select"
        value={value.kind}
        title={expectedType === "bool" ? "条件表达式类型（真/假）" : "表达式类型"}
        onChange={(e) => switchKind((e.currentTarget as HTMLSelectElement).value as ExprKind)}
      >
        <optgroup label="基础">
          <option value="number">数</option>
          <option value="var">变量</option>
          <option value="binary">运算 / 比较</option>
          <option value="unary">取反 / 单目</option>
        </optgroup>
        <optgroup label="板卡输入">
          <option value="button_pressed">按键按下</option>
          <option value="dip_read">拨码开关</option>
          <option value="keypad_scan">矩阵键盘</option>
          <option value="ds18b20_read_c">温度传感器</option>
          <option value="env_sensor_read">环境传感器 (光/声/距)</option>
          <option value="at24c02_read">读 EEPROM</option>
          <option value="ds1302_read">读时钟</option>
          <option value="encoder_step">编码器旋转</option>
          <option value="encoder_button">编码器按键</option>
          <option value="adc_read">
            {ctx.arch === "mcs51" ? "读 ADC (仅32位)" : "读 ADC"}
          </option>
          <option value="tft_touch">
            {ctx.arch === "mcs51" ? "TFT 触摸 (仅32位)" : "TFT 触摸"}
          </option>
          <option value="uart_available">串口有数据</option>
          <option value="uart_read">读串口</option>
          {showLowLevelPin && <option value="pin_read">读引脚</option>}
          {showLowLevelPort && <option value="port_read">读端口</option>}
        </optgroup>
        <optgroup label="数学与随机">
          <option value="random_range">随机数</option>
          <option value="map_range">数值映射</option>
        </optgroup>
      </select>

      {value.kind === "number" && (
        <>
          <input
            type="text"
            className="block-pill-input num"
            value={
              value.hex
                ? `0x${(Math.trunc(value.value) & 0xffff).toString(16).toUpperCase().padStart((Math.trunc(value.value) & 0xffff) > 0xff ? 4 : 2, "0")}`
                : String(value.value)
            }
            onChange={(e) => {
              const raw = (e.currentTarget as HTMLInputElement).value.trim();
              const isHex = raw.toLowerCase().startsWith("0x");
              const parsed = isHex ? parseInt(raw, 16) : parseInt(raw, 10);
              onChange({
                kind: "number",
                value: Number.isFinite(parsed) ? parsed : 0,
                hex: isHex,
              });
            }}
          />
        </>
      )}

      {value.kind === "var" && (
        <input
          type="text"
          className="block-pill-input var"
          list="pulse-block-vars"
          value={value.name}
          placeholder="变量名"
          onChange={(e) =>
            onChange({ kind: "var", name: (e.currentTarget as HTMLInputElement).value })
          }
        />
      )}

      {value.kind === "pin_read" && (
        <select
          className="block-pill-select"
          value={value.pin}
          onChange={(e) =>
            onChange({ kind: "pin_read", pin: (e.currentTarget as HTMLSelectElement).value })
          }
        >
          {ctx.pins.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}

      {value.kind === "port_read" && (
        <select
          className="block-pill-select"
          value={value.port}
          onChange={(e) =>
            onChange({ kind: "port_read", port: (e.currentTarget as HTMLSelectElement).value })
          }
        >
          {ctx.ports.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}

      {value.kind === "button_pressed" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                ...value,
                deviceId: (e.currentTarget as HTMLSelectElement).value,
                index: 0,
              })
            }
          >
            {ctx.pushButtons.length > 0 ? (
              ctx.pushButtons.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <select
            className="block-pill-select"
            value={String(value.index)}
            onChange={(e) =>
              onChange({ ...value, index: Number((e.currentTarget as HTMLSelectElement).value) })
            }
          >
            {(
              ctx.pushButtons.find((d) => d.id === value.deviceId)?.labels ?? [
                "K1",
                "K2",
                "K3",
                "K4",
              ]
            ).map((lbl, idx) => (
              <option key={`${lbl}-${idx}`} value={String(idx)}>
                {lbl}
              </option>
            ))}
          </select>
          <span className="block-kw">按下</span>
        </>
      )}

      {value.kind === "dip_read" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                ...value,
                deviceId: (e.currentTarget as HTMLSelectElement).value,
                index: 0,
              })
            }
          >
            {ctx.dipSwitches.length > 0 ? (
              ctx.dipSwitches.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <select
            className="block-pill-select"
            value={String(value.index)}
            onChange={(e) =>
              onChange({ ...value, index: Number((e.currentTarget as HTMLSelectElement).value) })
            }
          >
            {(
              ctx.dipSwitches.find((d) => d.id === value.deviceId)?.switches ?? [
                "0",
                "1",
                "2",
                "3",
                "4",
                "5",
                "6",
                "7",
              ]
            ).map((_, idx) => (
              <option key={idx} value={String(idx)}>
                SW{idx}
              </option>
            ))}
          </select>
        </>
      )}

      {value.kind === "keypad_scan" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "keypad_scan",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.matrixKeypads.length > 0 ? (
              ctx.matrixKeypads.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">按键值</span>
        </>
      )}

      {value.kind === "ds18b20_read_c" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "ds18b20_read_c",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.ds18b20s.length > 0 ? (
              ctx.ds18b20s.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">°C</span>
        </>
      )}

      {value.kind === "at24c02_read" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                ...value,
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.at24c02s.length > 0 ? (
              ctx.at24c02s.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">地址</span>
          <ExprEditor
            value={value.addr}
            ctx={ctx}
            varNames={varNames}
            compact
            onChange={(addr) => onChange({ ...value, addr })}
          />
        </>
      )}

      {value.kind === "ds1302_read" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                ...value,
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.ds1302s.length > 0 ? (
              ctx.ds1302s.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <select
            className="block-pill-select"
            value={value.field}
            onChange={(e) =>
              onChange({
                ...value,
                field: (e.currentTarget as HTMLSelectElement).value as Ds1302Field,
              })
            }
          >
            {(Object.keys(DS1302_FIELD_LABELS) as Ds1302Field[]).map((f) => (
              <option key={f} value={f}>
                {DS1302_FIELD_LABELS[f]}
              </option>
            ))}
          </select>
        </>
      )}

      {value.kind === "encoder_step" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "encoder_step",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.rotaryEncoders.length > 0 ? (
              ctx.rotaryEncoders.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">方向(1顺/2逆)</span>
        </>
      )}

      {value.kind === "encoder_button" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "encoder_button",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.rotaryEncoders.length > 0 ? (
              ctx.rotaryEncoders.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">按下</span>
        </>
      )}

      {value.kind === "adc_read" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "adc_read",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.adcPots.length > 0 ? (
              ctx.adcPots.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">(0-4095)</span>
        </>
      )}

      {value.kind === "env_sensor_read" && (
        <>
          <select
            className="block-pill-select"
            value={value.deviceId}
            onChange={(e) =>
              onChange({
                kind: "env_sensor_read",
                deviceId: (e.currentTarget as HTMLSelectElement).value,
              })
            }
          >
            {ctx.envSensors.length > 0 ? (
              ctx.envSensors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))
            ) : (
              <option value={value.deviceId}>{value.deviceId}</option>
            )}
          </select>
          <span className="block-kw">(0-100)</span>
        </>
      )}

      {value.kind === "tft_touch" && (
        <>
          {ctx.tfts.length > 1 && (
            <select
              className="block-pill-select"
              value={value.deviceId}
              onChange={(e) =>
                onChange({
                  ...value,
                  deviceId: (e.currentTarget as HTMLSelectElement).value,
                })
              }
            >
              {ctx.tfts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))}
            </select>
          )}
          <select
            className="block-pill-select"
            value={value.field}
            onChange={(e) =>
              onChange({
                ...value,
                field: (e.currentTarget as HTMLSelectElement).value as TftTouchField,
              })
            }
          >
            {(Object.keys(TFT_TOUCH_FIELD_LABELS) as TftTouchField[]).map((f) => (
              <option key={f} value={f}>
                {TFT_TOUCH_FIELD_LABELS[f]}
              </option>
            ))}
          </select>
        </>
      )}

      {value.kind === "uart_available" && <span className="block-kw">有数据</span>}
      {value.kind === "uart_read" && <span className="block-kw">1字节</span>}

      {value.kind === "random_range" && (
        <>
          <ExprEditor
            value={value.min}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(min) => onChange({ ...value, min })}
          />
          <span className="block-kw">~</span>
          <ExprEditor
            value={value.max}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(max) => onChange({ ...value, max })}
          />
        </>
      )}

      {value.kind === "map_range" && (
        <>
          <ExprEditor
            value={value.value}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(nextVal) => onChange({ ...value, value: nextVal })}
          />
          <span className="block-kw">从</span>
          <input
            type="number"
            className="block-pill-input num"
            value={value.inMin}
            onChange={(e) =>
              onChange({ ...value, inMin: Number((e.currentTarget as HTMLInputElement).value) || 0 })
            }
          />
          <span className="block-kw">~</span>
          <input
            type="number"
            className="block-pill-input num"
            value={value.inMax}
            onChange={(e) =>
              onChange({ ...value, inMax: Number((e.currentTarget as HTMLInputElement).value) || 0 })
            }
          />
          <span className="block-kw">→</span>
          <input
            type="number"
            className="block-pill-input num"
            value={value.outMin}
            onChange={(e) =>
              onChange({ ...value, outMin: Number((e.currentTarget as HTMLInputElement).value) || 0 })
            }
          />
          <span className="block-kw">~</span>
          <input
            type="number"
            className="block-pill-input num"
            value={value.outMax}
            onChange={(e) =>
              onChange({ ...value, outMax: Number((e.currentTarget as HTMLInputElement).value) || 0 })
            }
          />
        </>
      )}

      {value.kind === "unary" && (
        <>
          <select
            className="block-pill-select"
            value={value.op}
            onChange={(e) =>
              onChange({
                ...value,
                op: (e.currentTarget as HTMLSelectElement).value as "~" | "!",
              })
            }
          >
            <option value="!">!</option>
            {(!isKids || value.op === "~") && <option value="~">~</option>}
          </select>
          <ExprEditor
            value={value.operand}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(operand) => onChange({ ...value, operand })}
          />
        </>
      )}

      {value.kind === "binary" && (
        <>
          <ExprEditor
            value={value.left}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(left) => onChange({ ...value, left })}
          />
          <select
            className="block-pill-select op"
            value={value.op}
            onChange={(e) =>
              onChange({
                ...value,
                op: (e.currentTarget as HTMLSelectElement).value as BinaryOp,
              })
            }
          >
            {binaryOpsToShow.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          <ExprEditor
            value={value.right}
            ctx={ctx}
            varNames={varNames}
            compact
            uiMode={uiMode}
            onChange={(right) => onChange({ ...value, right })}
          />
        </>
      )}
    </span>
  );
}
