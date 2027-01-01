<script setup>
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { homeworkPageMs } from '../services/homeworkTiming'
import { useContentStore } from '../stores/content'
import { useSettingsStore } from '../stores/settings'
import { chooseAndSaveFile } from '../services/desktop'
import { useDialogActivity } from '../composables/useDialogActivity'

const props = defineProps({
  manageFloat: { type: Boolean, default: false },
  displayed: { type: Boolean, default: true },
  compact: { type: Boolean, default: false }
})
const emit = defineEmits(['close'])

const contentStore = useContentStore()
const settingsStore = useSettingsStore()
const stageActive = inject('cytimeStageActive', ref(true))
const visuallyActive = computed(() => props.manageFloat || (stageActive.value && props.displayed))

const CUSTOM_SUBJECT = '__custom__'
const DEFAULT_SUBJECT_PRESETS = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '政治', '地理', '其他']
const subjectPresets = computed(() => {
  const list = contentStore.content.homeworkSubjectPresets
  return Array.isArray(list) && list.length ? list : DEFAULT_SUBJECT_PRESETS
})
const subjectOptions = computed(() => [...subjectPresets.value.map(value => ({ value, label: value })), { value: CUSTOM_SUBJECT, label: '自定义…' }])
const presetOptions = computed(() => subjectPresets.value.map(value => ({ value, label: value })))

const items = computed(() => contentStore.content.homework)
const historyItems = computed(() => [...contentStore.content.homeworkHistory].reverse())
const historyOpen = ref(false)
const editorOpen = ref(false)
useDialogActivity([editorOpen, historyOpen])
const editingId = ref(null)
const subjectChoice = ref(contentStore.content.homeworkSubjectPresets?.[0] || DEFAULT_SUBJECT_PRESETS[0])
const customSubject = ref('')
const content = ref('')
const startDate = ref('')
const startTime = ref('')
const dueDate = ref('')
const dueTime = ref('')
const formError = ref('')
const now = ref(Date.now())
const selectedHistoryIds = ref([])
const templateOpen = ref(false)
const templateSubject = ref(subjectChoice.value)
const templateStartTime = ref('')
const templateDueDays = ref(0)
const templateDueTime = ref('')
const newPresetName = ref('')
const templateNotice = ref('')
let templateNoticeTimer = 0
let rotateTimer
let nowTimer
let floatIdleTimer = 0
const FLOAT_IDLE_MS = 10000

function clearFloatIdle() {
  window.clearTimeout(floatIdleTimer)
  floatIdleTimer = 0
}

function startFloatIdle() {
  if (!props.manageFloat || editorOpen.value || historyOpen.value) return
  clearFloatIdle()
  floatIdleTimer = window.setTimeout(() => {
    if (editorOpen.value || historyOpen.value) return
    emit('close')
  }, FLOAT_IDLE_MS)
}

function resetFloatIdle() {
  if (!props.manageFloat) return
  if (editorOpen.value || historyOpen.value) return
  startFloatIdle()
}

function parseStamp(value) {
  const [date = '', time = ''] = String(value || '').split('T')
  return { date, time }
}

function buildStamp(date, time, fallback) {
  if (!date) return ''
  return `${date}T${time || fallback}`
}

function formatStamp(value) {
  const { date, time } = parseStamp(value)
  if (!date) return ''
  return `${date.slice(5)} ${time || ''}`.trim()
}

function formatTimeRange(startAt, dueAt) {
  const start = parseStamp(startAt)
  const due = parseStamp(dueAt)
  if (start.date && due.date && start.date === due.date) {
    return `${start.time || '00:00'} → ${due.time || '23:59'}`
  }
  const s = formatStamp(startAt)
  const d = formatStamp(dueAt)
  if (s && d) return `${s} → ${d}`
  if (d) return `截止 ${d}`
  if (s) return `开始 ${s}`
  return ''
}

function stampToMs(value, endOfMinute = false) {
  const { date, time } = parseStamp(value)
  if (!date) return NaN
  const [y, mo, d] = date.split('-').map(Number)
  const [h = 0, mi = 0, s] = String(time || '00:00').split(':').map(Number)
  if (!y || !mo || !d) return NaN
  const sec = s ?? (endOfMinute ? 59 : 0)
  return new Date(y, mo - 1, d, h, mi, sec).getTime()
}

function getItemStatus(item) {
  const ts = now.value
  const hasStart = !!item.startAt
  const hasDue = !!item.dueAt
  if (!hasStart && !hasDue) return null
  if (hasStart) {
    const startMs = stampToMs(item.startAt)
    if (Number.isFinite(startMs) && ts < startMs) return 'upcoming'
  }
  if (hasDue) {
    const dueMs = stampToMs(item.dueAt)
    if (Number.isFinite(dueMs) && ts >= dueMs) return 'ended'
  }
  return 'ongoing'
}

function timeValue(value, fallback = Number.MAX_SAFE_INTEGER) {
  const ms = stampToMs(value)
  return Number.isFinite(ms) ? ms : fallback
}

const ongoingItems = computed(() => items.value
  .filter(i => !getItemStatus(i) || getItemStatus(i) === 'ongoing')
  .sort((a, b) => timeValue(a.startAt) - timeValue(b.startAt) || timeValue(a.dueAt) - timeValue(b.dueAt)))
const upcomingItems = computed(() => items.value
  .filter(i => getItemStatus(i) === 'upcoming')
  .sort((a, b) => timeValue(a.startAt) - timeValue(b.startAt)))
const endedItems = computed(() => items.value
  .filter(i => getItemStatus(i) === 'ended')
  .sort((a, b) => timeValue(b.dueAt, 0) - timeValue(a.dueAt, 0)))

const sortedItems = computed(() => [...ongoingItems.value, ...upcomingItems.value, ...endedItems.value])

const GAP = 4
const DEFAULT_ITEM_HEIGHT = 84
const MIN_ITEM_HEIGHT = 48

const measuredHeights = new Map()
const measureVersion = ref(0)
const listHeight = ref(0)
const mobileMode = ref(false)

function estimateHeight(item) {
  const measured = measuredHeights.get(item.id)
  if (measured) return measured
  let max = 0
  for (const value of measuredHeights.values()) if (value > max) max = value
  return max || DEFAULT_ITEM_HEIGHT
}

function packPages(list, available) {
  const pages = []
  let current = []
  let used = 0
  for (const item of list) {
    const height = estimateHeight(item)
    const next = current.length ? used + GAP + height : height
    if (current.length && next > available) {
      pages.push(current)
      current = [item]
      used = height
    } else {
      current.push(item)
      used = next
    }
  }
  if (current.length) pages.push(current)
  return pages
}

const ongoingHeight = computed(() => {
  measureVersion.value
  return ongoingItems.value.reduce((sum, item, index) => sum + estimateHeight(item) + (index ? GAP : 0), 0)
})
const poolMaxHeight = computed(() => {
  measureVersion.value
  let max = 0
  for (const item of upcomingItems.value) {
    const height = estimateHeight(item)
    if (height > max) max = height
  }
  for (const item of endedItems.value) {
    const height = estimateHeight(item)
    if (height > max) max = height
  }
  return max
})
const pinOngoing = computed(() => {
  if (mobileMode.value || !ongoingItems.value.length) return false
  if (!listHeight.value) return true
  if (ongoingHeight.value + GAP + MIN_ITEM_HEIGHT > listHeight.value) return false
  const poolAvailable = Math.max(MIN_ITEM_HEIGHT, listHeight.value - ongoingHeight.value - GAP)
  if (poolMaxHeight.value > poolAvailable && poolMaxHeight.value <= listHeight.value) return false
  return true
})
const pages = computed(() => {
  measureVersion.value
  if (mobileMode.value) {
    const chunks = []
    for (let index = 0; index < sortedItems.value.length; index += 4) chunks.push(sortedItems.value.slice(index, index + 4))
    return chunks
  }
  if (pinOngoing.value) {
    const pool = [...upcomingItems.value, ...endedItems.value]
    const available = listHeight.value ? Math.max(MIN_ITEM_HEIGHT, listHeight.value - ongoingHeight.value - GAP) : 320
    return packPages(pool, available)
  }
  return packPages(sortedItems.value, listHeight.value || 320)
})
const page = ref(1)
const pageCount = computed(() => Math.max(1, pages.value.length))
// Pinned entries are added only for display. When the full board pages, they are in pages already.
const timedItems = computed(() => pages.value[page.value - 1] || [])
const visibleItems = computed(() => pinOngoing.value ? [...ongoingItems.value, ...timedItems.value] : timedItems.value)

watch(pageCount, value => { if (page.value > value) page.value = value })

const panelRef = ref(null)
const listRef = ref(null)
let pageAnimating = false
let activeAnim = null

function clearMeasuredHeights() {
  measuredHeights.clear()
  measureVersion.value++
}

function setPage(next) {
  const count = pageCount.value
  if (count <= 1) return
  let target = next
  if (target < 1) target = count
  if (target > count) target = 1
  if (target === page.value) return
  const panel = panelRef.value
  const from = panel ? panel.offsetHeight : 0
  page.value = target
  nextTick(() => {
    const el = panelRef.value
    if (!el || !from || typeof el.animate !== 'function') return
    const to = el.offsetHeight
    if (to === from) return
    pageAnimating = true
    const anim = el.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration: 300, easing: 'cubic-bezier(.2, .8, .2, 1)' }
    )
    activeAnim = anim
    const done = () => {
      if (activeAnim !== anim) return
      activeAnim = null
      pageAnimating = false
      scheduleMeasure()
    }
    anim.addEventListener('finish', done)
    anim.addEventListener('cancel', done)
  })
}

function measurePageSize() {
  if (!visuallyActive.value) return
  const panel = panelRef.value
  const list = listRef.value
  if (!panel || !list || !panel.offsetHeight || pageAnimating) return
  mobileMode.value = props.compact || window.innerWidth <= 620
  if (mobileMode.value) return
  const shell = panel.closest('.app-shell')
  const shellH = (shell && shell.clientHeight) || window.innerHeight
  let safeTop = 80
  let safeBottom = 76
  const dock = document.querySelector('.status-dock')
  if (dock && dock.offsetParent !== null && dock.offsetHeight > 0) {
    const statusClearance = shell ? parseFloat(getComputedStyle(shell).getPropertyValue('--stage-status-clearance')) : NaN
    safeTop = Number.isFinite(statusClearance) ? statusClearance : Math.max(80, Math.round(dock.offsetTop + dock.offsetHeight + 12))
  }
  const settingsButton = document.querySelector('.footer-settings')
  if (settingsButton && settingsButton.offsetParent !== null) {
    const footer = settingsButton.closest('.clock-footer') || settingsButton
    let footerTop = 0
    let node = footer
    while (node && node !== shell && node !== document.body) {
      footerTop += node.offsetTop
      node = node.offsetParent
    }
    if (footerTop > 0 && footerTop < shellH) safeBottom = Math.max(76, Math.round(shellH - footerTop + 12))
  }
  panel.style.setProperty('--homework-safe-top', `${safeTop}px`)
  panel.style.setProperty('--homework-safe-bottom', `${safeBottom}px`)
  const available = Math.max(140, shellH - safeTop - safeBottom)
  const chrome = Math.max(0, panel.offsetHeight - list.offsetHeight)
  const listAvailable = Math.max(50, available - chrome)
  if (Math.abs(listAvailable - listHeight.value) > 1) listHeight.value = listAvailable
  const children = [...list.children].filter(el => el.classList?.contains('homework-item'))
  let changed = false
  children.forEach((el, index) => {
    const item = visibleItems.value[index]
    if (!item) return
    if (measuredHeights.get(item.id) !== el.offsetHeight) {
      measuredHeights.set(item.id, el.offsetHeight)
      changed = true
    }
  })
  const liveIds = new Set(items.value.map(entry => entry.id))
  for (const id of [...measuredHeights.keys()]) {
    if (!liveIds.has(id)) {
      measuredHeights.delete(id)
      changed = true
    }
  }
  if (changed) measureVersion.value++
}

let measureHandle = 0
function scheduleMeasure() {
  if (!visuallyActive.value || measureHandle) return
  measureHandle = requestAnimationFrame(() => { measureHandle = 0; measurePageSize() })
}

function openEditor(item = null) {
  clearFloatIdle()
  editingId.value = item?.id || null
  const subject = item?.subject || subjectPresets.value[0]
  if (subjectPresets.value.includes(subject)) {
    subjectChoice.value = subject
    customSubject.value = ''
  } else {
    subjectChoice.value = CUSTOM_SUBJECT
    customSubject.value = subject
  }
  content.value = item?.content || ''
  const start = parseStamp(item?.startAt)
  startDate.value = start.date
  startTime.value = start.time
  const due = parseStamp(item?.dueAt)
  dueDate.value = due.date
  dueTime.value = due.time
  formError.value = ''
  templateOpen.value = false
  editorOpen.value = true
  if (!item) applySubjectTemplate(subjectChoice.value)
}

function closeEditor() {
  editorOpen.value = false
  templateOpen.value = false
  if (props.manageFloat) startFloatIdle()
}

function guardSubmitClick(event) {
  const button = event.target?.closest?.('button')
  if (button && button.type === 'submit' && !button.closest('.dialog-actions')) event.preventDefault()
}

function todayDate() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function addDays(dateStr, days) {
  const [year, month, day] = dateStr.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  date.setDate(date.getDate() + days)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function templateFor(subject) {
  return contentStore.content.homeworkTemplates?.[subject] || null
}

function applySubjectTemplate(subject) {
  if (!subject || subject === CUSTOM_SUBJECT || editingId.value || !editorOpen.value) return
  const template = templateFor(subject)
  if (!template) return
  const base = todayDate()
  startDate.value = base
  startTime.value = template.startTime || ''
  const days = Math.max(0, Number(template.dueOffsetDays) || 0)
  dueDate.value = addDays(base, days)
  dueTime.value = template.dueTime || ''
}

function showTemplateNotice(text) {
  templateNotice.value = text
  window.clearTimeout(templateNoticeTimer)
  templateNoticeTimer = window.setTimeout(() => { templateNotice.value = '' }, 1800)
}

function loadTemplate(subject) {
  const template = templateFor(subject)
  templateStartTime.value = template?.startTime || ''
  templateDueDays.value = template?.dueOffsetDays || 0
  templateDueTime.value = template?.dueTime || ''
}

function openTemplates() {
  clearFloatIdle()
  const subject = subjectPresets.value.includes(templateSubject.value) ? templateSubject.value : subjectPresets.value[0]
  templateSubject.value = subject
  loadTemplate(subject)
  templateNotice.value = ''
  templateOpen.value = true
}

function saveTemplate() {
  contentStore.saveHomeworkTemplate(templateSubject.value, {
    startTime: templateStartTime.value,
    dueOffsetDays: templateDueDays.value,
    dueTime: templateDueTime.value
  })
  showTemplateNotice('已保存')
}

function clearTemplate() {
  contentStore.clearHomeworkTemplate(templateSubject.value)
  templateStartTime.value = ''
  templateDueDays.value = 0
  templateDueTime.value = ''
  showTemplateNotice('已清空')
}

function addPreset() {
  const name = newPresetName.value.trim()
  if (!name) return
  if (!subjectPresets.value.includes(name)) {
    contentStore.setHomeworkSubjectPresets([...subjectPresets.value, name])
    templateSubject.value = name
    loadTemplate(name)
  }
  newPresetName.value = ''
}

function removePreset(subject) {
  if (subjectPresets.value.length <= 1) return
  contentStore.setHomeworkSubjectPresets(subjectPresets.value.filter(item => item !== subject))
  contentStore.clearHomeworkTemplate(subject)
}

function saveHomework() {
  if (!content.value.trim()) { formError.value = '请输入作业内容'; return }
  const hasStartDate = !!startDate.value
  const hasDueDate = !!dueDate.value
  const hasStartTime = !!startTime.value
  const hasDueTime = !!dueTime.value
  if (hasStartDate && !hasDueDate && !hasDueTime) { formError.value = '请补全截止日期'; return }
  if (hasDueDate && !hasStartDate && !hasStartTime) { formError.value = '请补全开始日期'; return }
  const today = todayDate()
  const startAt = buildStamp(startDate.value || (hasStartTime ? today : ''), startTime.value, '00:00')
  const dueAt = buildStamp(dueDate.value || (hasDueTime ? today : ''), dueTime.value, '23:59')
  if (startAt && dueAt && stampToMs(dueAt) < stampToMs(startAt)) {
    formError.value = '截止时间不能早于开始时间'
    return
  }
  const subjectName = subjectChoice.value === CUSTOM_SUBJECT ? customSubject.value.trim() : subjectChoice.value
  const payload = {
    subject: subjectName || '其他',
    content: content.value,
    startAt,
    dueAt
  }
  if (editingId.value) {
    const item = items.value.find(entry => entry.id === editingId.value)
    if (item) contentStore.updateHomework(item, payload)
  } else contentStore.addHomework(payload)
  closeEditor()
}

function cyclePosition() {
  settingsStore.update({ homeworkPosition: settingsStore.settings.homeworkPosition === 'left' ? 'right' : 'left' })
}

function adjustFont(amount) {
  const next = Math.max(10, Math.min(28, Number(settingsStore.settings.homeworkFontSize) + amount))
  settingsStore.update({ homeworkFontSize: next })
}

const drawing = inject('cytimeDrawing', ref(false))
const visible = ref(!document.hidden)
const updateVisibility = () => { visible.value = !document.hidden }
const cycle = ref(0)
const pageMs = computed(() => {
  const { homeworkPageInterval, homeworkCopySpeed, homeworkPageSpeed } = settingsStore.settings
  return homeworkPageMs(timedItems.value, homeworkPageInterval, homeworkCopySpeed, homeworkPageSpeed)
})
const canRotate = computed(() => visuallyActive.value && visible.value && !drawing.value &&
  !editorOpen.value && !historyOpen.value && pageCount.value > 1)

// A stable scalar key keeps the one-second status refresh from restarting the timer.
const pageKey = computed(() => JSON.stringify(timedItems.value.map(i => [i.id, i.subject, i.content])))
function startRotateTimer() {
  window.clearTimeout(rotateTimer)
  if (!canRotate.value || !pageMs.value) return
  cycle.value++
  rotateTimer = window.setTimeout(() => {
    if (canRotate.value) setPage(page.value + 1)
  }, pageMs.value)
}
watch([page, pageKey, pageMs, canRotate], startRotateTimer, { flush: 'post' })

let safeObserver = null
function observeSafeArea() {
  if (typeof ResizeObserver === 'undefined') return
  safeObserver?.disconnect()
  safeObserver = new ResizeObserver(() => scheduleMeasure())
  const dock = document.querySelector('.status-dock')
  const footer = document.querySelector('.clock-footer')
  if (dock) safeObserver.observe(dock)
  if (footer) safeObserver.observe(footer)
}

function syncVisualActivity() {
  window.clearInterval(nowTimer)
  window.clearTimeout(rotateTimer)
  if (!visuallyActive.value) {
    if (measureHandle) cancelAnimationFrame(measureHandle)
    measureHandle = 0
    activeAnim?.cancel()
    safeObserver?.disconnect()
    return
  }
  now.value = Date.now()
  nowTimer = window.setInterval(() => { now.value = Date.now() }, 1000)
  startRotateTimer()
  observeSafeArea()
  scheduleMeasure()
}

async function exportHomework() {
  const payload = {
    exportedAt: new Date().toISOString(),
    homework: items.value.map(item => ({
      subject: item.subject,
      content: item.content,
      startAt: item.startAt || '',
      dueAt: item.dueAt || '',
      completed: Boolean(item.completed),
      createdAt: item.createdAt
    }))
  }
  try {
    await chooseAndSaveFile(JSON.stringify(payload, null, 2), `cytime-homework-${new Date().toISOString().slice(0, 10)}.json`)
  } catch {}
}

function toggleHistorySelect(id) {
  if (selectedHistoryIds.value.includes(id)) selectedHistoryIds.value = selectedHistoryIds.value.filter(item => item !== id)
  else selectedHistoryIds.value = [...selectedHistoryIds.value, id]
}
function deleteSelectedHistory() {
  if (!selectedHistoryIds.value.length) return
  contentStore.removeHistoryItems(selectedHistoryIds.value)
  selectedHistoryIds.value = []
}
function restoreHistoryItem(item) {
  contentStore.restoreHomework(item)
  selectedHistoryIds.value = selectedHistoryIds.value.filter(id => id !== item.id)
}

onMounted(() => {
  document.addEventListener('visibilitychange', updateVisibility)
  contentStore.archivePastHomework()
  syncVisualActivity()
  window.addEventListener('resize', scheduleMeasure)
  if (props.manageFloat) {
    resetFloatIdle()
    window.addEventListener('pointerdown', resetFloatIdle, { capture: true, passive: true })
    window.addEventListener('keydown', resetFloatIdle, { capture: true })
  }
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', updateVisibility)
  window.clearTimeout(rotateTimer)
  window.clearInterval(nowTimer)
  window.clearTimeout(floatIdleTimer)
  window.clearTimeout(templateNoticeTimer)
  window.removeEventListener('resize', scheduleMeasure)
  window.removeEventListener('pointerdown', resetFloatIdle, { capture: true })
  window.removeEventListener('keydown', resetFloatIdle, { capture: true })
  if (safeObserver) safeObserver.disconnect()
  if (measureHandle) cancelAnimationFrame(measureHandle)
  measureHandle = 0
})

watch(visuallyActive, syncVisualActivity, { flush: 'post' })
watch(() => JSON.stringify(visibleItems.value.map(i => [i.id, i.subject, i.content, i.startAt, i.dueAt])), scheduleMeasure, { flush: 'post' })
watch(() => sortedItems.value.length, scheduleMeasure, { flush: 'post' })
watch([editorOpen, historyOpen], ([editing, hist], previous) => {
  if (!props.manageFloat) return
  const wasEditing = Boolean(previous && (previous[0] || previous[1]))
  if (editing || hist) {
    // Dialog open: never auto-close (slow typers need full time to finish).
    clearFloatIdle()
    return
  }
  if (wasEditing) startFloatIdle()
})
watch(() => [settingsStore.settings.homeworkWidth, settingsStore.settings.homeworkFontSize, settingsStore.settings.statusDockScale, settingsStore.settings.statusDockOffsetY, settingsStore.settings.homeworkPosition, settingsStore.settings.uiScale], () => {
  clearMeasuredHeights()
  scheduleMeasure()
}, { flush: 'post' })


watch(subjectChoice, subject => {
  applySubjectTemplate(subject)
})

watch(templateSubject, subject => {
  loadTemplate(subject)
})

watch(subjectPresets, list => {
  if (!list.includes(templateSubject.value)) {
    templateSubject.value = list[0]
    loadTemplate(list[0])
  }
  if (subjectChoice.value !== CUSTOM_SUBJECT && !list.includes(subjectChoice.value)) subjectChoice.value = list[0]
})
</script>

<template>
  <aside ref="panelRef" class="homework-panel" :class="[`homework-${settingsStore.settings.homeworkPosition}`, { 'homework-float': manageFloat }]" :style="{ '--homework-font-size': `${settingsStore.settings.homeworkFontSize}px` }" aria-label="作业板" @pointerdown="resetFloatIdle">
    <header class="homework-header">
      <div><span class="homework-kicker">课堂安排</span><h2>作业板</h2></div>
      <div class="homework-tools">
        <button type="button" class="micro-button icon-only" title="导出作业" aria-label="导出作业" @click="exportHomework"><FluentIcon icon="arrow-download-20-regular" :width="15" /></button>
        <button type="button" class="micro-button icon-only" title="布置历史" aria-label="查看布置历史" @click="historyOpen = true; selectedHistoryIds = []"><FluentIcon icon="history-20-regular" :width="15" /></button>
        <button v-if="!manageFloat && !compact" type="button" class="micro-button icon-only" title="切换位置" aria-label="切换作业板位置" @click="cyclePosition"><FluentIcon icon="arrow-swap-20-regular" :width="15" /></button>
        <button v-if="!manageFloat" type="button" class="micro-button icon-only" title="减小字号" aria-label="减小作业板字号" @click="adjustFont(-1)"><FluentIcon icon="font-decrease-20-regular" :width="15" /></button>
        <button v-if="!manageFloat" type="button" class="micro-button icon-only" title="增大字号" aria-label="增大作业板字号" @click="adjustFont(1)"><FluentIcon icon="font-increase-20-regular" :width="15" /></button>
        <button v-if="manageFloat" type="button" class="micro-button icon-only" title="关闭" aria-label="关闭悬浮作业板" @click="emit('close')"><FluentIcon icon="dismiss-20-regular" :width="15" /></button>
      </div>
    </header>
    <div ref="listRef" class="homework-list">
      <div v-for="item in visibleItems" :key="item.id" class="homework-item" :class="{ completed: item.completed }">
        <span>
          <span class="homework-item-title">
            <strong>{{ item.subject }}</strong>
            <span v-if="getItemStatus(item)" class="homework-badge" :class="`badge-${getItemStatus(item)}`">
              {{ getItemStatus(item) === 'ongoing' ? '进行中' : getItemStatus(item) === 'upcoming' ? '即将进行' : '已结束' }}
            </span>
            <small v-if="formatTimeRange(item.startAt, item.dueAt)" class="homework-time-badge">{{ formatTimeRange(item.startAt, item.dueAt) }}</small>
          </span>
          <span class="homework-content" :title="item.content">{{ item.content }}</span>
        </span>
        <div class="homework-item-actions">
          <button type="button" class="homework-action" title="编辑作业" :aria-label="`编辑${item.subject}作业`" @click="openEditor(item)"><FluentIcon icon="edit-20-regular" :width="15" /></button>
          <button type="button" class="homework-remove" title="删除作业" aria-label="删除作业" @click="contentStore.removeHomework(item, { toHistory: true, reason: 'manual' })">×</button>
        </div>
      </div>
      <p v-if="!items.length" class="homework-empty">还没有布置作业</p>
    </div>
    <div v-if="pageCount > 1" class="homework-pager">
      <div class="homework-pager-track" aria-hidden="true"><i v-if="canRotate" :key="cycle" :style="{ animationDuration: `${pageMs}ms` }"></i></div>
      <div class="homework-pager-controls">
        <button type="button" class="micro-button" aria-label="上一页" @click="setPage(page - 1)">‹</button>
        <span>{{ page }} / {{ pageCount }}</span>
        <button type="button" class="micro-button" aria-label="下一页" @click="setPage(page + 1)">›</button>
      </div>
    </div>
    <div class="homework-footer"><button type="button" class="homework-add-button" @click="openEditor()">布置作业</button></div>

    <Teleport v-if="editorOpen" to=".app-shell">
      <div class="focus-dialog-layer" @click.self="closeEditor">
        <div class="focus-dialog homework-dialog surface-panel">
          <div class="dialog-heading">
            <div><span class="eyebrow">{{ templateOpen ? 'TEMPLATES' : 'HOMEWORK' }}</span><h2>{{ templateOpen ? '作业模板' : editingId ? '编辑作业' : '布置作业' }}</h2></div>
            <div class="dialog-heading-tools">
              <button v-if="templateOpen" type="button" class="dialog-tool" title="返回布置作业" aria-label="返回布置作业" @click="templateOpen = false"><FluentIcon icon="arrow-left-20-regular" :width="17" /></button>
              <button v-else-if="!editingId" type="button" class="dialog-tool" title="作业模板" aria-label="管理作业模板" @click="openTemplates"><FluentIcon icon="book-template-20-regular" :width="17" /></button>
              <button type="button" class="dialog-close" aria-label="关闭作业编辑" @click="closeEditor"><FluentIcon icon="dismiss-20-regular" :width="18" /></button>
            </div>
          </div>
          <form v-if="!templateOpen" @submit.prevent="saveHomework" @click="guardSubmitClick">
            <div class="homework-form">
              <label class="dialog-label">科目<FluentSelect v-model="subjectChoice" :options="subjectOptions" /></label>
              <label v-if="subjectChoice === CUSTOM_SUBJECT" class="dialog-label">自定义科目<input v-model="customSubject" placeholder="例如：信息技术" /></label>
              <label class="dialog-label">作业内容<textarea v-model="content" rows="4" placeholder="例如：完成练习册第 12 页"></textarea></label>
              <div class="homework-time-grid">
                <!-- Reselecting a date emits ''. A time without its date would silently move to today. -->
                <div class="dialog-label">开始时间
                  <div class="homework-time-row">
                    <FluentCalendarDatePicker :model-value="startDate" @update:model-value="startDate = $event || startDate"
                      class="compact-date" label="作业开始日期" placeholder="日期" />
                    <FluentTimePicker v-model="startTime" placeholder="时间" />
                  </div>
                </div>
                <div class="dialog-label">截止时间
                  <div class="homework-time-row">
                    <FluentCalendarDatePicker :model-value="dueDate" @update:model-value="dueDate = $event || dueDate"
                      class="compact-date" label="作业截止日期" placeholder="日期" />
                    <FluentTimePicker v-model="dueTime" placeholder="时间" />
                  </div>
                </div>
              </div>
              <p class="homework-hint">只填时间时按今天计算。</p>
              <p v-if="formError" class="field-error">{{ formError }}</p>
            </div>
            <div class="dialog-actions"><button type="button" class="focus-control" @click="closeEditor">取消</button><button type="submit" class="focus-control primary">{{ editingId ? '保存' : '布置' }}</button></div>
          </form>
          <div v-else class="homework-template">
            <section class="homework-template-section">
              <h3>预设科目</h3>
              <p class="homework-hint">删除科目时会一并删除模板。</p>
              <div class="template-preset-list">
                <span v-for="subject in subjectPresets" :key="subject" class="template-preset">
                  {{ subject }}
                  <button type="button" :aria-label="`移除${subject}`" :disabled="subjectPresets.length <= 1" @click="removePreset(subject)">×</button>
                </span>
              </div>
              <div class="template-preset-add">
                <input v-model="newPresetName" placeholder="添加科目，例如：信息技术" @keydown.enter.prevent="addPreset" />
                <button type="button" class="micro-button micro-primary" @click="addPreset">添加</button>
              </div>
            </section>
            <section class="homework-template-section">
              <h3>科目模板</h3>
              <label class="dialog-label">科目<FluentSelect v-model="templateSubject" :options="presetOptions" /></label>
              <label class="dialog-label">开始时间<FluentTimePicker v-model="templateStartTime" placeholder="开始时间" /></label>
              <label class="dialog-label">截止时间
                <div class="homework-time-row">
                  <span class="template-days"><input v-model.number="templateDueDays" type="number" min="0" max="365" step="1" /><small>天后截止，0 为当天</small></span>
                  <FluentTimePicker v-model="templateDueTime" placeholder="截止时间" />
                </div>
              </label>
              <p class="homework-hint">新建作业时自动填入。</p>
              <div class="template-actions">
                <span class="template-notice">{{ templateNotice }}</span>
                <button type="button" class="micro-button" @click="clearTemplate">清空模板</button>
                <button type="button" class="micro-button micro-primary" @click="saveTemplate">保存模板</button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport v-if="historyOpen" to=".app-shell">
      <div class="focus-dialog-layer" @click.self="historyOpen = false">
        <div class="focus-dialog homework-history-dialog surface-panel">
          <div class="dialog-heading"><div><span class="eyebrow">HISTORY</span><h2>布置历史</h2></div><button type="button" class="dialog-close" aria-label="关闭历史" @click="historyOpen = false"><FluentIcon icon="dismiss-20-regular" :width="18" /></button></div>
          <div class="homework-history-content">
            <p v-if="!historyItems.length" class="homework-empty">暂无历史记录</p>
            <label v-for="item in historyItems" :key="item.id" class="homework-history-item" :class="{ selected: selectedHistoryIds.includes(item.id) }">
              <input type="checkbox" class="homework-history-check" :checked="selectedHistoryIds.includes(item.id)" @change="toggleHistorySelect(item.id)" />
              <span class="homework-history-body">
                <span class="homework-history-head">
                  <strong>{{ item.subject }}</strong>
                  <span class="homework-badge" :class="item.reason === 'auto' ? 'badge-auto' : 'badge-manual'">{{ item.reason === 'auto' ? '到期归档' : '手动移除' }}</span>
                  <small v-if="formatTimeRange(item.startAt, item.dueAt)" class="homework-time-badge">{{ formatTimeRange(item.startAt, item.dueAt) }}</small>
                </span>
                <span class="homework-content">{{ item.content }}</span>
              </span>
              <button type="button" class="micro-button homework-restore" @click.prevent.stop="restoreHistoryItem(item)">恢复</button>
            </label>
          </div>
          <div class="dialog-actions">
            <button type="button" class="focus-control" @click="historyOpen = false">关闭</button>
            <button v-if="selectedHistoryIds.length" type="button" class="focus-control danger-button" @click="deleteSelectedHistory">删除所选（{{ selectedHistoryIds.length }}）</button>
            <button v-if="historyItems.length && !selectedHistoryIds.length" type="button" class="focus-control danger-button" @click="contentStore.clearHomeworkHistory()">清空历史</button>
          </div>
        </div>
      </div>
    </Teleport>
  </aside>
</template>
