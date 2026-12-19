idf_component_register(
    SRCS "pulse_wifi_shim.c"
    INCLUDE_DIRS "include"
    REQUIRES driver esp_eth esp_netif esp_event lwip
)
