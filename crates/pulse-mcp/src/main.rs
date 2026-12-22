mod jsonrpc;
mod session;
mod tools;

use std::env;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process;

use jsonrpc::{err_response, ok_response, parse_request};
use session::SessionManager;
use tools::{dispatch_tool, tools_list_json};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

pub(crate) fn handle_jsonrpc_line(mgr: &mut SessionManager, line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let req = match parse_request(trimmed) {
        Ok(r) => r,
        Err(e) => {
            return Some(format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{{\"code\":-32700,\"message\":\"Parse error: {}\"}}}}",
                pulse_sim::plugin::escape_json(&e)
            ));
        }
    };

    let Some(id) = req.id else {
        // Notification (e.g. notifications/initialized) — no response
        return None;
    };

    let resp = match req.method.as_str() {
        "initialize" => ok_response(
            &id,
            &format!(
                "{{\"protocolVersion\":\"{MCP_PROTOCOL_VERSION}\",\"capabilities\":{{\"tools\":{{}}}},\"serverInfo\":{{\"name\":\"pulse-mcp\",\"version\":\"{}\"}}}}",
                env!("CARGO_PKG_VERSION")
            ),
        ),
        "ping" => ok_response(&id, "{}"),
        "tools/list" => ok_response(&id, tools_list_json()),
        "resources/list" => ok_response(&id, "{\"resources\":[]}"),
        "tools/call" => {
            let Some(tool_name) = req
                .params
                .get("name")
                .and_then(pulse_sim::plugin::JsonValue::as_str)
            else {
                return Some(err_response(&id, -32602, "tools/call missing 'name'"));
            };
            let args = req
                .params
                .get("arguments")
                .and_then(pulse_sim::plugin::JsonValue::as_object)
                .cloned()
                .unwrap_or_default();
            let result = dispatch_tool(mgr, tool_name, &args);
            ok_response(&id, &result)
        }
        other => err_response(&id, -32601, &format!("Method not found: {other}")),
    };
    Some(resp)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut workspace: Option<PathBuf> = None;
    let mut allow_any_path = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--workspace" => {
                i += 1;
                let Some(dir) = args.get(i) else {
                    eprintln!("Missing value for --workspace");
                    process::exit(1);
                };
                workspace = Some(PathBuf::from(dir));
            }
            "--allow-any-path" => {
                allow_any_path = true;
            }
            "--help" | "-h" => {
                println!("Usage: pulse-mcp [--workspace DIR] [--allow-any-path]");
                return;
            }
            other => {
                eprintln!("Unknown argument: {other}");
                process::exit(1);
            }
        }
        i += 1;
    }

    let root =
        workspace.unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let mut mgr = SessionManager::new(root, allow_any_path);

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out_lock = stdout.lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        if let Some(resp) = handle_jsonrpc_line(&mut mgr, &line) {
            if writeln!(out_lock, "{resp}").is_err() || out_lock.flush().is_err() {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn mcp_initialize_list_full_debug_loop_and_path_guard() {
        let ws = env::temp_dir().join(format!("pulse_mcp_test_{}", process::id()));
        let _ = fs::remove_dir_all(&ws);
        fs::create_dir_all(&ws).unwrap();

        // Build ARM-CM binary: SYS_WRITE0("MCP\0") then SYS_EXIT(0)
        let mut bin = vec![0xFFu8; 0x120];
        bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
        bin[0x100..0x102].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x110
        bin[0x102..0x104].copy_from_slice(&0x2004u16.to_le_bytes()); // MOVS R0, #4
        bin[0x104..0x106].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
        bin[0x106..0x108].copy_from_slice(&0x4903u16.to_le_bytes()); // LDR R1, [PC, #12] -> 0x114
        bin[0x108..0x10A].copy_from_slice(&0x2018u16.to_le_bytes()); // MOVS R0, #0x18
        bin[0x10A..0x10C].copy_from_slice(&0xBEABu16.to_le_bytes()); // BKPT #0xAB
        bin[0x110..0x114].copy_from_slice(&0x0800_0118u32.to_le_bytes());
        bin[0x114..0x118].copy_from_slice(&0x20026u32.to_le_bytes());
        bin[0x118..0x11C].copy_from_slice(b"MCP\0");
        let fw_path = ws.join("fw.bin");
        fs::write(&fw_path, &bin).unwrap();

        let mut mgr = SessionManager::new(ws.clone(), false);

        // initialize & notification
        let init = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
        )
        .unwrap();
        assert!(init.contains("\"pulse-mcp\""));
        assert!(handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        )
        .is_none());

        let list = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        )
        .unwrap();
        assert!(list.contains("pulse_create_session"));
        assert!(list.contains("pulse_capture_tft"));

        // Path traversal rejected
        let bad = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pulse_create_session","arguments":{"mcu":"stm32f103c8t6","firmware_path":"../../etc/passwd"}}}"#,
        )
        .unwrap();
        assert!(bad.contains("\"isError\":true"));

        // Create session -> breakpoint -> run -> inspect -> run to semihost exit -> close
        let create = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"pulse_create_session","arguments":{"mcu":"stm32f103c8t6","firmware_path":"fw.bin","semihosting":true}}}"#,
        )
        .unwrap();
        assert!(create.contains("\"session_id\":\"s1\"") || create.contains("s1"));
        assert!(create.contains("\"isError\":false"));

        let bp = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"pulse_set_breakpoint","arguments":{"session_id":"s1","addr":"0x08000104"}}}"#,
        )
        .unwrap();
        assert!(bp.contains("\"isError\":false"));

        let run1 = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"pulse_run","arguments":{"session_id":"s1","max_cycles":100}}}"#,
        )
        .unwrap();
        assert!(run1.contains("breakpoint"));

        let regs = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"pulse_inspect","arguments":{"session_id":"s1","what":"regs"}}}"#,
        )
        .unwrap();
        assert!(regs.contains("0x08000104"));

        let dis = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"pulse_inspect","arguments":{"session_id":"s1","what":"disasm","count":4}}}"#,
        )
        .unwrap();
        assert!(dis.contains("BKPT"));

        let _ = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"pulse_set_breakpoint","arguments":{"session_id":"s1","addr":"0x08000104","enabled":false}}}"#,
        );
        let run2 = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"pulse_run","arguments":{"session_id":"s1","max_cycles":100}}}"#,
        )
        .unwrap();
        assert!(run2.contains("semihost_exit(0)"));
        assert!(run2.contains("MCP"));

        let close = handle_jsonrpc_line(
            &mut mgr,
            r#"{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"pulse_close_session","arguments":{"session_id":"s1"}}}"#,
        )
        .unwrap();
        assert!(close.contains("true"));

        let _ = fs::remove_dir_all(&ws);
    }
}
