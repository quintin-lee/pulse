//! 不可信输入解析器健壮性测试：HEX / Wire v2 / CDB / 声明式插件 JSON。
//!
//! 这些解析器直接消费用户拖入或导入的文件内容（WASM、Tauri、CLI 共用），
//! 必须保证任意输入要么成功返回、要么返回错误，绝不 panic 或栈溢出。

use pulse_core::arch::McuArch;
use pulse_core::firmware::load_intel_hex_into_region;
use pulse_core::wire::TlvType;
use pulse_core::{decode_wire_v2, parse_declarative_plugin_json, DebugMap, WireV2Builder};

/// 确定性 xorshift32 PRNG：保证测试可复现，无需外部依赖
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() as usize) % n.max(1)
    }
}

fn mutate_bytes(seed: &[u8], rng: &mut Rng, ops: usize) -> Vec<u8> {
    let mut buf = seed.to_vec();
    for _ in 0..ops {
        if buf.is_empty() {
            buf.push(rng.next() as u8);
            continue;
        }
        match rng.next() % 4 {
            0 => {
                let idx = rng.below(buf.len());
                buf[idx] = rng.next() as u8;
            }
            1 => {
                let idx = rng.below(buf.len());
                buf[idx] ^= 1 << (rng.next() % 8);
            }
            2 => {
                let idx = rng.below(buf.len());
                buf.insert(idx, rng.next() as u8);
            }
            _ => {
                let idx = rng.below(buf.len());
                buf.remove(idx);
            }
        }
    }
    buf
}

fn mutate_string(seed: &str, rng: &mut Rng, ops: usize) -> String {
    let mut chars: Vec<char> = seed.chars().collect();
    let alphabet: Vec<char> = ":=$,()[]{}<>\"\\0189aAfF.:; -_@\n\r\t".chars().collect();
    for _ in 0..ops {
        if chars.is_empty() {
            chars.push(alphabet[rng.below(alphabet.len())]);
            continue;
        }
        match rng.next() % 4 {
            0 => {
                let idx = rng.below(chars.len());
                chars[idx] = alphabet[rng.below(alphabet.len())];
            }
            1 => {
                let idx = rng.below(chars.len());
                chars[idx] = (rng.next() % 0x80) as u8 as char;
            }
            2 => {
                let idx = rng.below(chars.len());
                chars.insert(idx, alphabet[rng.below(alphabet.len())]);
            }
            _ => {
                let idx = rng.below(chars.len());
                chars.remove(idx);
            }
        }
    }
    chars.into_iter().collect()
}

fn hex_line(bytes: &[u8], rec_type: u8, addr: u16) -> String {
    let count = bytes.len() as u8;
    let mut sum = count
        .wrapping_add((addr >> 8) as u8)
        .wrapping_add((addr & 0xFF) as u8)
        .wrapping_add(rec_type);
    for &b in bytes {
        sum = sum.wrapping_add(b);
    }
    let mut s = format!(":{:02X}{:04X}{:02X}", count, addr, rec_type);
    for &b in bytes {
        s.push_str(&format!("{:02X}", b));
    }
    s.push_str(&format!("{:02X}", sum.wrapping_neg()));
    s
}

fn valid_hex() -> String {
    format!(
        "{}\n{}\n{}\n{}\n",
        hex_line(&[0x00, 0x01], 0x04, 0),
        hex_line(&[0x12, 0x34, 0x56, 0x78], 0x00, 0x0100),
        hex_line(&[0x00, 0x02], 0x02, 0),
        hex_line(&[], 0x01, 0)
    )
}

#[test]
fn intel_hex_mutations_never_panic() {
    let mut rng = Rng(0xC0FF_EE01);
    let seed = valid_hex();
    for _ in 0..400 {
        let ops = 1 + rng.below(12);
        let mutated = mutate_string(&seed, &mut rng, ops);
        let mut rom = [0u8; 65536];
        let _ = load_intel_hex_into_region(&mutated, 0, &mut rom);
        let mut small = vec![0u8; 256];
        let _ = load_intel_hex_into_region(&mutated, 0x0800_0000, &mut small);
    }
}

#[test]
fn intel_hex_random_ascii_lines_never_panic() {
    let mut rng = Rng(0xC0FF_EE02);
    for _ in 0..400 {
        let lines: Vec<String> = (0..1 + rng.below(4))
            .map(|_| {
                let len = rng.below(48);
                (0..len)
                    .map(|_| {
                        const ALPHABET: &[u8] = b":0123456789ABCDEFabcdef \n\r\txyz";
                        ALPHABET[rng.below(ALPHABET.len())] as char
                    })
                    .collect()
            })
            .collect();
        let text = lines.join("\n");
        let mut rom = [0u8; 65536];
        let _ = load_intel_hex_into_region(&text, 0, &mut rom);
    }
}

fn valid_wire_frame() -> Vec<u8> {
    let mut b = WireV2Builder::new(McuArch::ArmCortexM, 0x0800_0100, 12345, 0, 0, 0);
    b.push_tlv(TlvType::CoreRegsArmCm, &[0x11; 64]);
    b.push_gpio_snapshot(32, &[0xAA, 0x55, 0x00, 0xFF], &[0xFF, 0x00, 0xFF, 0x00]);
    b.push_event(pulse_core::EventV2 {
        cycle_offset: 12,
        kind: pulse_core::EventKind::PinChange,
        channel: 0,
        pin_or_sub: 3,
        value: 1,
    });
    b.finish()
}

#[test]
fn wire_v2_mutations_never_panic() {
    let mut rng = Rng(0xC0FF_EE03);
    let seed = valid_wire_frame();
    for _ in 0..600 {
        let ops = 1 + rng.below(10);
        let mutated = mutate_bytes(&seed, &mut rng, ops);
        let _ = decode_wire_v2(&mutated);
    }
}

#[test]
fn wire_v2_random_bytes_never_panic() {
    let mut rng = Rng(0xC0FF_EE04);
    for _ in 0..600 {
        let len = rng.below(160);
        let mut buf: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
        // 部分样本保留魔数与前缀，直接打 TLV/事件边界解析
        if rng.below(2) == 0 && buf.len() >= 3 {
            buf[0] = b'P';
            buf[1] = b'2';
            buf[2] = 2;
        }
        let _ = decode_wire_v2(&buf);
    }
}

#[test]
fn wire_v2_deep_tlv_count_does_not_over_allocate() {
    // 32B 头 + 4B 事件区，头里声明 65535 个 TLV：不得因此预分配巨量内存
    let mut frame = vec![0u8; 36];
    frame[0..2].copy_from_slice(b"P2");
    frame[2] = 2;
    frame[18..20].copy_from_slice(&u16::MAX.to_le_bytes());
    frame[20..24].copy_from_slice(&32u32.to_le_bytes());
    let err = decode_wire_v2(&frame).unwrap_err();
    assert!(!err.is_empty());
}

const VALID_CDB: &str = "\
M:main
F:G$main$0_0$0({2}DF,SV:S),Z,0,0,0,0,0
S:G$counter$0_0$0({1}SC:U),E,0,0
L:G$counter$0_0$0:8
L:G$delay$0_0$0:30
L:XG$delay$0_0$0:3F
L:G$main$0_0$0:40
L:XG$main$0_0$0:5F
L:C$main.c$4$0_0$1:30
L:C$main.c$5$1_0$2:34
S:L$delay$sloc0$1$0({2}SI:U),B,1,2
L:L$delay$sloc0$1$0:3
S:L$delay$t$1$0({2}SI:U),R,3,5
";

#[test]
fn cdb_mutations_never_panic() {
    let mut rng = Rng(0xC0FF_EE05);
    for _ in 0..400 {
        let ops = 1 + rng.below(12);
        let mutated = mutate_string(VALID_CDB, &mut rng, ops);
        let map = DebugMap::parse_cdb(&mutated);
        // 确认解析结果自身可安全自洽查询
        for file in map.files() {
            for (line, addr) in map.line_addrs(&file) {
                let _ = map.lookup_pc(addr);
                let _ = map.addr_for_line(&file, line);
            }
        }
    }
}

#[test]
fn cdb_random_symbols_never_panic() {
    let mut rng = Rng(0xC0FF_EE06);
    for _ in 0..300 {
        let mut text = String::new();
        for _ in 0..rng.below(30) {
            let prefix = ["L:C$", "L:G$", "L:F", "L:L", "S:", "S:L", "L:XG$", "L:XF"][rng.below(8)];
            text.push_str(prefix);
            let len = rng.below(40);
            for _ in 0..len {
                const ALPHABET: &[u8] = b"$:(),{}[]0123456789abcdefABCDEF._- \n";
                text.push(ALPHABET[rng.below(ALPHABET.len())] as char);
            }
            text.push('\n');
        }
        let _ = DebugMap::parse_cdb(&text);
    }
}

const VALID_PLUGIN_JSON: &str = r#"{
  "kind": "i2c",
  "name": "bme280",
  "addr": "0x76",
  "mode": "regmap",
  "default": "0x00",
  "regs": { "0xD0": "0x60", "0xF7": "0x80" },
  "ro": ["0xD0", "0xD1"]
}"#;

#[test]
fn declarative_plugin_json_mutations_never_panic() {
    let mut rng = Rng(0xC0FF_EE07);
    for _ in 0..600 {
        let ops = 1 + rng.below(16);
        let mutated = mutate_string(VALID_PLUGIN_JSON, &mut rng, ops);
        let _ = parse_declarative_plugin_json(&mutated);
    }
}

#[test]
fn declarative_plugin_json_rejects_deep_nesting() {
    // 20KB 深嵌套数组：旧实现会无限递归导致栈溢出
    let depth = 20_000;
    let mut json = String::with_capacity(depth * 2 + 2);
    for _ in 0..depth {
        json.push('[');
    }
    for _ in 0..depth {
        json.push(']');
    }
    assert!(parse_declarative_plugin_json(&json).is_err());

    let mut obj = String::new();
    for _ in 0..depth {
        obj.push_str("{\"a\":");
    }
    obj.push('1');
    for _ in 0..depth {
        obj.push('}');
    }
    assert!(parse_declarative_plugin_json(&obj).is_err());
}

#[test]
fn declarative_plugin_json_accepts_nesting_below_limit() {
    let depth = 32;
    let mut json = String::from("{\"kind\":\"pin\",\"name\":\"p\",\"extra\":");
    for _ in 0..depth {
        json.push('[');
    }
    json.push('1');
    for _ in 0..depth {
        json.push(']');
    }
    json.push_str(",\"pins\":{\"p0\":\"P3.2\"},\"rule\":\"invert\"}");
    // 合法嵌套应正常解析（深度 32 < 上限 64）
    assert!(parse_declarative_plugin_json(&json).is_ok());
}

#[test]
fn declarative_plugin_json_random_bytes_never_panic() {
    let mut rng = Rng(0xC0FF_EE08);
    for _ in 0..500 {
        let len = rng.below(120);
        // 仅生成合法 UTF-8，聚焦解析逻辑而非 UTF-8 校验
        let text: String = (0..len)
            .map(|_| {
                const ALPHABET: &[u8] = b"{}[]\":,0123456789.eE+-truefalsnul\\u \t\r\n";
                ALPHABET[rng.below(ALPHABET.len())] as char
            })
            .collect();
        let _ = parse_declarative_plugin_json(&text);
    }
}
