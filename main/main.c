#include "app_state.h"
#include "control.h"
#include "network.h"
#include "ota.h"
#include "sensors.h"
#include "stepper.h"
#include "web.h"
#include "esp_log.h"
#include "nvs_flash.h"
#include "esp_ota_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static void confirm_ota_task(void *arg) {
    /* A successful application start is enough to keep an OTA image.  Valve
       calibration can legitimately take longer and must not roll firmware
       back; operational faults are observed and corrected with a new OTA. */
    vTaskDelay(pdMS_TO_TICKS(15000));
    const esp_partition_t *running=esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    if(esp_ota_get_state_partition(running,&state)==ESP_OK&&state==ESP_OTA_IMG_PENDING_VERIFY){
        esp_err_t err=esp_ota_mark_app_valid_cancel_rollback();
        if(err==ESP_OK)ESP_LOGI("main","OTA image confirmed after successful startup");
        else ESP_LOGE("main","OTA image confirmation failed: %s",esp_err_to_name(err));
    }
    vTaskDelete(NULL);
}

void app_main(void) {
    esp_err_t err=nvs_flash_init();
    if (err==ESP_ERR_NVS_NO_FREE_PAGES || err==ESP_ERR_NVS_NEW_VERSION_FOUND) { nvs_flash_erase(); nvs_flash_init(); }
    ESP_LOGI("main","starting native boiler IoT controller");
    app_state_init();
    ota_start();
    sensors_start();
    stepper_start();
    control_start();
    network_start();
    web_start();
    xTaskCreate(confirm_ota_task,"ota_confirm",3072,NULL,3,NULL);
}
