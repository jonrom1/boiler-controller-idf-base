#include "network.h"
#include "app_config.h"
#include "app_state.h"
#include "ota.h"
#include "stepper.h"
#include "cJSON.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "esp_sntp.h"
#include "mqtt_client.h"
#include "lwip/sockets.h"
#include "lwip/inet.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "sdkconfig.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

static const char *TAG="network";
static esp_mqtt_client_handle_t mqtt;
static bool mqtt_started;
static char availability_topic[128];
static char mqtt_client_id[40];
static TaskHandle_t publisher_handle;
static void topic(char *out,size_t size,const char *suffix);

static void identity_beacon_task(void *arg) {
    (void)arg;
    /* IOTN v1, name length 18, "Boiler Heatcontrol". */
    static const char payload[] = "IOTN" "\1" "\22" "Boiler Heatcontrol";
    while (true) {
        boiler_state_t s; app_state_get(&s);
        if (s.wifi_connected) {
            int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
            if (sock >= 0) {
                int yes = 1;
                setsockopt(sock, SOL_SOCKET, SO_BROADCAST, &yes, sizeof(yes));
                struct sockaddr_in dst = {0};
                dst.sin_family = AF_INET;
                dst.sin_port = htons(45678);
                dst.sin_addr.s_addr = htonl(INADDR_BROADCAST);
                sendto(sock, payload, sizeof(payload) - 1, 0,
                       (const struct sockaddr *)&dst, sizeof(dst));
                close(sock);
            }
        }
        vTaskDelay(pdMS_TO_TICKS(30000));
    }
}

#if CONFIG_BOILER_STATIC_IP
static void configure_static_ip(esp_netif_t *netif) {
    esp_netif_ip_info_t ip={0};
    esp_netif_dns_info_t dns={0};
    ESP_ERROR_CHECK(esp_netif_str_to_ip4(CONFIG_BOILER_STATIC_IP_ADDRESS,&ip.ip));
    ESP_ERROR_CHECK(esp_netif_str_to_ip4(CONFIG_BOILER_STATIC_IP_NETMASK,&ip.netmask));
    ESP_ERROR_CHECK(esp_netif_str_to_ip4(CONFIG_BOILER_STATIC_IP_GATEWAY,&ip.gw));
    ESP_ERROR_CHECK(esp_netif_str_to_ip4(CONFIG_BOILER_STATIC_IP_DNS,&dns.ip.u_addr.ip4));
    dns.ip.type=ESP_IPADDR_TYPE_V4;
    ESP_ERROR_CHECK(esp_netif_dhcpc_stop(netif));
    ESP_ERROR_CHECK(esp_netif_set_ip_info(netif,&ip));
    ESP_ERROR_CHECK(esp_netif_set_dns_info(netif,ESP_NETIF_DNS_MAIN,&dns));
    ESP_LOGI(TAG,"Static IPv4 configured: %s",CONFIG_BOILER_STATIC_IP_ADDRESS);
}
#endif

static void publish_result(cJSON *request,bool ok,const char *message){
    cJSON *j=cJSON_CreateObject(),*id=cJSON_GetObjectItem(request,"request_id");
    cJSON_AddNumberToObject(j,"schema_version",2);
    if(cJSON_IsNumber(id))cJSON_AddNumberToObject(j,"request_id",id->valuedouble);
    cJSON_AddBoolToObject(j,"ok",ok);
    cJSON_AddStringToObject(j,"status",ok?"accepted":"rejected");
    cJSON_AddStringToObject(j,"message",message);
    char *body=cJSON_PrintUnformatted(j),t[128];topic(t,sizeof(t),"command_result");
    esp_mqtt_client_publish(mqtt,t,body,0,1,0);cJSON_free(body);cJSON_Delete(j);
}

static void topic(char *out,size_t size,const char *suffix) { snprintf(out,size,"%s/%s",CONFIG_BOILER_MQTT_BASE_TOPIC,suffix); }

static cJSON *number_or_null(float value) { return isfinite(value) ? cJSON_CreateNumber(value) : cJSON_CreateNull(); }
static const char *control_mode_name(control_mode_t mode) {
    return mode==CONTROL_FALLBACK?"fallback":mode==CONTROL_CALIBRATION?"calibration":"normal";
}
static const char *override_name(heat_override_t mode) {
    return mode==HEAT_OVERRIDE_ON?"on":mode==HEAT_OVERRIDE_OFF?"off":"auto";
}
static void publish_state(void) {
    boiler_state_t s; app_state_get(&s);
    cJSON *j=cJSON_CreateObject();
    cJSON_AddNumberToObject(j,"schema_version",2);
    cJSON_AddStringToObject(j,"fw_version",BOILER_FW_VERSION);
    cJSON_AddItemToObject(j,"boiler",number_or_null(s.boiler));
    cJSON_AddItemToObject(j,"outgoing",number_or_null(s.outgoing));
    cJSON_AddItemToObject(j,"returning",number_or_null(s.returning));
    cJSON_AddItemToObject(j,"delta",number_or_null(s.outgoing-s.returning));
    cJSON_AddNumberToObject(j,"setpoint",s.setpoint);
    cJSON_AddNumberToObject(j,"setpoint_target",s.setpoint_target);
    cJSON_AddItemToObject(j,"outdoor",number_or_null(s.outdoor));
    cJSON_AddItemToObject(j,"forecast",number_or_null(s.forecast));
    cJSON_AddBoolToObject(j,"forecast_valid",s.forecast_valid && isfinite(s.forecast));
    cJSON_AddNumberToObject(j,"manual_offset",s.manual_offset);
    cJSON_AddNumberToObject(j,"auto_offset",s.auto_offset);
    cJSON_AddNumberToObject(j,"offset",s.offset);
    cJSON_AddNumberToObject(j,"base_curve_factor",s.base_curve_factor);
    cJSON_AddNumberToObject(j,"steps",s.stepper_position);
    cJSON_AddNumberToObject(j,"max_steps",STEPPER_OPEN_POSITION);
    cJSON_AddNumberToObject(j,"stepper_speed",s.stepper_speed);
    cJSON_AddNumberToObject(j,"stepper_speed_limit",s.stepper_speed_limit);
    cJSON_AddNumberToObject(j,"outgoing_slope",s.outgoing_slope);
    cJSON_AddNumberToObject(j,"valve_percent",(s.stepper_position*100)/STEPPER_OPEN_POSITION);
    cJSON_AddBoolToObject(j,"stepper_moving",s.stepper_moving);
    cJSON_AddBoolToObject(j,"stepper_calibrated",s.stepper_calibrated);
    cJSON_AddBoolToObject(j,"stepper_enabled",s.stepper_control_enabled);
    cJSON_AddBoolToObject(j,"stepper_fault",s.stepper_fault);
    cJSON_AddStringToObject(j,"mode",control_mode_name(s.control_mode));
    cJSON_AddStringToObject(j,"source",s.control_mode==CONTROL_FALLBACK?"fallback":s.forecast_valid?"forecast":"outdoor");
    cJSON_AddBoolToObject(j,"limit",s.limit_active);
    cJSON_AddBoolToObject(j,"oil_boiler_enable",s.oil_enable);
    cJSON_AddBoolToObject(j,"electric_enable",s.electric_enable);
    cJSON_AddStringToObject(j,"oil_override",override_name(s.oil_override));
    cJSON_AddStringToObject(j,"electric_override",override_name(s.electric_override));
    cJSON_AddBoolToObject(j,"automation_override",s.automation_override);
    cJSON_AddNumberToObject(j,"oil_start_c",s.oil_start_c);
    cJSON_AddNumberToObject(j,"oil_stop_c",s.oil_stop_c);
    cJSON_AddNumberToObject(j,"electric_start_margin_c",s.electric_start_margin_c);
    cJSON_AddNumberToObject(j,"electric_stop_margin_c",s.electric_stop_margin_c);
    cJSON_AddNumberToObject(j,"last_calibration_epoch",(double)s.last_calibration_epoch);
    cJSON_AddBoolToObject(j,"last_calibration_automatic",s.last_calibration_automatic);
    cJSON_AddBoolToObject(j,"boost_active",s.boost_active);
    cJSON_AddNumberToObject(j,"boost_remaining_sec",s.boost_active&&s.boost_until_us>esp_timer_get_time()?(s.boost_until_us-esp_timer_get_time()+999999)/1000000:0);
    cJSON_AddStringToObject(j,"heating_mode",s.heating_mode==HEATING_OIL?"oil":s.heating_mode==HEATING_ELECTRIC?"electric":"unknown");
    cJSON_AddItemToObject(j,"spot_price",number_or_null(s.spot_price));
    cJSON_AddItemToObject(j,"transfer_price",number_or_null(s.transfer_price));
    cJSON_AddItemToObject(j,"oil_price",number_or_null(s.oil_price));
    cJSON_AddItemToObject(j,"electricity_price",number_or_null(s.spot_price+s.transfer_price));
    cJSON_AddNumberToObject(j,"control_input_valid",s.control_valid_mask);
    cJSON_AddNumberToObject(j,"transfer_period",s.transfer_period);
    cJSON_AddBoolToObject(j,"temperatures_valid",s.temperatures_valid);
    cJSON_AddNumberToObject(j,"sensor_age_ms",s.temperatures_at_us ? (esp_timer_get_time()-s.temperatures_at_us)/1000 : -1);
    cJSON_AddNumberToObject(j,"sensor_errors",s.sensor_errors);
    cJSON_AddBoolToObject(j,"wifi",s.wifi_connected);
    cJSON_AddBoolToObject(j,"mqtt",s.mqtt_connected);
    char *payload=cJSON_PrintUnformatted(j), t[128]; topic(t,sizeof(t),"state");
    esp_mqtt_client_publish(mqtt,t,payload,0,1,1);
    cJSON_free(payload); cJSON_Delete(j);
}

static void handle_command(const char *data,int len) {
    cJSON *j=cJSON_ParseWithLength(data,len); if (!j) return;
    cJSON *offset=cJSON_GetObjectItem(j,"offset");
    cJSON *boost=cJSON_GetObjectItem(j,"boost");
    cJSON *outdoor=cJSON_GetObjectItem(j,"outdoor");
    cJSON *forecast=cJSON_GetObjectItem(j,"forecast");
    cJSON *forecast_valid=cJSON_GetObjectItem(j,"forecast_valid");
    cJSON *spot=cJSON_GetObjectItem(j,"spot_price");
    cJSON *transfer=cJSON_GetObjectItem(j,"transfer_price");
    cJSON *oil=cJSON_GetObjectItem(j,"oil_price");
    cJSON *period=cJSON_GetObjectItem(j,"transfer_period");
    cJSON *valid_mask=cJSON_GetObjectItem(j,"control_valid_mask");
    cJSON *oil_override=cJSON_GetObjectItem(j,"oil");
    cJSON *electric_override=cJSON_GetObjectItem(j,"electric");
    cJSON *automation=cJSON_GetObjectItem(j,"automation_override");
    cJSON *oil_start=cJSON_GetObjectItem(j,"oil_start_c"),*oil_stop=cJSON_GetObjectItem(j,"oil_stop_c");
    cJSON *electric_start=cJSON_GetObjectItem(j,"electric_start_margin_c"),*electric_stop=cJSON_GetObjectItem(j,"electric_stop_margin_c");
    cJSON *command=cJSON_GetObjectItem(j,"command");
    cJSON *value=cJSON_GetObjectItem(j,"value");
    cJSON *text_arg=cJSON_GetObjectItem(j,"text");
    cJSON *curve=cJSON_GetObjectItem(j,"base_curve_factor");
    bool save_offset=false,save_curve=false; float offset_value=0,curve_value=0;
    bool curve_valid=true;
    boiler_heat_limits_t heat_limits;
    app_state_get_heat_limits(&heat_limits);
    bool heat_limits_requested = oil_start || oil_stop || electric_start || electric_stop;
    bool heat_limits_valid = true;
    if (oil_start) { if (cJSON_IsNumber(oil_start) && isfinite(oil_start->valuedouble)) heat_limits.oil_start_c=(float)oil_start->valuedouble; else heat_limits_valid=false; }
    if (oil_stop) { if (cJSON_IsNumber(oil_stop) && isfinite(oil_stop->valuedouble)) heat_limits.oil_stop_c=(float)oil_stop->valuedouble; else heat_limits_valid=false; }
    if (electric_start) { if (cJSON_IsNumber(electric_start) && isfinite(electric_start->valuedouble)) heat_limits.electric_start_margin_c=(float)electric_start->valuedouble; else heat_limits_valid=false; }
    if (electric_stop) { if (cJSON_IsNumber(electric_stop) && isfinite(electric_stop->valuedouble)) heat_limits.electric_stop_margin_c=(float)electric_stop->valuedouble; else heat_limits_valid=false; }
    esp_err_t heat_limits_err = heat_limits_requested && heat_limits_valid ? app_state_commit_heat_limits(&heat_limits) : (heat_limits_requested ? ESP_ERR_INVALID_ARG : ESP_OK);
    xSemaphoreTake(app_state_mutex(),portMAX_DELAY); boiler_state_t *s=app_state_unsafe();
    if (cJSON_IsNumber(offset) && offset->valuedouble>=-10 && offset->valuedouble<=10) { s->manual_offset=offset->valuedouble; save_offset=true; offset_value=s->manual_offset; }
    if (curve) {
        if (cJSON_IsNumber(curve) && isfinite(curve->valuedouble) && curve->valuedouble>=0.4 && curve->valuedouble<=1.0) {
            s->base_curve_factor=(float)curve->valuedouble;
            save_curve=true;
            curve_value=s->base_curve_factor;
        } else {
            curve_valid=false;
        }
    }
    if (cJSON_IsBool(boost)) { s->boost_active=cJSON_IsTrue(boost); s->boost_until_us=s->boost_active?esp_timer_get_time()+2LL*60*60*1000000:0; }
    if (cJSON_IsNumber(outdoor)) { s->outdoor=outdoor->valuedouble; s->outdoor_valid=true; s->outdoor_at_us=esp_timer_get_time(); }
    if (cJSON_IsNumber(forecast)) s->forecast=forecast->valuedouble;
    if (cJSON_IsBool(forecast_valid)) s->forecast_valid=cJSON_IsTrue(forecast_valid);
    if (cJSON_IsNumber(spot)) { s->spot_price=spot->valuedouble; s->control_valid_mask|=1; }
    if (cJSON_IsNumber(transfer)) { s->transfer_price=transfer->valuedouble; s->control_valid_mask|=2; }
    if (cJSON_IsNumber(oil)) { s->oil_price=oil->valuedouble; s->control_valid_mask|=4; }
    if (cJSON_IsNumber(period) && period->valueint>=0 && period->valueint<=3) { s->transfer_period=period->valueint; s->control_valid_mask|=CONTROL_VALID_PERIOD; }
    if (cJSON_IsNumber(valid_mask)) s->control_valid_mask=valid_mask->valueint&0x0f;
    if (cJSON_IsString(oil_override)) {
        if (!strcmp(oil_override->valuestring,"auto")) s->oil_override=HEAT_OVERRIDE_AUTO;
        else if (!strcmp(oil_override->valuestring,"off")) s->oil_override=HEAT_OVERRIDE_OFF;
        else if (!strcmp(oil_override->valuestring,"on")) s->oil_override=HEAT_OVERRIDE_ON;
    }
    if (cJSON_IsString(electric_override)) {
        if (!strcmp(electric_override->valuestring,"auto")) s->electric_override=HEAT_OVERRIDE_AUTO;
        else if (!strcmp(electric_override->valuestring,"off")) s->electric_override=HEAT_OVERRIDE_OFF;
        else if (!strcmp(electric_override->valuestring,"on")) s->electric_override=HEAT_OVERRIDE_ON;
    }
    if(cJSON_IsBool(automation)) s->automation_override=cJSON_IsTrue(automation);
    if (cJSON_IsNumber(spot)&&cJSON_IsNumber(transfer)&&cJSON_IsNumber(oil)) s->control_inputs_at_us=esp_timer_get_time();
    xSemaphoreGive(app_state_mutex());
    /* Publish command-induced state immediately instead of waiting for the heartbeat. */
    if (publisher_handle) xTaskNotifyGive(publisher_handle);
    if(save_offset){nvs_handle_t nvs;if(nvs_open("boiler",NVS_READWRITE,&nvs)==ESP_OK){nvs_set_blob(nvs,"offset",&offset_value,sizeof(offset_value));nvs_commit(nvs);nvs_close(nvs);}}
    if(save_curve){nvs_handle_t nvs;if(nvs_open("boiler",NVS_READWRITE,&nvs)==ESP_OK){nvs_set_blob(nvs,"curve_factor",&curve_value,sizeof(curve_value));nvs_commit(nvs);nvs_close(nvs);}}
    cJSON *ota=cJSON_GetObjectItem(j,"ota_url"); cJSON *sha=cJSON_GetObjectItem(j,"ota_sha256"); cJSON *ota_size=cJSON_GetObjectItem(j,"ota_size");
    bool accepted=heat_limits_err==ESP_OK && curve_valid;const char *result=!curve_valid?"invalid curve factor":(accepted?"updated":"invalid or unsaved heating limits");
    if(cJSON_IsString(ota)){accepted=cJSON_IsString(sha)&&cJSON_IsNumber(ota_size)&&ota_request(ota->valuestring,sha->valuestring,(size_t)ota_size->valuedouble);result=accepted?"OTA queued":"invalid OTA request";}
    if(cJSON_IsString(command)){
        const char *cmd=command->valuestring;
        if(strcmp(cmd,"force_state")==0){
            if(cJSON_IsString(text_arg)&&(strcmp(text_arg->valuestring,"shelly_on")==0||strcmp(text_arg->valuestring,"shelly_off")==0)){
                bool on=strcmp(text_arg->valuestring,"shelly_on")==0;
                accepted=esp_mqtt_client_publish(mqtt,CONFIG_BOILER_ELECTRIC_COMMAND_TOPIC,on?"on":"off",0,1,0)>=0;
                result=accepted?(on?"electric on sent":"electric off sent"):"electric command failed";
            }else{if(publisher_handle)xTaskNotifyGive(publisher_handle);result="state requested";}
        }
        else if(strcmp(cmd,"calibrate")==0){accepted=stepper_request_calibration();result=accepted?"calibration requested":"stepper queue full";}
        else if(strcmp(cmd,"stepper_enable")==0){accepted=stepper_set_control_enabled(true);result=accepted?"stepper enabled":"stepper queue full";}
        else if(strcmp(cmd,"stepper_disable")==0){accepted=stepper_set_control_enabled(false);result=accepted?"stepper disabled":"stepper queue full";}
        else if(strcmp(cmd,"stepper_reset")==0){accepted=stepper_request_position_reset();result=accepted?"position reset requested":"stepper queue full";}
        else if(strcmp(cmd,"stepper_set_speed")==0){
            accepted=cJSON_IsNumber(value)&&isfinite(value->valuedouble)&&value->valuedouble>=0.1&&value->valuedouble<=20.0;
            if(accepted){xSemaphoreTake(app_state_mutex(),portMAX_DELAY);app_state_unsafe()->stepper_speed_limit=value->valuedouble;xSemaphoreGive(app_state_mutex());}
            result=accepted?"speed limit updated":"invalid speed";
        }
        else if(strcmp(cmd,"relay_on")==0||strcmp(cmd,"relay_off")==0){
            xSemaphoreTake(app_state_mutex(),portMAX_DELAY);
            app_state_unsafe()->oil_enable=strcmp(cmd,"relay_on")==0;
            app_state_unsafe()->relay_manual_command=true;
            xSemaphoreGive(app_state_mutex());
            result=strcmp(cmd,"relay_on")==0?"relay on requested":"relay off requested";
        }else if(!cJSON_IsString(ota)){accepted=false;result="unsupported command";}
    }
    if (heat_limits_err != ESP_OK) {
        accepted = false;
        result = heat_limits_err == ESP_ERR_INVALID_ARG ? "invalid heating limits" : "heating limits could not be saved";
    }
    publish_result(j,accepted,result);
    cJSON_Delete(j);
}

static void mqtt_event(void *arg,esp_event_base_t base,int32_t id,void *event_data) {
    esp_mqtt_event_handle_t e=event_data;
    if (id==MQTT_EVENT_CONNECTED) {
        char t[128]; topic(t,sizeof(t),"command"); esp_mqtt_client_subscribe(mqtt,t,1);
        esp_mqtt_client_publish(mqtt,availability_topic,"online",0,1,1);
        xSemaphoreTake(app_state_mutex(),portMAX_DELAY); app_state_unsafe()->mqtt_connected=true; xSemaphoreGive(app_state_mutex());
        publish_state(); ESP_LOGI(TAG,"MQTT connected");
    } else if (id==MQTT_EVENT_DISCONNECTED) {
        xSemaphoreTake(app_state_mutex(),portMAX_DELAY); app_state_unsafe()->mqtt_connected=false; app_state_unsafe()->mqtt_reconnects++; xSemaphoreGive(app_state_mutex());
    } else if (id==MQTT_EVENT_DATA) handle_command(e->data,e->data_len);
}

static void start_mqtt(void) {
    if (mqtt_started) return;
    uint8_t mac[6]; esp_read_mac(mac,ESP_MAC_WIFI_STA);
    snprintf(mqtt_client_id,sizeof(mqtt_client_id),"boiler-%02x%02x%02x%02x%02x%02x",mac[0],mac[1],mac[2],mac[3],mac[4],mac[5]);
    topic(availability_topic,sizeof(availability_topic),"availability");
    esp_mqtt_client_config_t cfg={
        .broker.address.uri=CONFIG_BOILER_MQTT_URI,
        .credentials.username=CONFIG_BOILER_MQTT_USERNAME,
        .credentials.client_id=mqtt_client_id,
        .credentials.authentication.password=CONFIG_BOILER_MQTT_PASSWORD,
        .session.last_will.topic=availability_topic,
        .session.last_will.msg="offline",
        .session.last_will.qos=1,
        .session.last_will.retain=1
    };
    mqtt=esp_mqtt_client_init(&cfg); esp_mqtt_client_register_event(mqtt,ESP_EVENT_ANY_ID,mqtt_event,NULL); esp_mqtt_client_start(mqtt); mqtt_started=true;
}

static void wifi_event(void *arg,esp_event_base_t base,int32_t id,void *data) {
    if (base==WIFI_EVENT && id==WIFI_EVENT_STA_START) esp_wifi_connect();
    else if (base==WIFI_EVENT && id==WIFI_EVENT_STA_DISCONNECTED) {
        xSemaphoreTake(app_state_mutex(),portMAX_DELAY); app_state_unsafe()->wifi_connected=false; xSemaphoreGive(app_state_mutex()); esp_wifi_connect();
    } else if (base==IP_EVENT && id==IP_EVENT_STA_GOT_IP) {
        xSemaphoreTake(app_state_mutex(),portMAX_DELAY); app_state_unsafe()->wifi_connected=true; xSemaphoreGive(app_state_mutex()); start_mqtt();
    }
}

static void publisher_task(void *arg) {
    publisher_handle=xTaskGetCurrentTaskHandle();
    bool electric_known=false,last_electric=false;int64_t last_electric_at=0;
    while (true) {
        ulTaskNotifyTake(pdTRUE,pdMS_TO_TICKS(MQTT_STATE_PERIOD_MS));
        boiler_state_t s;app_state_get(&s);
        if(s.mqtt_connected){
            publish_state();int64_t now=esp_timer_get_time();
            if(!electric_known||last_electric!=s.electric_enable||now-last_electric_at>=30LL*1000000){
                esp_mqtt_client_publish(mqtt,CONFIG_BOILER_ELECTRIC_COMMAND_TOPIC,s.electric_enable?"on":"off",0,1,0);
                electric_known=true;last_electric=s.electric_enable;last_electric_at=now;
            }
        }
    }
}

void network_start(void) {
    esp_netif_init(); esp_event_loop_create_default(); esp_netif_t *netif=esp_netif_create_default_wifi_sta();
#if CONFIG_BOILER_STATIC_IP
    configure_static_ip(netif);
#endif
    wifi_init_config_t init=WIFI_INIT_CONFIG_DEFAULT(); esp_wifi_init(&init);
    esp_event_handler_register(WIFI_EVENT,ESP_EVENT_ANY_ID,wifi_event,NULL); esp_event_handler_register(IP_EVENT,IP_EVENT_STA_GOT_IP,wifi_event,NULL);
    wifi_config_t cfg={0}; strlcpy((char*)cfg.sta.ssid,CONFIG_BOILER_WIFI_SSID,sizeof(cfg.sta.ssid)); strlcpy((char*)cfg.sta.password,CONFIG_BOILER_WIFI_PASSWORD,sizeof(cfg.sta.password));
    cfg.sta.threshold.authmode=strlen(CONFIG_BOILER_WIFI_PASSWORD)?WIFI_AUTH_WPA2_PSK:WIFI_AUTH_OPEN;
    esp_wifi_set_mode(WIFI_MODE_STA); esp_wifi_set_config(WIFI_IF_STA,&cfg); esp_wifi_start();
    setenv("TZ", "EET-2EEST,M3.5.0/3,M10.5.0/4", 1); tzset();
    esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, "pool.ntp.org");
    esp_sntp_init();
    xTaskCreate(publisher_task,"mqtt_publish",4096,NULL,4,NULL);
    xTaskCreate(identity_beacon_task,"identity_beacon",3072,NULL,2,NULL);
}
