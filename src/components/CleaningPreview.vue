<script setup>
import { computed, ref } from 'vue'
import { fileNamePart, serializeCsv } from '../utils/csv'
import { dateAdd, isDateString, weekdayIndex } from '../utils/dutyDate'
import { cleaningSections } from '../services/cleaning'
import { chooseAndSaveFile } from '../services/desktop'
import { serializeCleaningWeek } from '../services/dutyExport'

const props = defineProps({
  plans: { type: Array, required: true }, today: String, stats: Boolean, enabled: Boolean
})
const selected = defineModel({ type: String })
const session = ref('')
const message = ref('')
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const first = computed(() => props.plans[0].history?.[0]?.date || props.plans[0].start)
const monday = computed(() => isDateString(selected.value) ? dateAdd(selected.value, -((weekdayIndex(selected.value) + 6) % 7)) : null)
const week = computed(() => {
  if (!monday.value) return []
  return Array.from({ length: 7 }, (_, i) => {
    const date = dateAdd(monday.value, i)
    return cleaningSections(props.plans, date).map(section => ({ date, section }))
  }).flat()
})
const options = computed(() => [...new Map(week.value.map(({ section: { roster } }) => [roster.id, roster])).values()])
const activeSession = computed(() => options.value.some(o => o.id === session.value) ? session.value : options.value[0]?.id)
const rows = computed(() => week.value.filter(row => row.section.roster.id === activeSession.value))
const totals = computed(() => {
  const counts = new Map()
  for (const { section } of week.value) for (const line of section.lines) for (const name of line.names) {
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  return [...counts].sort((a,b) => b[1] - a[1])
})
async function exportWeek() {
  const csv = props.stats ? serializeCsv([['姓名','清洁次数'], ...totals.value.map(([name, n]) => [/^[=+@-]/.test(name) ? "'" + name : name, n])]) : serializeCleaningWeek(rows.value)
  const title = props.stats ? '清洁次数' : rows.value[0].section.roster.name
  try {
    const saved = await chooseAndSaveFile(csv, `${monday.value}-${fileNamePart(title)}.csv`)
    message.value = saved ? '已导出。' : '已取消导出。'
  } catch { message.value = '导出失败，请重试。' }
}
</script>
<template>
  <section class="setting-card">
    <div class="card-toolbar">
      <div><h3>{{ stats ? '每周清洁次数' : '每周清洁排班' }}</h3>
        <p>{{ enabled ? '' : '已停用，保留原计划。' }}{{ stats ? '按本周全部班次的计划统计，含导入记录。' : '选择班次查看，接续前可回看原表。' }}</p>
      </div>
      <button type="button" class="subtle-button" :disabled="!rows.length" @click="exportWeek"><FluentIcon icon="arrow-download-20-regular" :width="14" />导出本表</button>
    </div>
    <div class="duty-preview-toolbar">
      <button type="button" class="micro-button icon-only" aria-label="上一周" :disabled="!monday || monday <= first" @click="selected = dateAdd(monday, -7)"><FluentIcon icon="chevron-left-20-regular" :width="14" /></button>
      <FluentCalendarDatePicker :model-value="selected" @update:model-value="selected = $event || selected"
        class="compact-date" label="查看日期所在周" placeholder="选择日期" />
      <button type="button" class="micro-button icon-only" aria-label="下一周" :disabled="!monday || !dateAdd(monday, 7)" @click="selected = dateAdd(monday, 7)"><FluentIcon icon="chevron-right-20-regular" :width="14" /></button>
      <button type="button" class="subtle-button" @click="selected = today">本周</button>
    </div>
    <div v-if="stats" class="managed-list">
      <div v-for="[name, count] in totals" :key="name" class="managed-item"><strong>{{ name }}</strong><small>{{ count }} 次</small></div>
    </div>
    <template v-else>
      <div class="category-chips" role="group" aria-label="选择清洁班次">
        <button v-for="item in options" :key="item.id" type="button" class="category-chip" :class="{ active: activeSession === item.id }" :aria-pressed="activeSession === item.id" @click="session = item.id">{{ item.name }}</button>
      </div>
      <div class="managed-list duty-preview-list">
        <article v-for="row in rows" :key="row.date" class="duty-preview-item">
          <header class="duty-preview-date"><strong>{{ weekdays[weekdayIndex(row.date)] }}</strong><small>{{ row.date }}</small><em v-if="row.date === today" class="duty-flag duty-flag-today">今天</em></header>
          <div v-for="line in row.section.lines" :key="line.name" class="duty-line"><span class="duty-line-chore">{{ line.name }}</span><span class="duty-line-names">{{ line.names.join('、') }}</span></div>
        </article>
      </div>
    </template>
    <p v-if="!rows.length" class="empty-inline">本周没有清洁安排。</p>
    <p v-if="message" role="status" class="inline-status">{{ message }}</p>
  </section>
</template>
