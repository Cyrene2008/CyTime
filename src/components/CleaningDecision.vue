<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { useContentStore } from '../stores/content'
import { createCleaningCalendar, formatDutyDate, restartAfter, scheduleDiff } from '../services/cleaningCalendar'
import { cleaningPlanOn } from '../services/cleaning'
import { dateAdd } from '../utils/dutyDate'

const props = defineProps({ date: { type: String, required: true }, compact: Boolean })
const emit = defineEmits(['done'])
const store = useContentStore()
const duty = computed(() => store.content.duty)
const preview = shallowRef(null)
const error = ref('')
const style = computed(() => props.compact ? 'micro-button' : 'subtle-button')
const hint = computed(() => props.compact ? 'blackboard-editor-hint' : 'duty-hint')
const editedDay = computed(() => duty.value.cleaningChanges.edits[props.date]?.length)
const start = computed(() => duty.value.cleaningPlans[0]?.start)
const warning = computed(() => {
  const date = props.date
  const cal = createCleaningCalendar(duty.value)
  const edited = cal.day(date).lines.filter(l => l.overridden)
  if (!edited.length) return ''
  const rest = cleaningPlanOn(duty.value.cleaningPlans, date)?.restDays ?? 6
  const names = new Set(edited.flatMap(l => l.names))
  const conflicts = new Set()
  for (let i = -rest; i <= rest; i++) {
    if (!i) continue
    for (const l of cal.day(dateAdd(date, i)).lines) for (const n of l.names) if (names.has(n)) conflicts.add(n)
  }
  return conflicts.size ? [...conflicts].join('、') + ' 在相邻六天内也有安排，请核对休息期。' : ''
})
watch([() => props.date, () => duty.value.cleaningChanges, () => duty.value.cleaningPlans], () => {
  preview.value = null
  error.value = ''
})
function review() {
  try {
    const next = restartAfter(duty.value, createCleaningCalendar(duty.value), props.date)
    preview.value = { next, ...scheduleDiff(duty.value, next, props.date < start.value ? start.value : dateAdd(props.date, 1)) }
  } catch (e) { error.value = e.message }
}
function confirm() {
  store.updateDuty({ cleaningChanges: preview.value.next })
  emit('done')
}
</script>
<template>
  <div class="replan">
    <p v-if="warning" :class="hint">{{ warning }}</p>
    <template v-if="!preview">
      <p :class="hint">{{ editedDay ? '当天已保存。' : '' }}是否重排 {{ formatDutyDate(date) }} 之后的清洁？</p>
      <div :class="compact ? 'blackboard-editor-actions' : 'data-actions'">
        <button type="button" :class="style" @click="review">重排后续</button>
        <button type="button" :class="[style, { 'micro-primary': compact }]" @click="emit('done')">仅改当天</button>
      </div>
    </template>
    <template v-else>
      <div class="replan-diff" role="status" :class="hint">
        {{ date < start ? '保留原表历史，从接续日重排。' : '从次日起重排本期，保留手动指定。' }}预览 {{ preview.count }} 个排班日，{{ preview.changes.length }} 项变化，缺 {{ preview.missing }} 人次。
        <div v-for="(c, i) in preview.changes.slice(0, compact ? 2 : 8)" :key="i">{{ formatDutyDate(c.date) }} {{ c.name }} · {{ c.before }} → {{ c.after }}</div>
      </div>
      <div :class="compact ? 'blackboard-editor-actions' : 'data-actions'">
        <button type="button" :class="style" @click="preview = null">返回</button>
        <button type="button" :class="[style, { 'micro-primary': compact }]" @click="confirm">确认重排</button>
      </div>
    </template>
    <small v-if="error" class="field-error" role="alert">{{ error }}</small>
  </div>
</template>
<style scoped>
.replan { display: grid; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.replan-diff { max-height: 8em; overflow: auto; line-height: 1.5; }
.replan button { font-family: inherit; }
</style>
