#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "esp_wifi_types.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize Pulse virtual Wi-Fi shim over OpenETH + UART control bridge.
 */
esp_err_t pulse_wifi_shim_init(const wifi_init_config_t *config);
esp_err_t pulse_wifi_shim_set_config(wifi_interface_t iface, wifi_config_t *conf);
esp_err_t pulse_wifi_shim_start(void);
esp_err_t pulse_wifi_shim_scan_start(const wifi_scan_config_t *config, bool block);
esp_err_t pulse_wifi_shim_connect(void);
esp_err_t pulse_wifi_shim_disconnect(void);

#ifdef __cplusplus
}
#endif
