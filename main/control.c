#include "control.h"
#include "app_config.h"
#include "app_state.h"
#include "stepper.h"
#include "driver/gpio.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <math.h>
#include <time.h>

static float clampf(float v,float lo,float hi){return v<lo?lo:v>hi?hi:v;}
static float heating_curve(float outdoor,float factor){return clampf(25.0f-factor*outdoor,25.0f,40.0f);}
static float automatic_offset(uint8_t p){return p==1?-2.0f:p==2?4.0f:p==3?2.0f:0.0f;}

static void control_task(void *arg){
    gpio_config_t relay={.pin_bit_mask=1ULL<<PIN_RELAY,.mode=GPIO_MODE_OUTPUT};
    gpio_config(&relay); gpio_set_level(PIN_RELAY,RELAY_OFF_LEVEL);
    int64_t last_ramp=esp_timer_get_time(),last_sample=0;
    float last_out=NAN;
    bool boost_was_active=false;
    int64_t last_fallback_request=0,last_drift_request=0;
    int64_t last_electric_on=0,last_electric_off=esp_timer_get_time();
    int auto_request_day=-1;
    while(true){
        int64_t now=esp_timer_get_time();
        xSemaphoreTake(app_state_mutex(),portMAX_DELAY);
        boiler_state_t *s=app_state_unsafe();
        bool temps=s->temperatures_valid&&s->temperatures_at_us>0&&now-s->temperatures_at_us<TEMPERATURE_TTL_US;
        bool weather=s->outdoor_valid&&s->outdoor_at_us>0&&now-s->outdoor_at_us<WEATHER_TTL_US;
        bool inputs=s->control_inputs_at_us>0&&now-s->control_inputs_at_us<CONTROL_INPUT_TTL_US;
        if(!temps)s->temperatures_valid=false;
        if(!weather){s->outdoor_valid=false;s->forecast_valid=false;}
        if(!inputs)s->control_valid_mask=0;
        if(s->boost_active&&now>=s->boost_until_us)s->boost_active=false;
        bool boost_ended=boost_was_active&&!s->boost_active; boost_was_active=s->boost_active;

        bool prices=inputs&&(s->control_valid_mask&0x07)==0x07&&isfinite(s->spot_price)&&isfinite(s->transfer_price)&&isfinite(s->oil_price);
        s->heating_mode=prices?((s->spot_price+s->transfer_price)<=s->oil_price?HEATING_ELECTRIC:HEATING_OIL):HEATING_UNKNOWN;
        bool period_ok=inputs&&(s->control_valid_mask&CONTROL_VALID_PERIOD)&&s->transfer_period>=1&&s->transfer_period<=3;
        time_t wall=time(NULL); struct tm local={0};
        bool time_valid=wall>1700000000 && localtime_r(&wall,&local)!=NULL;
        struct tm last_cal={0};
        int last_cal_day=-1;
        if(time_valid && s->last_calibration_epoch>0 &&
           localtime_r(&s->last_calibration_epoch,&last_cal)!=NULL &&
           last_cal.tm_year==local.tm_year) last_cal_day=last_cal.tm_yday;
        /* Normally this fires at 00:00. If boost or a reboot makes that
         * instant unsafe, it is deferred until the first safe control cycle
         * of the same local day, still at most once per day. */
        if(time_valid && last_cal_day!=local.tm_yday && auto_request_day!=local.tm_yday &&
           s->stepper_calibrated && s->control_mode==CONTROL_NORMAL && !s->boost_active) {
            if(stepper_request_automatic_calibration()) auto_request_day=local.tm_yday;
        }
        s->auto_offset=period_ok?automatic_offset(s->transfer_period):0.0f;
        s->offset=clampf(s->manual_offset+s->auto_offset,-10.0f,10.0f);
        float base=NAN;
        if(weather)base=(s->forecast_valid&&isfinite(s->forecast))?s->forecast:s->outdoor;
        s->setpoint_target=clampf(isfinite(base)?heating_curve(base,s->base_curve_factor)+s->offset:25.0f+s->offset,
                                  SETPOINT_MIN_C,SETPOINT_MAX_C);
        if(now-last_ramp>=60LL*1000000){
            if(s->setpoint<s->setpoint_target)s->setpoint=fminf(s->setpoint+1.0f,s->setpoint_target);
            else if(s->setpoint>s->setpoint_target)s->setpoint=fmaxf(s->setpoint-1.0f,s->setpoint_target);
            last_ramp=now;
        }

        bool manual_relay=s->relay_manual_command;
        s->relay_manual_command=false;
        if(!temps||!isfinite(s->boiler)){s->oil_enable=false;s->electric_enable=false;}
        else{
            if(manual_relay){ /* Preserve the legacy one-cycle diagnostic relay command. */ }
            else if(boost_ended)s->oil_enable=false;
            else if(s->boost_active){
                /* Hot-water production needs an actual heat source, not only
                 * a closed mixing valve. Use the cheaper source selected
                 * above and heat the boiler to the hot-water target. */
                if(s->heating_mode==HEATING_OIL)s->oil_enable=s->boiler<s->oil_stop_c;
                else s->oil_enable=false;
            } else if(s->heating_mode==HEATING_OIL){
                if(s->boiler<s->oil_start_c)s->oil_enable=true;
                else if(s->boiler>=s->oil_stop_c)s->oil_enable=false;
            } else s->oil_enable=false;
            if(s->boost_active && s->heating_mode==HEATING_ELECTRIC){
                if(s->electric_enable){
                    if(s->boiler>=s->oil_stop_c && now-last_electric_on>=ELECTRIC_MIN_ON_US){
                        s->electric_enable=false;
                        last_electric_off=now;
                    }
                }else if(s->boiler<s->oil_stop_c &&
                         (s->boost_active || now-last_electric_off>=ELECTRIC_MIN_OFF_US)){
                    s->electric_enable=true;
                    last_electric_on=now;
                }
            } else if(s->heating_mode==HEATING_ELECTRIC && !s->automation_override){
                /* Keep the boiler above the flow-temperature request so the
                 * mixing valve has thermal headroom instead of making the
                 * element chase the flow temperature directly. */
                float electric_low=s->setpoint+s->electric_start_margin_c;
                float electric_high=s->setpoint+s->electric_stop_margin_c;
                if(s->electric_enable){
                    if(s->boiler>=electric_high && now-last_electric_on>=ELECTRIC_MIN_ON_US){
                        s->electric_enable=false;
                        last_electric_off=now;
                    }
                }else if(s->boiler<=electric_low && now-last_electric_off>=ELECTRIC_MIN_OFF_US){
                    s->electric_enable=true;
                    last_electric_on=now;
                }
            }else if(s->electric_enable){
                s->electric_enable=false;
                last_electric_off=now;
            }
            if(s->automation_override) {
                s->oil_enable=s->oil_override==HEAT_OVERRIDE_ON && s->boiler<s->oil_stop_c;
                s->electric_enable=s->electric_override==HEAT_OVERRIDE_ON && s->boiler<s->oil_stop_c;
            } else if(s->oil_override==HEAT_OVERRIDE_OFF)s->oil_enable=false;
            else if(s->oil_override==HEAT_OVERRIDE_ON)s->oil_enable=s->boiler<s->oil_stop_c;
            if(s->electric_override==HEAT_OVERRIDE_OFF)s->electric_enable=false;
            else if(s->electric_override==HEAT_OVERRIDE_ON){
                bool was_enabled=s->electric_enable;
                s->electric_enable=s->boiler<75.0f;
                if(!was_enabled&&s->electric_enable)last_electric_on=now;
            }
        }

        if(temps&&s->temperatures_at_us!=last_sample&&isfinite(s->outgoing)){
            if(isfinite(last_out)&&last_sample>0)s->outgoing_slope=(s->outgoing-last_out)/((s->temperatures_at_us-last_sample)/1000000.0f);
            last_out=s->outgoing;last_sample=s->temperatures_at_us;
        }
        if(now>60LL*1000000&&!temps&&now-last_fallback_request>60LL*1000000&&s->control_mode==CONTROL_NORMAL){
            if(stepper_request_fallback())last_fallback_request=now;
        }else if(s->stepper_position>5&&now-last_drift_request>60LL*1000000&&s->control_mode==CONTROL_NORMAL){
            if(stepper_request_calibration())last_drift_request=now;
        }

        s->stepper_speed=0;
        if(temps&&s->stepper_calibrated&&s->stepper_control_enabled&&s->control_mode==CONTROL_NORMAL&&isfinite(s->outgoing)){
            if(s->boost_active) {
                /* Hot-water production takes priority: close the mixing valve
                 * so the boiler can heat without sending hot water to the floor. */
                s->stepper_speed=clampf(s->stepper_speed_limit,0.5f,5.0f);
            } else {
            float error=s->setpoint-s->outgoing,abs_error=fabsf(error);
            if(abs_error>0.125f){
                float speed=(abs_error-0.125f)*1.5f;
                if(error>0&&s->outgoing_slope>0.010f)speed/=1+20*(s->outgoing_slope-0.010f);
                if(error<0&&s->outgoing_slope<-0.010f)speed/=1+6*(fabsf(s->outgoing_slope)-0.010f);
                speed=clampf(speed,0.5f,clampf(s->stepper_speed_limit,0.5f,5.0f)); s->stepper_speed=error>0?-speed:speed;
            }
            }
        }
        bool oil=s->oil_enable;
        xSemaphoreGive(app_state_mutex());
        gpio_set_level(PIN_RELAY,oil?RELAY_ON_LEVEL:RELAY_OFF_LEVEL);
        vTaskDelay(pdMS_TO_TICKS(CONTROL_PERIOD_MS));
    }
}
void control_start(void){xTaskCreate(control_task,"control",4096,NULL,5,NULL);}
