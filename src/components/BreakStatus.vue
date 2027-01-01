<script setup>
defineProps({ countdown: { type: String, default: '' } })
</script>

<template>
  <span class="status-break">
    <template v-if="countdown">
      <FluentIcon icon="drink-coffee-20-regular" width="1.25em" aria-hidden="true" />
      <span>课间</span>
      <strong role="timer" aria-label="课间剩余时间">{{ countdown }}</strong>
    </template>
    <template v-else>上课中</template>
  </span>
</template>

<style scoped>
.status-break {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: .4em;
  white-space: nowrap;
  color: var(--status-break-color, var(--status-text-color, var(--text-primary)));
  font-size: calc(var(--status-break-font-size, 14px) * var(--stage-read-scale, 1));
  font-weight: 550;
}
.status-break svg { color: var(--status-break-color, var(--accent)); }
.status-break strong { font-variant-numeric: tabular-nums; }
.status-dock .status-break { padding-inline: .9em; }
.compact-footer .status-break { padding-inline: .5em; }
.compact-footer .status-break svg { display: none; }
</style>
