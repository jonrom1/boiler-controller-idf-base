#include "ota.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "mbedtls/sha256.h"
#include <ctype.h>
#include <string.h>

typedef struct { char url[192]; char sha256[65]; size_t content_length; } ota_request_t;
static QueueHandle_t queue;
static SemaphoreHandle_t update_lock;
static const char *TAG="ota";

static bool valid_sha(const char *sha){
    if(!sha||strlen(sha)!=64)return false;
    for(int i=0;i<64;i++)if(!isxdigit((unsigned char)sha[i]))return false;
    return true;
}

static void digest_hex(const uint8_t digest[32],char out[65]){
    static const char hex[]="0123456789abcdef";
    for(int i=0;i<32;i++){out[i*2]=hex[digest[i]>>4];out[i*2+1]=hex[digest[i]&15];}
    out[64]=0;
}

static esp_err_t perform_ota(const ota_request_t *req){
    esp_http_client_config_t cfg={.url=req->url,.timeout_ms=15000,.keep_alive_enable=true,.crt_bundle_attach=esp_crt_bundle_attach};
    esp_http_client_handle_t http=esp_http_client_init(&cfg);
    if(!http)return ESP_ERR_NO_MEM;
    esp_err_t err=esp_http_client_open(http,0);
    if(err!=ESP_OK){esp_http_client_cleanup(http);return err;}
    int64_t length=esp_http_client_fetch_headers(http);
    if(esp_http_client_get_status_code(http)!=200||length<=0||(size_t)length!=req->content_length){err=ESP_ERR_INVALID_SIZE;goto cleanup_http;}

    const esp_partition_t *partition=esp_ota_get_next_update_partition(NULL);
    esp_ota_handle_t update=0;
    err=esp_ota_begin(partition,req->content_length,&update);
    if(err!=ESP_OK)goto cleanup_http;
    mbedtls_sha256_context sha; mbedtls_sha256_init(&sha);
    if(mbedtls_sha256_starts(&sha,0)!=0){err=ESP_FAIL;goto abort_update;}
    uint8_t buffer[1024],digest[32]; size_t total=0;
    while(total<req->content_length){
        int wanted=(req->content_length-total)<sizeof(buffer)?(int)(req->content_length-total):(int)sizeof(buffer);
        int got=esp_http_client_read(http,(char*)buffer,wanted);
        if(got<=0){err=ESP_ERR_TIMEOUT;goto abort_hash;}
        if(mbedtls_sha256_update(&sha,buffer,got)!=0){err=ESP_FAIL;goto abort_hash;}
        err=esp_ota_write(update,buffer,got); if(err!=ESP_OK)goto abort_hash;
        total+=got;
    }
    if(mbedtls_sha256_finish(&sha,digest)!=0){err=ESP_FAIL;goto abort_hash;}
    mbedtls_sha256_free(&sha);
    char actual[65];digest_hex(digest,actual);
    if(strcasecmp(actual,req->sha256)!=0){ESP_LOGE(TAG,"SHA-256 mismatch");err=ESP_ERR_INVALID_CRC;goto abort_update;}
    err=esp_ota_end(update);update=0;
    if(err==ESP_OK)err=esp_ota_set_boot_partition(partition);
    goto cleanup_http;
abort_hash:
    mbedtls_sha256_free(&sha);
abort_update:
    if(update)esp_ota_abort(update);
cleanup_http:
    esp_http_client_close(http);esp_http_client_cleanup(http);return err;
}

static void ota_task(void *arg){
    ota_request_t req;
    while(xQueueReceive(queue,&req,portMAX_DELAY)){
        ESP_LOGW(TAG,"verified OTA requested: %s (%u bytes)",req.url,(unsigned)req.content_length);
        esp_err_t err=perform_ota(&req);
        if(err==ESP_OK){ESP_LOGW(TAG,"OTA verified; restarting");vTaskDelay(pdMS_TO_TICKS(500));esp_restart();}
        ESP_LOGE(TAG,"OTA failed safely: %s",esp_err_to_name(err));
        ota_update_end();
    }
}

void ota_start(void){update_lock=xSemaphoreCreateBinary();if(update_lock)xSemaphoreGive(update_lock);queue=xQueueCreate(1,sizeof(ota_request_t));xTaskCreate(ota_task,"ota",8192,NULL,4,NULL);}
bool ota_update_begin(void){return update_lock&&xSemaphoreTake(update_lock,0)==pdTRUE;}
void ota_update_end(void){if(update_lock)xSemaphoreGive(update_lock);}
bool ota_request(const char *url,const char *sha256,size_t content_length){
    if(!url||strncmp(url,"http",4)!=0||!valid_sha(sha256)||content_length==0)return false;
    if(!ota_update_begin())return false;
    ota_request_t req={.content_length=content_length};strlcpy(req.url,url,sizeof(req.url));strlcpy(req.sha256,sha256,sizeof(req.sha256));
    if(xQueueSend(queue,&req,0)==pdTRUE)return true;
    ota_update_end();return false;
}
