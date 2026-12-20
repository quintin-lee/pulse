use super::PinRef;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum I2cState {
    Idle,
    RxAddr,
    RxWord,
    RxData,
    Tx,
}

pub struct At24c02 {
    pub scl: PinRef,
    pub sda: PinRef,
    pub addr: u8,
    pub core: crate::at24c02::At24c02Core,
    prev: u8,
    state: I2cState,
    bit: u8,
    shift: u8,
    tx_byte: u8,
    pub(super) sda_low: bool,
    ack_phase: bool,
    ack_then_tx: bool,
    master_ack: bool,
}

impl At24c02 {
    pub fn new(scl: PinRef, sda: PinRef, addr: u8) -> Self {
        Self {
            scl,
            sda,
            addr: addr & 0x07,
            core: crate::at24c02::At24c02Core::new(),
            prev: 0b11,
            state: I2cState::Idle,
            bit: 0,
            shift: 0,
            tx_byte: 0xFF,
            sda_low: false,
            ack_phase: false,
            ack_then_tx: false,
            master_ack: false,
        }
    }

    pub(super) fn reset_protocol(&mut self) {
        self.core.reset_protocol();
        self.prev = 0b11;
        self.state = I2cState::Idle;
        self.sda_low = false;
        self.ack_phase = false;
        self.ack_then_tx = false;
    }

    fn load_tx(&mut self) {
        self.tx_byte = self.core.read_byte();
        self.bit = 0;
        self.sda_low = self.tx_byte & 0x80 == 0;
    }

    fn on_sda_edge(&mut self, sda: bool) {
        if sda {
            // STOP
            self.state = I2cState::Idle;
            self.sda_low = false;
            self.ack_phase = false;
        } else {
            // START / 重复 START
            self.state = I2cState::RxAddr;
            self.bit = 0;
            self.shift = 0;
            self.sda_low = false;
            self.ack_phase = false;
            self.ack_then_tx = false;
        }
    }

    fn on_scl_rising(&mut self, sda: bool) {
        match self.state {
            I2cState::RxAddr | I2cState::RxWord | I2cState::RxData if !self.ack_phase => {
                self.shift = (self.shift << 1) | sda as u8;
                self.bit += 1;
            }
            I2cState::Tx if self.ack_phase => self.master_ack = !sda,
            _ => {}
        }
    }

    fn on_scl_falling(&mut self) {
        match self.state {
            I2cState::Idle => {}
            I2cState::Tx => {
                if self.ack_phase {
                    self.ack_phase = false;
                    if self.master_ack {
                        self.load_tx();
                    } else {
                        self.state = I2cState::Idle;
                        self.sda_low = false;
                    }
                } else {
                    self.bit += 1;
                    if self.bit < 8 {
                        self.sda_low = (self.tx_byte >> (7 - self.bit)) & 1 == 0;
                    } else {
                        self.sda_low = false;
                        self.ack_phase = true;
                    }
                }
            }
            _ => {
                if self.ack_phase {
                    // ACK 时钟结束：释放 SDA
                    self.ack_phase = false;
                    self.sda_low = false;
                    self.bit = 0;
                    self.shift = 0;
                    if self.ack_then_tx {
                        self.ack_then_tx = false;
                        self.state = I2cState::Tx;
                        self.load_tx();
                    }
                } else if self.bit >= 8 {
                    let byte = self.shift;
                    let ack = match self.state {
                        I2cState::RxAddr => {
                            if (byte >> 1) == (0x50 | self.addr) {
                                if byte & 1 != 0 {
                                    self.ack_then_tx = true;
                                } else {
                                    self.state = I2cState::RxWord;
                                }
                                true
                            } else {
                                false
                            }
                        }
                        I2cState::RxWord => {
                            self.core.set_cursor(byte);
                            self.state = I2cState::RxData;
                            true
                        }
                        _ => {
                            self.core.write_data_byte(byte);
                            true
                        }
                    };
                    if ack {
                        self.sda_low = true;
                        self.ack_phase = true;
                    } else {
                        self.state = I2cState::Idle;
                    }
                }
            }
        }
    }

    pub(super) fn step(&mut self, levels: u8) {
        let changed = levels ^ self.prev;
        if changed == 0 {
            return;
        }
        let scl = levels & 1 != 0;
        let sda = levels & 2 != 0;
        let prev_scl = self.prev & 1 != 0;
        self.prev = levels;
        let scl_changed = changed & 1 != 0;
        let sda_changed = changed & 2 != 0;
        if scl_changed && !scl {
            // SCL 下降：先处理时钟再处理数据变化（数据在低电平期间改变是合法的）
            self.on_scl_falling();
        } else if sda_changed && prev_scl && scl == prev_scl {
            self.on_sda_edge(sda);
        }
        if scl_changed && scl {
            self.on_scl_rising(sda);
        }
    }

    pub(super) fn set_param(&mut self, key: &str, _value: f64) {
        if key == "clear" {
            self.core.clear();
        }
    }

    pub(super) fn state_str(&self) -> String {
        let mut s = format!(
            "type=at24c02;addr={};ptr={};mem=",
            self.addr, self.core.cursor
        );
        self.core.push_mem_hex(&mut s);
        s
    }
}

// ───────────────────────── DS1302 ─────────────────────────
