use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::error::QemuBridgeError;

pub struct QmpClient {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
}

impl QmpClient {
    pub fn connect_with_timeout(
        addr: SocketAddr,
        timeout: Duration,
    ) -> Result<Self, QemuBridgeError> {
        let deadline = Instant::now() + timeout;
        let stream = loop {
            match TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
                Ok(s) => break s,
                Err(e) => {
                    if Instant::now() >= deadline {
                        return Err(QemuBridgeError::BootTimeout {
                            timeout_ms: timeout.as_millis() as u64,
                            stderr_tail: format!("QMP 连接失败 ({addr}): {e}"),
                        });
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        };

        stream.set_read_timeout(Some(Duration::from_millis(1000)))?;
        stream.set_write_timeout(Some(Duration::from_millis(1000)))?;
        let writer = stream.try_clone()?;
        let mut client = Self {
            reader: BufReader::new(stream),
            writer,
        };
        client.handshake()?;
        Ok(client)
    }

    fn handshake(&mut self) -> Result<(), QemuBridgeError> {
        let mut greeting = String::new();
        self.reader.read_line(&mut greeting)?;
        if !greeting.contains("QMP") {
            return Err(QemuBridgeError::Io(format!(
                "QMP 握手返回异常响应: {greeting}"
            )));
        }
        let _ = self.execute(r#"{"execute":"qmp_capabilities"}"#)?;
        Ok(())
    }

    pub fn execute(&mut self, cmd_json: &str) -> Result<Value, QemuBridgeError> {
        let line = format!("{}\n", cmd_json.trim_end());
        self.writer.write_all(line.as_bytes())?;
        self.writer.flush()?;

        loop {
            let mut resp = String::new();
            let n = self.reader.read_line(&mut resp)?;
            if n == 0 {
                return Err(QemuBridgeError::QemuCrashed {
                    code: None,
                    stderr_tail: "QMP 通道对端关闭".to_string(),
                });
            }
            let val: Value = serde_json::from_str(resp.trim())
                .map_err(|e| QemuBridgeError::Io(format!("QMP JSON 解析失败: {e}")))?;
            if val.get("event").is_some() {
                continue;
            }
            if let Some(err) = val.get("error") {
                return Err(QemuBridgeError::Io(format!("QMP 命令错误: {err}")));
            }
            return Ok(val);
        }
    }

    pub fn stop(&mut self) -> Result<(), QemuBridgeError> {
        self.execute(r#"{"execute":"stop"}"#).map(|_| ())
    }

    pub fn cont(&mut self) -> Result<(), QemuBridgeError> {
        self.execute(r#"{"execute":"cont"}"#).map(|_| ())
    }

    pub fn system_reset(&mut self) -> Result<(), QemuBridgeError> {
        self.execute(r#"{"execute":"system_reset"}"#).map(|_| ())
    }

    pub fn quit(&mut self) -> Result<(), QemuBridgeError> {
        self.execute(r#"{"execute":"quit"}"#).map(|_| ())
    }

    pub fn query_running(&mut self) -> Result<bool, QemuBridgeError> {
        let val = self.execute(r#"{"execute":"query-status"}"#)?;
        Ok(val
            .get("return")
            .and_then(|r| r.get("running"))
            .and_then(Value::as_bool)
            .unwrap_or(false))
    }

    /// 安全挂载宿主机回环端口转发（固定绑定 127.0.0.1，严禁暴露 0.0.0.0）
    pub fn hostfwd_add(
        &mut self,
        protocol: &str,
        host_port: u16,
        guest_port: u16,
    ) -> Result<(), QemuBridgeError> {
        let proto = normalize_proto(protocol)?;
        let hmp = format!("hostfwd_add net0 {proto}:127.0.0.1:{host_port}-:{guest_port}");
        let cmd = serde_json::json!({
            "execute": "human-monitor-command",
            "arguments": { "command-line": hmp }
        });
        self.execute(&cmd.to_string()).map(|_| ())
    }

    pub fn hostfwd_remove(
        &mut self,
        protocol: &str,
        host_port: u16,
    ) -> Result<(), QemuBridgeError> {
        let proto = normalize_proto(protocol)?;
        let hmp = format!("hostfwd_remove net0 {proto}:127.0.0.1:{host_port}");
        let cmd = serde_json::json!({
            "execute": "human-monitor-command",
            "arguments": { "command-line": hmp }
        });
        self.execute(&cmd.to_string()).map(|_| ())
    }
}

fn normalize_proto(p: &str) -> Result<&'static str, QemuBridgeError> {
    match p.trim().to_ascii_lowercase().as_str() {
        "tcp" | "" => Ok("tcp"),
        "udp" => Ok("udp"),
        other => Err(QemuBridgeError::Io(format!("不支持的转发协议: {other}"))),
    }
}
