<script setup>
defineProps({ progress: { type: Number, required: true } })
</script>

<template>
  <span class="status-progress" role="progressbar" aria-label="今日进度" :aria-valuenow="Math.round(progress)" title="今日进度">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
      <circle cx="12" cy="12" r="10" opacity=".18" />
      <circle v-if="progress > 0" cx="12" cy="12" r="10" pathLength="100" stroke-dasharray="100"
        :stroke-dashoffset="100 - progress" stroke-linecap="round" transform="rotate(-90 12 12)" />
    </svg>
    <span>今日进度</span>
    <strong>{{ progress.toFixed(0) }}%</strong>
  </span>
</template>

<style scoped>
.status-progress { display: inline-flex; align-items: center; gap: .5em; white-space: nowrap; }
.status-progress svg { width: 1.8em; height: 1.8em; color: var(--accent); }
.status-progress strong { font-variant-numeric: tabular-nums; }
.compact-footer .status-dock .status-progress > span { display: none; }
</style>
