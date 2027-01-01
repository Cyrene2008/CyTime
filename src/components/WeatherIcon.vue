<script setup>
import { computed } from 'vue'
import { weatherNumber } from '../services/weather'

const props = defineProps({ code: [Number, String] })
const icon = computed(() => {
  const code = weatherNumber(props.code)
  if (!Number.isInteger(code) || code < 0 || code > 32) return 'question-circle-20-regular'
  if (code === 0) return 'weather-sunny-20-regular'
  if (code === 1) return 'weather-partly-cloudy-day-20-regular'
  if (code === 2) return 'weather-cloudy-20-regular'
  if ([4, 5].includes(code)) return 'weather-thunderstorm-20-regular'
  if (code === 6) return 'weather-rain-snow-20-regular'
  if (code === 3 || code === 19 || (code >= 7 && code <= 12) || (code >= 21 && code <= 25)) return 'weather-rain-20-regular'
  if ((code >= 13 && code <= 17) || (code >= 26 && code <= 28)) return 'weather-snow-20-regular'
  if ([18, 32].includes(code)) return 'weather-fog-20-regular'
  if ([20, 29, 30, 31].includes(code)) return 'weather-duststorm-20-regular'
  return 'question-circle-20-regular'
})
</script>

<template>
  <FluentIcon :icon="icon" aria-hidden="true" />
</template>
