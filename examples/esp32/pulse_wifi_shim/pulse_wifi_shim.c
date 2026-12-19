#include "pulse_wifi_shim.h"

#include <stdio.h>
#include <string.h>
#include "driver/uart.h"
#include "esp_eth.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"

#ifndef CONFIG_PULSE_WIFI_UART_NUM
#define CONFIG_PULSE_WIFI_UART_NUM UART_NUM_1
#endif

static const char *TAG = "pulse_wifi_shim";
static char s_target_ssid[33] = "PulseLab-2.4G";
static char s_target_pass[65] = "";
static esp_netif_t *s_netif = NULL;
static bool s_started = false;

static void send_ctrl_cmd(const char *cmd, char *reply_buf, size_t reply_len) {
    uart_write_bytes(CONFIG_PULSE_WIFI_UART_NUM, cmd, strlen(cmd));
    uart_write_bytes(CONFIG_PULSE_WIFI_UART_NUM, "\n", 1);
    if (reply_buf && reply_len > 0) {
        int n = uart_read_bytes(
            CONFIG_PULSE_WIFI_UART_NUM,
            (uint8_t *)reply_buf,
            (uint32_t)(reply_len - 1),
            pdMS_TO_TICKS(200)
        );
        reply_buf[n > 0 ? n : 0] = '\0';
    }
}

esp_err_t pulse_wifi_shim_init(const wifi_init_config_t *config) {
    (void)config;
    uart_config_t uart_cfg = {
        .baud_rate = 115200,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
    };
    uart_driver_install(CONFIG_PULSE_WIFI_UART_NUM, 1024, 1024, 0, NULL, 0);
    uart_param_config(CONFIG_PULSE_WIFI_UART_NUM, &uart_cfg);

    if (!s_netif) {
        esp_netif_config_t netif_cfg = ESP_NETIF_DEFAULT_ETH();
        s_netif = esp_netif_new(&netif_cfg);
        eth_mac_config_t mac_cfg = ETH_MAC_DEFAULT_CONFIG();
        eth_phy_config_t phy_cfg = ETH_PHY_DEFAULT_CONFIG();
        esp_eth_mac_t *mac = esp_eth_mac_new_openeth(&mac_cfg);
        esp_eth_phy_t *phy = esp_eth_phy_new_dp83848(&phy_cfg);
        esp_eth_config_t eth_cfg = ETH_DEFAULT_CONFIG(mac, phy);
        esp_eth_handle_t eth_handle = NULL;
        if (esp_eth_driver_install(&eth_cfg, &eth_handle) == ESP_OK) {
            esp_netif_attach(s_netif, esp_eth_new_netif_glue(eth_handle));
            esp_eth_start(eth_handle);
        }
    }

    ESP_LOGI(TAG, "Pulse virtual Wi-Fi shim ready (UART%d + OpenETH)", CONFIG_PULSE_WIFI_UART_NUM);
    return ESP_OK;
}

esp_err_t pulse_wifi_shim_set_config(wifi_interface_t iface, wifi_config_t *conf) {
    (void)iface;
    if (!conf) return ESP_ERR_INVALID_ARG;
    strncpy(s_target_ssid, (const char *)conf->sta.ssid, sizeof(s_target_ssid) - 1);
    strncpy(s_target_pass, (const char *)conf->sta.password, sizeof(s_target_pass) - 1);
    return ESP_OK;
}

esp_err_t pulse_wifi_shim_start(void) {
    s_started = true;
    esp_event_post(WIFI_EVENT, WIFI_EVENT_STA_START, NULL, 0, portMAX_DELAY);
    return ESP_OK;
}

esp_err_t pulse_wifi_shim_scan_start(const wifi_scan_config_t *config, bool block) {
    (void)config;
    (void)block;
    char reply[256] = {0};
    send_ctrl_cmd("PULSE_WIFI SCAN", reply, sizeof(reply));
    esp_event_post(WIFI_EVENT, WIFI_EVENT_SCAN_DONE, NULL, 0, portMAX_DELAY);
    return ESP_OK;
}

esp_err_t pulse_wifi_shim_connect(void) {
    if (!s_started) return ESP_ERR_WIFI_NOT_STARTED;
    char cmd[128];
    char reply[128] = {0};
    if (s_target_pass[0] != '\0') {
        snprintf(cmd, sizeof(cmd), "PULSE_WIFI CONNECT %s %s", s_target_ssid, s_target_pass);
    } else {
        snprintf(cmd, sizeof(cmd), "PULSE_WIFI CONNECT %s", s_target_ssid);
    }
    send_ctrl_cmd(cmd, reply, sizeof(reply));

    if (strstr(reply, "+CONNECTED") != NULL) {
        esp_event_post(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED, NULL, 0, portMAX_DELAY);
        return ESP_OK;
    }
    esp_event_post(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, NULL, 0, portMAX_DELAY);
    return ESP_FAIL;
}

esp_err_t pulse_wifi_shim_disconnect(void) {
    char reply[64] = {0};
    send_ctrl_cmd("PULSE_WIFI DISCONNECT", reply, sizeof(reply));
    esp_event_post(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, NULL, 0, portMAX_DELAY);
    return ESP_OK;
}

#ifdef CONFIG_PULSE_VIRTUAL_WIFI
esp_err_t esp_wifi_init(const wifi_init_config_t *config) { return pulse_wifi_shim_init(config); }
esp_err_t esp_wifi_set_config(wifi_interface_t i, wifi_config_t *c) { return pulse_wifi_shim_set_config(i, c); }
esp_err_t esp_wifi_start(void) { return pulse_wifi_shim_start(); }
esp_err_t esp_wifi_scan_start(const wifi_scan_config_t *c, bool b) { return pulse_wifi_shim_scan_start(c, b); }
esp_err_t esp_wifi_connect(void) { return pulse_wifi_shim_connect(); }
esp_err_t esp_wifi_disconnect(void) { return pulse_wifi_shim_disconnect(); }
#endif
