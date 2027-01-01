<script setup>
import { onMounted, ref } from 'vue'
import { useDialogActivity } from '../composables/useDialogActivity'
import { useWeatherStore } from '../stores/weather'
import { useSettingsStore } from '../stores/settings'
import WeatherIcon from './WeatherIcon.vue'
import OverlaySurface from './OverlaySurface.vue'

defineProps({ forecast: { type: Object, required: true } })
defineEmits(['close'])
const weather = useWeatherStore()
const { settings } = useSettingsStore()
const dialog = ref(null)
useDialogActivity([dialog])
onMounted(() => dialog.value.showModal())
const degrees = value => value == null || value === '' ? '—' : `${value}°`
</script>

<template>
  <dialog ref="dialog" class="weather-details" aria-labelledby="forecast-city" @close="$emit('close')" @click.self="dialog.close()">
    <OverlaySurface class="weather-content">
      <header>
        <h2 id="forecast-city">{{ settings.weatherCityName }} · 天气预报</h2>
        <button class="dialog-close" type="button" aria-label="关闭天气预报" autofocus @click="dialog.close()"><FluentIcon icon="dismiss-20-regular" :width="18" /></button>
      </header>
      <div v-if="weather.current" class="current">
        <WeatherIcon :code="weather.current.weather" :width="38" />
        <strong>{{ degrees(weather.current.temperature?.value) }}</strong>
        <span>{{ weather.currentLabel }}</span>
        <div class="metrics">
          <span v-if="weather.current.feelsLike?.value != null">体感 {{ degrees(weather.current.feelsLike.value) }}</span>
          <span v-if="weather.current.humidity?.value != null">湿度 {{ weather.current.humidity.value }}%</span>
          <span v-if="weather.current.wind?.speed?.value != null">风速 {{ weather.current.wind.speed.value }} {{ weather.current.wind.speed.unit }}</span>
        </div>
      </div>
      <section v-if="forecast.hourly.length">
        <h3>逐小时预报</h3>
        <div class="hourly" tabindex="0" role="group" aria-label="逐小时预报">
          <div v-for="hour in forecast.hourly" :key="hour.time" class="hour">
            <time>{{ hour.time }}</time>
            <WeatherIcon :code="hour.code" :width="22" />
            <strong>{{ degrees(hour.temperature) }}</strong>
            <span>{{ hour.condition }}</span>
          </div>
        </div>
      </section>
      <section v-if="forecast.daily.length">
        <h3>多日预报</h3>
        <div v-for="day in forecast.daily" :key="day.date" class="day">
          <time :datetime="day.date" :title="day.date">{{ day.label }}</time>
          <WeatherIcon :code="day.code" :width="20" />
          <span>{{ day.condition }}</span>
          <strong>{{ degrees(day.low) }} – {{ degrees(day.high) }}</strong>
        </div>
      </section>
      <p v-if="!forecast.daily.length && !forecast.hourly.length && !weather.loading && !weather.error">暂无预报数据</p>
      <footer>
        <span role="status">
          {{ weather.loading ? '正在更新…' : weather.error }}
          <template v-if="weather.updatedAt">更新于 {{ new Date(weather.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</template>
        </span>
        <button type="button" class="subtle-button" :disabled="weather.loading" @click="weather.refresh(settings.weatherCityNum, true)">
          <FluentIcon icon="arrow-sync-20-regular" :width="15" />刷新天气
        </button>
      </footer>
    </OverlaySurface>
  </dialog>
</template>

<style scoped>
.weather-details {
  width: min(580px, 94vw);
  max-height: 90vh;
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: 12px;
  background: transparent;
  box-shadow: var(--shadow-4);
  color: var(--text-primary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.weather-details::backdrop { background: rgb(0 0 0 / .48); }
.weather-content { padding: clamp(14px, 4vw, 24px); }
header, footer, .current, .metrics { display: flex; align-items: center; gap: 10px; }
header, footer { justify-content: space-between; }
h2 { margin: 0; font-size: 19px; }
h3 { margin: 18px 0 8px; font-size: 14px; }
.current { flex-wrap: wrap; margin-top: 12px; }
.current strong { font-size: 32px; }
.current svg, .hour svg, .day svg { color: var(--accent); }
.metrics { margin-left: auto; flex-wrap: wrap; }
.metrics, .hour time, .hour span, footer { color: var(--text-secondary); font-size: 12px; }
.hourly { display: flex; overflow-x: auto; gap: 6px; padding: 2px 0 8px; }
.hour { display: grid; justify-items: center; gap: 6px; min-width: 66px; padding: 10px 6px; border-radius: 7px; background: var(--bg-hover); }
.hour span { text-align: center; }
.day { display: grid; grid-template-columns: 3em 20px 1fr auto; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--border-subtle); }
footer { margin-top: 16px; }
footer button { flex: none; }
</style>
