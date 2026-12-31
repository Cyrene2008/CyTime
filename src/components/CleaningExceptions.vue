<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { useContentStore } from '../stores/content'
import { createCleaningCalendar, formatDutyDate, newEvent, scheduleDiff } from '../services/cleaningCalendar'
import { isDateString, resolveRosterDay, rosterApplies } from '../services/duty'

const props = defineProps({ today: { type: String, required: true } })
const store = useContentStore()
const duty = computed(() => store.content.duty)
const calendar = computed(() => createCleaningCalendar(duty.value, props.today))
const state = computed(() => duty.value.cleaningChanges)
const first = computed(() => duty.value.cleaningPlans[0].start)
const kind = ref('credit')
const names = ref([])
const from = ref(props.today < first.value ? first.value : props.today)
const to = ref(from.value)
const count = ref(2)
const error = ref('')
const review = shallowRef(null)
const people = computed(() => calendar.value.pool(from.value))
const credits = computed(() => {
  const remaining = new Map()
  const grants = state.value.events.filter(e => e.kind === 'credit' && e.from <= props.today)
  for (const e of grants) for (const n of e.names) remaining.set(n, (remaining.get(n) || 0) + e.count)
  if (remaining.size) {
    const start = grants.map(e => e.from).sort()[0]
    for (const row of calendar.value.rows(start, Infinity, props.today)) {
      for (const n of row.waived) remaining.set(n, remaining.get(n) - 1)
    }
  }
  return [...remaining].filter(([, n]) => n > 0).map(([name, n]) => name + ' ' + n + ' 次').join('、')
})
function reset() {
  review.value = null
  error.value = ''
}
watch([kind, names, from, to, count, calendar], reset, { flush: 'sync' })
watch(from, date => {
  names.value = names.value.filter(n => people.value.some(m => m.name === n))
  if (date > to.value) to.value = date
})
function selectPublic() {
  const matched = new Set()
  const lookup = new Map(duty.value.members.map(m => [m.id, m.name]))
  const area = /公区|工区|公共区|公共卫生|清洁区/
  for (const roster of duty.value.rosters) {
    if (!rosterApplies(duty.value, roster, from.value, props.today)) continue
    const { lines } = resolveRosterDay(duty.value, roster, from.value, props.today)
    for (const line of lines) if (area.test(roster.name) || area.test(line.name)) {
      for (const id of line.memberIds) matched.add(lookup.get(id))
    }
  }
  const usable = people.value.filter(m => matched.has(m.name)).map(m => m.name)
  names.value = [...new Set([...names.value, ...usable])]
  if (!usable.length) error.value = '当天其他名单中未匹配到公区人员，请直接点选。'
  else if (usable.length < matched.size) error.value = '已选中本期参与者，其余公区成员未参与清洁。'
}
function preview(remove = -1) {
  reset()
  try {
    const stateNow = state.value
    const deleting = remove >= 0
    const date = deleting ? stateNow.events[remove].from : from.value
    if (!isDateString(date) || date < first.value) throw new Error('请选择接续日期或之后的日期')
    const input = { kind: kind.value, from: date, names: names.value,
      ...(kind.value === 'leave' ? { to: to.value } : { count: count.value }) }
    const next = deleting ? { ...stateNow, events: stateNow.events.filter((_, i) => i !== remove) } : newEvent(duty.value, input)
    review.value = { next, deleting, date, ...scheduleDiff(duty.value, next, date) }
  } catch (e) { error.value = e.message }
}
function save() {
  store.updateDuty({ cleaningChanges: review.value.next })
  names.value = []
  reset()
}
</script>

<template>
  <details class="duty-field exceptions">
    <summary>公区免值与请假 · {{ state.events.length }} 条</summary>
    <div class="duty-field">
      <div class="inline-form">
        <button v-for="(label, key) in {credit: '公区免值', leave: '请假'}" :key="key" type="button" class="toggle-chip" :class="{active: kind === key}" :aria-pressed="kind === key" @click="kind = key">{{ label }}</button>
      </div>
      <div class="duty-preview-toolbar">
        <label>从这天起<FluentDatePicker v-model="from" aria-label="例外开始日期" /></label>
        <label v-if="kind === 'leave'">截至当天<FluentDatePicker v-model="to" aria-label="请假结束日期" /></label>
        <template v-else>
          <label class="duty-mini-label">免值次数<input v-model.number="count" aria-label="免值次数" type="number" min="1" max="99" /></label>
          <button type="button" class="subtle-button" @click="selectPublic">选取当天公区人员</button>
        </template>
      </div>
      <small class="duty-hint">{{ kind === 'credit' ? '从所选日开始，轮到本人时才抵扣。请假和无排班日不扣，手动指定优先。可从公区、工区等名单选取后核对。' : '含起止两天。请假期间不自动安排，若已有手动指定，请先改当日名单。' }}</small>
      <div class="category-chips duty-chip-row">
        <button v-for="m in people" :key="m.name" type="button" class="category-chip" :class="{active: names.includes(m.name)}" :aria-pressed="names.includes(m.name)" @click="names = names.includes(m.name) ? names.filter(n => n !== m.name) : [...names, m.name]">{{ m.name }}</button>
      </div>
      <div class="data-actions">
        <button type="button" class="subtle-button" :disabled="!names.length" @click="preview()">预览调整</button>
        <button type="button" class="icon-text-button" :disabled="!names.length" @click="names = []">清空选择</button>
      </div>
      <small v-if="credits" class="duty-hint">按排班截至今天剩余 · {{ credits }}</small>
      <div v-for="(e, i) in state.events" :key="i" class="managed-item">
        <span>{{ e.from }} {{ e.kind === 'leave' ? '至 ' + e.to + ' 请假' : '起免 ' + e.count + ' 次' }} · {{ e.names.join('、') }}</span>
        <button type="button" class="icon-text-button" @click="preview(i)">撤销记录</button>
      </div>
      <p v-if="error" role="alert" class="field-error">{{ error }}</p>
      <div v-if="review" class="duty-editor">
        <strong>{{ review.deleting ? '撤销整条记录' : '登记调整' }} · 从 {{ review.date }} 起重新计算，含已过日期</strong>
        <small class="duty-hint">预览 {{ review.count }} 个排班日，{{ review.changes.length }} 项变化，缺 {{ review.missing }} 人次。缺员时保留空位，供手动指定。</small>
        <div v-for="(c, i) in review.changes.slice(0, 8)" :key="i">{{ formatDutyDate(c.date) }} {{ c.name }} · {{ c.before }} → {{ c.after }}</div>
        <div class="data-actions">
          <button type="button" class="subtle-button" @click="save">{{ review.deleting ? '确认撤销' : '确认登记' }}</button>
          <button type="button" class="subtle-button" @click="reset">取消</button>
        </div>
      </div>
    </div>
  </details>
</template>

<style scoped>
.exceptions { display: block; overflow-wrap: anywhere; }
.exceptions summary { cursor: pointer; padding-block: 6px; }
.exceptions input { width: 5em; }
.exceptions .managed-item > span { white-space: normal; }
</style>
