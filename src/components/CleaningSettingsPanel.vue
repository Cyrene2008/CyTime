<script setup>
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import CleaningRuleEditor from './CleaningRuleEditor.vue'
import CleaningImportChoice from './CleaningImportChoice.vue'
import { fromManual, manualPatch } from '../services/cleaningManual'
import CleaningExceptions from './CleaningExceptions.vue'
import { createCleaningCalendar, emptyChanges, formatDutyDate, undoRestart, validatePins } from '../services/cleaningCalendar'
import { defaultRules, sectionInfo, weeklyDemand } from '../services/cleaningRules'
import { useContentStore } from '../stores/content'
import { useTimeStore } from '../stores/time'
import { readCleaningRoster } from '../services/cleaningImport'
import { datedRecords, rulesFromRecords } from '../services/cleaningTable'
import { planMembers, tableMembers } from '../services/cleaningHandover'
import { dateAdd, isDateString, localDateStr } from '../utils/dutyDate'
import { cleaningPlanOn, continueCleaningPlans, reviewChanges, sameRotation, updateCleaningPlans } from '../services/cleaning'

const emit = defineEmits(['navigate', 'preview'])
const store = useContentStore()
const duty = computed(() => store.content.duty)
const plans = computed(() => duty.value.cleaningPlans)
const latest = computed(() => plans.value.at(-1))
const timeStore = useTimeStore()
const today = computed(() => localDateStr(new Date(timeStore.now)))
const enabled = computed(() => duty.value.cleaningEnabled !== false)
function defaultStart(day) {
  if (cleaningPlanOn(plans.value, day)) return dateAdd(day, 1)
  return plans.value[0]?.start || day
}
const start = ref(defaultStart(today.value))
watch(today, (day, previous) => {
  if (start.value === defaultStart(previous)) start.value = defaultStart(day)
})
const effectivePlan = computed(() => cleaningPlanOn(plans.value, start.value))
const lifetime = new AbortController()
onScopeDispose(() => lifetime.abort())
const rosterFile = ref(null)
const tableFile = ref(null)
const busy = ref(false)
const message = ref('')
const failed = ref(false)
const editing = ref(false)
const choice = shallowRef(null)
const pendingRoster = shallowRef(null)
const table = shallowRef(null)
const pickedRules = shallowRef(null)
const useClass = ref(false)
const rest = ref(null)
const overrides = ref({})
const review = shallowRef(null)
const deleting = ref(false)
const card = ref(null)
const migration = shallowRef(null)
const expanded = ref(false)
const excluded = ref([])
const changes = computed(() => duty.value.cleaningChanges)
const manual = computed(() => !!changes.value.manualFrom)
const lastRun = computed(() => changes.value.undo)
const undoing = ref(false)
function expand() {
  expanded.value = true
  emit('navigate', 'rosters')
  nextTick(() => card.value?.scrollIntoView({ block: 'start' }))
}
function adopt(roster) {
  expand()
  if (busy.value || editing.value || hasDraft.value || choice.value) return fail(new Error('请先处理当前的排班草稿'))
  try {
    invalidate()
    const next = fromManual(duty.value, roster)
    pendingRoster.value = migration.value = next
    pickedRules.value = next.rules
    rest.value = 0
    start.value = today.value
  } catch (e) { fail(e) }
}
function setManual(value) {
  if (manual.value === value) return
  const next = { ...changes.value }
  if (value) next.manualFrom = today.value
  else delete next.manualFrom
  store.updateDuty({ cleaningChanges: next })
}
function undoRun() {
  store.updateDuty({ cleaningChanges: undoRestart(changes.value) })
  undoing.value = false
}
let pendingFile, selection
function chooseFile(input) {
  if (migration.value) { expand(); return fail(new Error('请先确认或取消手动名单接续')) }
  if (busy.value || editing.value) {
    expand()
    return
  }
  input.value?.click()
}
const openRoster = () => chooseFile(rosterFile)
const openTable = () => chooseFile(tableFile)
defineExpose({ openRoster, openTable, expand, adopt })
const restDays = computed(() => rest.value ?? effectivePlan.value?.restDays ?? 6)
const parsed = computed(() => {
  if (!table.value || !isDateString(start.value)) return { records: [] }
  try { return { records: datedRecords(table.value, start.value) } }
  catch (e) { return { error: e.message, records: [] } }
})
const records = computed(() => migration.value?.records || parsed.value.records)
const inferred = computed(() => {
  try { return records.value.length ? rulesFromRecords(records.value) : null }
  catch { return null }
})
const rules = computed(() => pickedRules.value || effectivePlan.value?.rules || inferred.value || defaultRules)
const demand = computed(() => weeklyDemand(rules.value))
const source = computed(() => {
  if (pendingRoster.value) return pendingRoster.value
  if (!useClass.value && effectivePlan.value) return { name: effectivePlan.value.name, members: planMembers(effectivePlan.value) }
  return { name: table.value?.name || '班级成员', members: duty.value.members }
})
const candidate = computed(() => {
  try {
    const members = tableMembers(table.value?.entries || [], source.value.members)
    for (const m of members) if (Object.hasOwn(overrides.value, m.name)) m.gender = overrides.value[m.name]
    return { name: source.value.name, all: members, members: members.filter(m => !excluded.value.includes(m.name)) }
  } catch (e) { return { members: [], error: e.message } }
})
const duplicates = computed(() => {
  const jobs = new Set(rules.value.flatMap(r => r.jobs.map(j => j.name)))
  return duty.value.rosters.filter(r => r.enabled !== false && r.chores?.some(c => jobs.has(c.name)))
})
const unknown = computed(() => candidate.value.members.filter(m => !m.gender).length)
const hasDraft = computed(() => Boolean(excluded.value.length || pendingRoster.value || table.value || pickedRules.value || rest.value !== null || useClass.value || Object.keys(overrides.value).length))
function cycleGender(member) {
  overrides.value = { ...overrides.value, [member.name]: !member.gender ? 'male' : member.gender === 'male' ? 'female' : '' }
}
function invalidate() {
  review.value = null
  message.value = ''
  failed.value = false
}
watch([start, candidate, rules, restDays, plans, changes, () => duty.value.cleaningSchool], invalidate, { flush: 'sync' })
function clearDraft() {
  migration.value = null
  pendingRoster.value = table.value = pickedRules.value = rest.value = choice.value = null
  useClass.value = editing.value = deleting.value = false
  pendingFile = null
  overrides.value = {}
  excluded.value = []
  invalidate()
}
function fail(error) {
  failed.value = true
  message.value = error.message || '处理失败，请检查文件和规则。'
}
function confirmRules(value) {
  pickedRules.value = value
  editing.value = false
}
async function processImport(extra = {}) {
  if (!pendingFile || busy.value) return
  busy.value = true
  invalidate()
  try {
    selection = { ...selection, ...extra }
    const result = await readCleaningRoster(pendingFile, lifetime.signal, selection)
    if (lifetime.signal.aborted) return
    if (result.choice) {
      choice.value = result.choice
      return
    }
    choice.value = null
    if (selection.table) {
      if (result.issues.length) throw new Error(result.issues.slice(0, 3).join('。'))
      datedRecords(result, start.value)
      table.value = result
    } else pendingRoster.value = result
    overrides.value = {}
    excluded.value = []
    pendingFile = null
  } catch (e) { fail(e) }
  finally { busy.value = false }
}
function importFile(event, isTable) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || busy.value) return
  expand()
  choice.value = null
  selection = { table: isTable, optionalGender: true }
  pendingFile = file
  return processImport()
}
function preview() {
  invalidate()
  try {
    const roster = candidate.value
    const date = start.value
    if (roster.error || parsed.value.error) throw new Error(roster.error || parsed.value.error)
    if (!isDateString(date)) throw new Error('请选择接续日期')
    if (migration.value && date < today.value) throw new Error('从今天或之后接续，可保留已生效的手动排班。')
    if (latest.value && (date < today.value || (date === today.value && effectivePlan.value))) throw new Error('已有当天的排班，请从明天或之后接续。')
    const current = effectivePlan.value
    const same = sameRotation(current, roster.members, rules.value, restDays.value)
    if (!table.value && same) { message.value = '人员和规则一致，继续原有轮次。'; return }
    const next = table.value || migration.value || unknown.value || restDays.value !== 6 || plans.value.some(p => p.weeks)
      ? continueCleaningPlans(plans.value, roster, date, rules.value, records.value, restDays.value)
      : updateCleaningPlans(plans.value, roster, date, rules.value)
    const patch = migration.value ? manualPatch(duty.value, migration.value, next, date) : {}
    const adjusted = { ...duty.value, ...patch, cleaningPlans: next }
    validatePins(adjusted, date)
    const calendar = createCleaningCalendar(adjusted, today.value)
    const days = calendar.rows(date, 7, dateAdd(date, 6))
    if (!days.length && duty.value.cleaningSchool && duty.value.skipWeekends &&
        rules.value.every(r => r.days.every(day => day === 0 || day === 6))) {
      throw new Error('只设置了周末任务，当前在校日规则跳过周末。请调整星期或关闭跟随在校日。')
    }
    review.value = { next, patch, days, changes: reviewChanges(next, records.value, date) }
  } catch (e) { fail(e) }
}
async function save(action) {
  if (busy.value || (action === 'schedule' && !review.value)) return
  busy.value = true
  const date = start.value
  try {
    if (action === 'remove') {
      await store.saveCleaningPlans([], [], { cleaningChanges: emptyChanges(), cleaningName: '班级清洁', cleaningEnabled: true })
    } else if (action === 'members') {
      const members = pendingRoster.value.members.map(m => Object.hasOwn(overrides.value, m.name)
        ? { ...m, gender: overrides.value[m.name] } : m)
      await store.saveCleaningPlans(plans.value, members)
    } else {
      const members = candidate.value.members
      await store.saveCleaningPlans(review.value.next, members, review.value.patch)
      emit('preview', date)
    }
    clearDraft()
    start.value = defaultStart(today.value)
    message.value = action === 'remove' ? '已删除清洁计划，成员名单和其他值日任务已保留。'
      : action === 'members' ? '已合并到成员名单，原排班不变。'
        : `清洁排班已保存，自 ${date} 起生效。${enabled.value ? '' : '当前已停用。'}`
  } catch (e) { fail(e) }
  finally { busy.value = false }
}
</script>

<template>
  <input ref="rosterFile" type="file" accept=".csv,.tsv,.xls,.xlsx,.xlsm,.xlsb,.ods,.json" hidden aria-label="清洁名册文件" @change="importFile($event, false)" />
  <input ref="tableFile" type="file" accept=".csv,.tsv,.xls,.xlsx,.xlsm,.xlsb,.ods" hidden aria-label="已有排班文件" @change="importFile($event, true)" />
  <div v-if="latest || expanded || busy || message" ref="card" class="duty-roster-card" :aria-busy="busy">
    <div class="managed-item duty-roster-head">
      <span class="duty-roster-title" @click="expanded = !expanded">
        <strong>{{ migration?.name || duty.cleaningName }}</strong>
        <small>{{ rules.reduce((n, r) => n + r.jobs.length, 0) }} 项任务 · {{ candidate.members.length }} 人参与 · {{ manual ? '手动指定' : '自主排班' }} · {{ enabled ? '启用中' : '已停用' }}</small>
      </span>
      <span class="duty-member-actions">
        <button type="button" class="icon-text-button icon-only" :aria-label="expanded ? '收起清洁名单' : '展开清洁名单'" @click="expanded = !expanded"><FluentIcon :icon="expanded ? 'chevron-up-20-regular' : 'chevron-down-20-regular'" :width="15" /></button>
        <button v-if="latest" type="button" class="icon-text-button icon-only danger-button" title="删除名单" aria-label="删除清洁名单" @click="expanded = deleting = true"><FluentIcon icon="delete-20-regular" :width="14" /></button>
      </span>
    </div>
    <div v-show="expanded" class="duty-roster-body cleaning-setup">
      <div v-if="deleting" class="duty-editor">
        <p>将删除全部清洁排班、历史、免值与指定记录，保留成员和其他名单。</p>
        <div class="data-actions"><button type="button" class="subtle-button danger-button" :disabled="busy" @click="save('remove')">确认删除</button><button type="button" class="subtle-button" @click="deleting = false">取消</button></div>
      </div>
      <div class="duty-field">
        <span>基础</span>
        <div class="inline-form">
          <input class="duty-name-input" aria-label="清洁名单名称" :disabled="!!migration" :value="migration?.name || duty.cleaningName" @change="store.updateDuty({ cleaningName: $event.target.value.trim() || duty.cleaningName }); $event.target.value = duty.cleaningName" />
          <button type="button" class="toggle-chip" :class="{active: enabled}" :aria-pressed="enabled" :disabled="busy" @click="store.updateDuty({ cleaningEnabled: !enabled })">启用</button>
          <button type="button" class="toggle-chip" :class="{active: !manual}" :aria-pressed="!manual" @click="setManual(false)">自主排班</button>
          <button type="button" class="toggle-chip" :class="{active: manual}" :aria-pressed="manual" :disabled="!latest || manual" @click="setManual(true)">手动指定</button>
          <button type="button" class="toggle-chip" :class="{active: duty.cleaningSchool}" :aria-pressed="duty.cleaningSchool" @click="store.updateDuty({ cleaningSchool: !duty.cleaningSchool })">跟随在校日</button>
        </div>
        <small class="duty-hint">{{ manual ? '从 ' + changes.manualFrom + ' 起仅显示手动指定，切回自主排班后恢复自动内容。' : '点启用可停用或恢复小黑板显示。' }}跟随在校日时跳过节假日及设置中排除的日期，原表按日历推进。</small>
      </div>
      <CleaningExceptions v-if="latest" :today="today" />
      <div v-if="lastRun" class="data-actions">
        <button type="button" class="subtle-button" @click="undoing ? undoRun() : (undoing = true)">{{ undoing ? '确认撤销，保留手动指定' : '撤销 ' + lastRun.after + ' 后的重排' }}</button>
        <button v-if="undoing" type="button" class="icon-text-button" @click="undoing = false">取消</button>
      </div>
    <div v-for="plan in plans.filter(p => p === cleaningPlanOn(plans, today) || p.start > today)" :key="plan.start" class="managed-item">
      <span>{{ plan.start > today ? '待生效' : '当前' }} · {{ duty.cleaningName }} · {{ planMembers(plan).length }} 人 · {{ plan.start }} 起</span>
      <button type="button" class="icon-text-button" @click="emit('preview', plan.start > today ? plan.start : today)">查看排班</button>
    </div>
    <p v-if="migration" class="inline-status">将接续「{{ migration.name }}」及 {{ records.length }} 条指定。确认生成后停用原名单，保留原数据。时段默认为晚上，可在规则中修改。</p>
    <div v-else class="card-toolbar">
      <div><h3>名单与接续</h3><p>先选名单，也可直接导入已有排班。支持 Excel、ODS、CSV 和 TSV。</p></div>
      <div class="data-actions">
        <button type="button" class="subtle-button" :disabled="busy || editing" @click="openRoster"><FluentIcon icon="arrow-upload-20-regular" :width="14" />导入名单</button>
        <button type="button" class="subtle-button" :disabled="busy || editing" @click="openTable"><FluentIcon icon="arrow-upload-20-regular" :width="14" />导入已有排班</button>
      </div>
    </div>
    <small v-if="!migration" class="duty-hint">无名单时默认全部参与者都在排班表中出现过，自动提取并去重。同名请加学号区分。</small>
    <CleaningImportChoice v-if="choice" :key="JSON.stringify(choice)" :choice="choice" :busy="busy" @continue="processImport" @cancel="choice = null; pendingFile = null; invalidate()" />
    <div class="duty-preview-toolbar">
      <label>接续日期<FluentDatePicker v-model="start" :disabled="busy" placeholder="选择日期" /></label>
      <button v-if="effectivePlan && duty.members.length && !pendingRoster" type="button" class="toggle-chip" :class="{active: useClass}" :aria-pressed="useClass" @click="useClass = !useClass">改用成员名单</button>
      <button v-if="pendingRoster && !table && !migration" type="button" class="subtle-button" :disabled="busy || editing || Boolean(candidate.error)" @click="save('members')">仅合并成员名单</button>
    </div>
    <p v-if="pendingRoster" class="duty-hint">{{ pendingRoster.name }} · 待导入 {{ pendingRoster.members.length }} 人</p>
    <p v-if="candidate.error" class="field-error" role="alert">{{ candidate.error }}</p>
    <div v-else-if="candidate.all?.length" class="duty-field">
      <span>参与人员 · {{ candidate.members.length }} 人</span>
      <div class="category-chips duty-chip-row">
        <button v-for="m in candidate.all" :key="m.name" type="button" class="category-chip" :disabled="busy" :class="{active: !excluded.includes(m.name)}" :aria-pressed="!excluded.includes(m.name)" @click="excluded = excluded.includes(m.name) ? excluded.filter(n => n !== m.name) : [...excluded, m.name]">{{ m.name }}</button>
        <button type="button" class="icon-text-button" @click="excluded = []">全选</button>
      </div>
      <small class="duty-hint">点姓名切换参与状态。确认生成后从接续日起生效。</small>
    </div>
    <details v-if="candidate.members.length" class="duty-field">
      <summary>{{ source.name }} · {{ candidate.members.length }} 人 · {{ unknown }} 人未设性别，点此核对</summary>
      <small class="duty-hint">点姓名切换性别。未设置时仅参与不限性别的岗位。确认排班后，新姓名会加入成员名单，使用全体成员的其他名单也会包含这些人。</small>
      <div class="category-chips duty-chip-row">
        <button v-for="m in candidate.members" :key="m.name" type="button" class="category-chip" :disabled="busy" @click="cycleGender(m)">{{ m.name }} · {{ m.gender === 'male' ? '男' : m.gender === 'female' ? '女' : '未设' }}</button>
      </div>
    </details>
    <p v-if="parsed.error" class="field-error" role="alert">{{ parsed.error }}</p>
    <template v-else-if="table">
      <small class="duty-hint">仅写星期时对应接续日期所在周，缺年份取最近的日期。已生效的本机记录优先。接续前按原表保留，之后按新规则尽量保留原人原岗。</small>
      <details v-if="isDateString(start)" class="duty-field">
        <summary>{{ table.name }} · {{ records.length }} 项 · {{ records[0]?.date }} 至 {{ records.at(-1)?.date }}，核对原表</summary>
        <div class="managed-list list-scroll">
          <div v-for="(line, i) in records" :key="i" class="duty-line"><span>{{ line.date }} {{ line.time }} {{ line.job }}</span><span>{{ line.names.join('、') }}</span></div>
        </div>
      </details>
    </template>
    <div class="card-toolbar">
      <div><h3>清洁任务</h3><p>{{ !pickedRules && !effectivePlan && inferred ? '按表内星期与最近一次人数推算，未写时段按晚上。请核对。' : '在规则中设置适用星期、时段和岗位。' }}</p></div>
      <button v-if="!editing" type="button" class="subtle-button" :disabled="busy || Boolean(choice)" @click="editing = true; invalidate()"><FluentIcon icon="edit-20-regular" :width="14" />编辑规则</button>
    </div>
    <CleaningRuleEditor v-if="editing" :rules="rules" @apply="confirmRules" @cancel="editing = false" />
    <template v-else>
      <div v-for="rule in rules" :key="sectionInfo(rule).id" class="duty-line">
        <span class="duty-line-chore">{{ rule.title || rule.time }}</span>
        <span class="duty-line-names">{{ rule.jobs.map(j => j.name + ' ' + j.count + ' 人' + ({male:'（男）', female:'（女）', any:''})[j.gender]).join(' · ') }}</span>
      </div>
      <div class="duty-field">
        <span>跨班次休息期</span>
        <div class="category-chips duty-chip-row">
          <button v-for="n in [6, 0]" :key="n" type="button" class="category-chip" :class="{active: restDays === n}" :aria-pressed="restDays === n" :disabled="busy" @click="rest = n">{{ n ? '七天最多一次' : '同一天最多一次' }}</button>
        </div>
        <small class="duty-hint">每周 {{ demand.total }} 人次，男生限定 {{ demand.male }} 人次，女生限定 {{ demand.female }} 人次。</small>
      </div>
      <div v-if="enabled && !migration && duplicates.length" class="duty-field">
        <small class="duty-hint">以下普通名单含同名任务。若已由清洁轮班接管，可停用旧名单，避免重复显示。</small>
        <div class="data-actions">
          <button v-for="r in duplicates" :key="r.id" type="button" class="subtle-button" :disabled="busy" @click="store.updateRoster(r, { enabled: false })">停用「{{ r.name }}」</button>
        </div>
      </div>
      <div v-if="review" class="duty-editor" aria-label="排班确认">
        <strong>接续首周预览</strong>
        <p v-if="review.changes.length" role="status" class="inline-status">有 {{ review.changes.length }} 项因岗位、人数、性别或休息期调整，原记录保留到接续日前。</p>
        <div v-if="review.changes.length" class="list-scroll">
          <p v-for="(change, i) in review.changes" :key="i">{{ change.date }} {{ change.time }} {{ change.job }} · {{ change.names.join('、') }} → {{ change.assigned.join('、') || '新规则未安排该岗位' }}</p>
        </div>
        <div v-for="row in review.days" :key="row.date" class="duty-preview-item">
          <div class="duty-preview-head"><span class="duty-preview-date"><strong>{{ formatDutyDate(row.date) }}</strong></span></div>
          <div class="duty-preview-lines">
            <div v-for="line in row.lines" :key="line.choreId" class="duty-line">
              <span class="duty-line-chore">{{ line.name }}</span>
              <span class="duty-line-names">{{ line.names.join('、') || '待指定' }}{{ line.missing ? ' · 缺 ' + line.missing + ' 人' : '' }}</span>
            </div>
          </div>
        </div>
        <small v-if="!review.days.length" class="duty-hint">首周无适用日期，请核对假期和规则。</small>
      </div>
      <div class="data-actions">
        <button v-if="!review" class="subtle-button" type="button" :disabled="busy || Boolean(choice) || !candidate.members.length" @click="preview">预览排班</button>
        <button v-else class="save-button" type="button" :disabled="busy" @click="save('schedule')">确认生成排班</button>
        <button v-if="hasDraft || review || choice" class="subtle-button" type="button" :disabled="busy" @click="clearDraft">取消更改</button>
      </div>
    </template>
    <p v-if="busy || message" :role="failed ? 'alert' : 'status'" :class="failed ? 'field-error' : 'inline-status'">{{ busy ? '处理中…' : message }}</p>
    </div>
  </div>
</template>

<style scoped>
.cleaning-setup { grid-template-columns: minmax(0, 1fr); min-width: 0; }
.cleaning-setup :is(.duty-field,.card-toolbar,.setting-row) { min-width: 0; }
.cleaning-setup .duty-preview-toolbar { margin-top: 0; }
.cleaning-setup .duty-line { overflow-wrap: anywhere; }
.cleaning-setup .card-toolbar, .cleaning-setup .category-chips { flex-wrap: wrap; }
.cleaning-setup .managed-item, .cleaning-setup .setting-row { flex-wrap: wrap; gap: 8px; }
.cleaning-setup .setting-row > div { flex: 1 1 140px; }
.cleaning-setup .managed-item > span { white-space: normal; overflow-wrap: anywhere; }
.list-scroll { max-height: 14em; overflow: auto; }
summary { cursor: pointer; padding-block: 6px; }
</style>
