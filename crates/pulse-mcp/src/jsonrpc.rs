//! 零外部依赖 JSON-RPC 2.0 编解码（复用 `pulse_sim::plugin::JsonParser`）。

use std::collections::BTreeMap;

use pulse_sim::plugin::{escape_json, JsonParser, JsonValue};

pub struct RpcRequest {
    pub id: Option<JsonValue>,
    pub method: String,
    pub params: BTreeMap<String, JsonValue>,
}

pub fn parse_request(line: &str) -> Result<RpcRequest, String> {
    let root = JsonParser::new(line).parse_root()?;
    let obj = root
        .as_object()
        .ok_or_else(|| "JSON-RPC request must be an object".to_string())?;
    let method = obj
        .get("method")
        .and_then(JsonValue::as_str)
        .ok_or_else(|| "JSON-RPC request missing string 'method'".to_string())?
        .to_string();
    let id = obj.get("id").cloned();
    let params = obj
        .get("params")
        .and_then(JsonValue::as_object)
        .cloned()
        .unwrap_or_default();
    Ok(RpcRequest { id, method, params })
}

pub fn ok_response(id: &JsonValue, result_raw_json: &str) -> String {
    format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{result_raw_json}}}",
        id.to_raw_json()
    )
}

pub fn err_response(id: &JsonValue, code: i32, message: &str) -> String {
    format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":{code},\"message\":\"{}\"}}}}",
        id.to_raw_json(),
        escape_json(message)
    )
}

pub fn tool_text_result(text: &str) -> String {
    format!(
        "{{\"content\":[{{\"type\":\"text\",\"text\":\"{}\"}}],\"isError\":false}}",
        escape_json(text)
    )
}

pub fn tool_error_result(message: &str) -> String {
    format!(
        "{{\"content\":[{{\"type\":\"text\",\"text\":\"{}\"}}],\"isError\":true}}",
        escape_json(message)
    )
}

pub fn json_str(s: &str) -> String {
    format!("\"{}\"", escape_json(s))
}
