#ifndef PULSE_FFI_H
#define PULSE_FFI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PulseSimHandle PulseSimHandle;

PulseSimHandle *pulse_sim_new(const char *mcu_ptr, size_t mcu_len);
void pulse_sim_free(PulseSimHandle *handle);
size_t pulse_sim_last_error(const PulseSimHandle *handle, uint8_t *out_buf, size_t cap);

int32_t pulse_sim_load_firmware(
    PulseSimHandle *handle,
    const char *fmt_ptr,
    size_t fmt_len,
    const uint8_t *data_ptr,
    size_t data_len,
    uint32_t base_addr);
void pulse_sim_reset(PulseSimHandle *handle);
void pulse_sim_set_semihosting(PulseSimHandle *handle, uint8_t enabled);
int32_t pulse_sim_run_cycles(PulseSimHandle *handle, uint64_t budget);

uint32_t pulse_sim_pc(const PulseSimHandle *handle);
uint64_t pulse_sim_total_cycles(const PulseSimHandle *handle);
uint8_t pulse_sim_semihost_exit_code(const PulseSimHandle *handle, int32_t *out_code);

size_t pulse_sim_take_uart_tx(PulseSimHandle *handle, uint8_t *out_buf, size_t cap);
size_t pulse_sim_take_semihost_out(PulseSimHandle *handle, uint8_t *out_buf, size_t cap);
size_t pulse_sim_send_uart_rx(PulseSimHandle *handle, const uint8_t *data_ptr, size_t data_len);

int32_t pulse_sim_set_pin(
    PulseSimHandle *handle,
    const char *name_ptr,
    size_t name_len,
    uint8_t level,
    uint16_t analog_mv);
size_t pulse_sim_read_mem(
    const PulseSimHandle *handle,
    uint8_t space,
    uint32_t addr,
    uint8_t *out_buf,
    size_t len);

int32_t pulse_sim_load_declarative_plugin(
    PulseSimHandle *handle,
    const char *json_ptr,
    size_t json_len);
int32_t pulse_sim_attach_tft(PulseSimHandle *handle, const char *ctrl_ptr, size_t ctrl_len);
int32_t pulse_sim_screenshot_ppm(PulseSimHandle *handle, const char *path_ptr, size_t path_len);

#ifdef __cplusplus
}
#endif

#endif /* PULSE_FFI_H */
