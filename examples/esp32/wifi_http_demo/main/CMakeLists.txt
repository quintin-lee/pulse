idf_component_register(
    SRCS "main.c"
    INCLUDE_DIRS "."
    REQUIRES pulse_wifi_shim esp_http_server driver nvs_flash esp_wifi esp_netif esp_event
)
