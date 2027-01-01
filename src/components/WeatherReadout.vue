<script setup>
import WeatherIcon from './WeatherIcon.vue'

defineProps({
  period: String,
  temperature: String,
  code: [Number, String],
  condition: String,
  trend: String
})
</script>

<template>
  <span class="weather-readout">
    <span v-if="period" class="weather-period">{{ period }}</span>
    <span class="weather-value">
      <WeatherIcon :code="code" width="1.15em" />
      <strong v-if="temperature">{{ temperature }}</strong>
    </span>
    <span class="weather-condition">{{ condition }}</span>
    <span v-if="trend" class="weather-trend">{{ trend }}</span>
  </span>
</template>

<style scoped>
.weather-readout {
  display: inline-flex;
  align-items: center;
  gap: .4em;
  min-width: 0;
  color: var(--status-weather-color, var(--text-primary));
  font-size: calc(var(--status-weather-font-size, 18px) * var(--stage-read-scale, 1));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.weather-value { display: inline-flex; align-items: center; gap: .4em; }
.weather-value svg { flex: none; color: var(--status-weather-color, var(--accent)); }
.weather-period, .weather-condition, .weather-trend {
  color: var(--status-weather-text-color, var(--text-primary));
  font-size: calc(var(--status-weather-text-size, 14px) * var(--stage-read-scale, 1));
  font-weight: 550;
}
.weather-trend::before { content: '·'; margin-right: .45em; }
.status-dock .weather-readout { flex: none; }
.compact-footer .status-dock .weather-readout { display: grid; gap: 0 .3em; line-height: 1.2; }
.compact-footer .status-dock .weather-period { grid-row: 1; justify-self: end; }
.compact-footer .status-dock .weather-condition { grid-row: 1; justify-self: center; }
.compact-footer .status-dock .weather-value { grid-row: 2; justify-self: center; gap: .3em; }
.compact-footer .status-dock .weather-period + .weather-value { grid-column: span 2; }
.compact-footer .status-dock .weather-period ~ .weather-condition { justify-self: start; }
@media (prefers-reduced-motion: no-preference) {
  .status-dock .weather-readout { animation: weather-arrive .3s ease-out; }
  @keyframes weather-arrive { from { opacity: 0; transform: translateY(.2em); } }
}
</style>
