idf_component_register(
  SRCS "main.c" "app_state.c" "onewire.c" "sensors.c" "stepper.c" "control.c" "network.c" "ota.c" "web.c"
  INCLUDE_DIRS "."
  REQUIRES esp_driver_gpio esp_timer esp_wifi esp_event esp_netif nvs_flash mqtt json app_update esp_http_client esp_http_server mbedtls
)
