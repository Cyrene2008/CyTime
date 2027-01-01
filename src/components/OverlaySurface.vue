<script setup>
import { FluentMaterialBackdrop } from 'vue-fluent-widgets'
import { useSettingsStore } from '../stores/settings'

const { settings } = useSettingsStore()
const acrylic = {
  type: 'acrylic', blurAmount: 20, noiseOpacity: 0.04,
  tintColor: 'var(--bg-card-solid)', tintOpacity: 0.82,
  luminosityColor: 'var(--bg-base)', fallbackColor: 'var(--bg-card-solid)'
}
</script>

<template>
  <FluentMaterialBackdrop :material="settings.background === 'solid' ? 'solid' : acrylic">
    <slot />
  </FluentMaterialBackdrop>
</template>
