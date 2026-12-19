#include <stdbool.h>
#include <stdio.h>
#include "driver/gpio.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#define BOARD_LED_GPIO GPIO_NUM_2

static const char *TAG = "wifi_http_demo";
static bool s_led_on = false;

static esp_err_t index_get_handler(httpd_req_t *req) {
    char html[256];
    snprintf(
        html,
        sizeof(html),
        "<html><body><h1>Pulse ESP32 Virtual Wi-Fi</h1>"
        "<p>GPIO2 LED: <b>%s</b></p>"
        "<p><a href=\"/api/led\">Toggle GPIO2 LED</a></p></body></html>",
        s_led_on ? "ON" : "OFF"
    );
    httpd_resp_set_type(req, "text/html");
    return httpd_resp_send(req, html, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t led_toggle_handler(httpd_req_t *req) {
    s_led_on = !s_led_on;
    gpio_set_level(BOARD_LED_GPIO, s_led_on ? 1 : 0);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, s_led_on ? "{\"led\":true}" : "{\"led\":false}");
}

static void start_http_server(void) {
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    httpd_handle_t server = NULL;
    if (httpd_start(&server, &config) == ESP_OK) {
        static const httpd_uri_t root = {
            .uri = "/",
            .method = HTTP_GET,
            .handler = index_get_handler,
        };
        static const httpd_uri_t toggle = {
            .uri = "/api/led",
            .method = HTTP_GET,
            .handler = led_toggle_handler,
        };
        httpd_register_uri_handler(server, &root);
        httpd_register_uri_handler(server, &toggle);
        ESP_LOGI(TAG, "HTTP Server listening on port %d", config.server_port);
    }
}

static void on_ip_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    (void)base;
    if (id == IP_EVENT_ETH_GOT_IP || id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *event = (ip_event_got_ip_t *)data;
        ESP_LOGI(TAG, "Virtual Wi-Fi GOT IP: " IPSTR, IP2STR(&event->ip_info.ip));
        start_http_server();
    }
}

void app_main(void) {
    nvs_flash_init();
    esp_netif_init();
    esp_event_loop_create_default();

    gpio_reset_pin(BOARD_LED_GPIO);
    gpio_set_direction(BOARD_LED_GPIO, GPIO_MODE_OUTPUT);
    gpio_set_level(BOARD_LED_GPIO, 0);

    esp_event_handler_register(IP_EVENT, ESP_EVENT_ANY_ID, &on_ip_event, NULL);

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_wifi_init(&cfg);
    wifi_config_t wifi_cfg = {
        .sta = {
            .ssid = "PulseLab-2.4G",
            .password = "",
        },
    };
    esp_wifi_set_config(WIFI_IF_STA, &wifi_cfg);
    esp_wifi_start();
    esp_wifi_scan_start(NULL, true);
    esp_wifi_connect();

    while (1) {
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}
