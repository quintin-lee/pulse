cmake_minimum_required(VERSION 3.16)

# 引用上级目录的 Pulse Virtual Wi-Fi 垫片组件
set(EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_LIST_DIR}/../pulse_wifi_shim")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(pulse_wifi_http_demo)
