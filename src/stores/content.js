import { emptyChanges, validChanges, renameCleaning } from '../services/cleaningCalendar'
import { planMembers } from '../services/cleaningHandover'
import { reactive, watch } from 'vue'
import { defineStore } from 'pinia'
import { persistDesktopValue } from '../services/desktop'
import { createBatchedPersist } from '../services/persistence'
import { localDateStr, countOccurrences, isDateString, normalizeSlots, setStartupRotationPolicy } from '../services/duty'
import { validCleaningPlans } from '../services/cleaning'
import { sortMembersPinyin } from '../utils/dutyRoster'
import { countNewScheduleLessons, mergeSchedule, normalizeScheduleLesson } from '../services/schedule'
import { normalizeImportantDay, normalizeImportantDays } from '../services/importantDays'
import quoteData from '../data/quotes.jsonc'

const STORAGE_KEY = 'cytime.content.v1'

const { dailyQuotes, flameJourneyQuotes, quoteMetadata, universityMottos } = quoteData

const defaultDuty = () => ({
  members: [],
  cleaningPlans: [],
  cleaningSchool: true,
  cleaningName: '班级清洁',
  cleaningChanges: emptyChanges(),
  cleaningEnabled: true,
  rosters: [],
  schoolDays: [],
  activeDays: [],
  freezeUnstartedDays: false,
  rotationPolicyStart: localDateStr(),
  startupFreezeRules: {},
  overrides: {},
  anchors: {},
  skipWeekends: false,
  holidays: []
})

const defaultContent = {
  importantDays: [],
  quotes: [...dailyQuotes],
  quoteMetadata: { ...quoteMetadata },
  flameJourneyQuotes: [...flameJourneyQuotes],
  universityMottos: [...universityMottos],
  schedule: [],
  scheduleWeekOne: '',
  homework: [],
  homeworkHistory: [],
  homeworkSubjectPresets: ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '政治', '地理', '其他'],
  homeworkTemplates: {},
  notepad: '',
  duty: defaultDuty()
}

function normalizeDuty(saved) {
  const duty = { ...defaultDuty(), ...(saved && typeof saved === 'object' ? saved : {}) }
  if (!Array.isArray(duty.members)) duty.members = []
  if (!validCleaningPlans(duty.cleaningPlans)) duty.cleaningPlans = []
  if (!duty.cleaningPlans.length || !validChanges(duty.cleaningChanges)) duty.cleaningChanges = emptyChanges()
  if (typeof duty.cleaningName !== 'string' || !duty.cleaningName.trim()) duty.cleaningName = '班级清洁'
  if (!Array.isArray(duty.rosters)) duty.rosters = []
  if (!Array.isArray(duty.schoolDays)) duty.schoolDays = []
  if (!Array.isArray(duty.activeDays)) duty.activeDays = []
  duty.freezeUnstartedDays = duty.freezeUnstartedDays === true
  if (!isDateString(duty.rotationPolicyStart)) duty.rotationPolicyStart = localDateStr()
  if (!duty.startupFreezeRules || typeof duty.startupFreezeRules !== 'object' || Array.isArray(duty.startupFreezeRules)) duty.startupFreezeRules = {}
  if (typeof duty.startupFreezeRules[duty.rotationPolicyStart] !== 'boolean') duty.startupFreezeRules[duty.rotationPolicyStart] = duty.freezeUnstartedDays
  if (!duty.overrides || typeof duty.overrides !== 'object') duty.overrides = {}
  if (!duty.anchors || typeof duty.anchors !== 'object') duty.anchors = {}
  if (!Array.isArray(duty.holidays)) duty.holidays = []
  duty.schoolDays = [...new Set(duty.schoolDays)].filter(isDateString).sort()
  duty.activeDays = [...new Set(duty.activeDays)].filter(isDateString).sort()
  duty.holidays = [...new Set(duty.holidays)].filter(isDateString).sort()
  for (const roster of duty.rosters) {
    for (const chore of Array.isArray(roster?.chores) ? roster.chores : []) if (chore && typeof chore === 'object') chore.slots = normalizeSlots(chore.slots)
  }
  return duty
}

function normalizeSubjectPresets(saved) {
  const list = Array.isArray(saved)
    ? saved.map(item => String(item || '').trim()).filter(Boolean)
    : []
  if (!list.length) return [...defaultContent.homeworkSubjectPresets]
  return [...new Set(list)].slice(0, 24)
}

function normalizeHomeworkTemplates(saved) {
  if (!saved || typeof saved !== 'object') return {}
  const templates = {}
  for (const [subject, value] of Object.entries(saved)) {
    const key = String(subject || '').trim()
    if (!key || !value || typeof value !== 'object') continue
    templates[key] = {
      startTime: typeof value.startTime === 'string' ? value.startTime : '',
      dueOffsetDays: Math.max(0, Math.min(365, Math.round(Number(value.dueOffsetDays) || 0))),
      dueTime: typeof value.dueTime === 'string' ? value.dueTime : ''
    }
  }
  return templates
}

function readContent() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    const universityMottos = defaultContent.universityMottos
    return {
      importantDays: normalizeImportantDays(saved.importantDays),
      quotes: Array.isArray(saved.quotes) && saved.quotes.length ? saved.quotes : [...defaultContent.quotes],
      quoteMetadata: { ...defaultContent.quoteMetadata, ...(saved.quoteMetadata && typeof saved.quoteMetadata === 'object' ? saved.quoteMetadata : {}) },
      flameJourneyQuotes: Array.isArray(saved.flameJourneyQuotes) && saved.flameJourneyQuotes.length ? saved.flameJourneyQuotes : [...defaultContent.flameJourneyQuotes],
      universityMottos,
      schedule: Array.isArray(saved.schedule) ? saved.schedule : [],
      scheduleWeekOne: isDateString(saved.scheduleWeekOne) ? saved.scheduleWeekOne : '',
      homework: Array.isArray(saved.homework) ? saved.homework : [],
      homeworkHistory: Array.isArray(saved.homeworkHistory) ? saved.homeworkHistory : [],
      homeworkSubjectPresets: normalizeSubjectPresets(saved.homeworkSubjectPresets),
      homeworkTemplates: normalizeHomeworkTemplates(saved.homeworkTemplates),
      notepad: typeof saved.notepad === 'string' ? saved.notepad : '',
      duty: normalizeDuty(saved.duty)
    }
  } catch {
    return structuredClone(defaultContent)
  }
}

const id = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

export const useContentStore = defineStore('content', () => {
  const content = reactive(readContent())

  const persist = createBatchedPersist(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(content))
    persistDesktopValue(STORAGE_KEY, content).catch(() => {})
  })
  function addImportantDay(draft) {
    const day = normalizeImportantDay(draft)
    if (!day) return false
    content.importantDays.push({ id: id('day'), ...day })
    persist()
    return true
  }
  function updateImportantDay(id, draft) {
    const day = content.importantDays.find(item => item.id === id)
    const patch = normalizeImportantDay(draft)
    if (!day || !patch) return false
    Object.assign(day, patch)
    persist()
    return true
  }
  function removeImportantDay(id) {
    const index = content.importantDays.findIndex(day => day.id === id)
    if (index === -1) return false
    content.importantDays.splice(index, 1)
    persist()
    return true
  }
  function addQuote(value, metadata = {}) {
    const quote = String(typeof value === 'object' ? value?.text : value || '').trim()
    if (!quote || content.quotes.includes(quote)) return
    content.quotes.push(quote)
    if (metadata.author || metadata.work) content.quoteMetadata[quote] = { author: metadata.author || '', work: metadata.work || '' }
    persist()
  }
  function addQuotes(values) {
    values.filter(Boolean).forEach(value => {
      const quote = typeof value === 'object' ? String(value.text || '').trim() : String(value).trim()
      if (!quote || content.quotes.includes(quote)) return
      content.quotes.push(quote)
      if (value.author || value.work) content.quoteMetadata[quote] = { author: value.author || '', work: value.work || '' }
    })
    persist()
  }
  function removeQuote(quote) {
    if (content.quotes.length <= 1) return
    content.quotes = content.quotes.filter(item => item !== quote)
    delete content.quoteMetadata[quote]
    persist()
  }
  function removeQuotes(values) {
    const removing = new Set(values)
    const remaining = content.quotes.filter(item => !removing.has(item))
    if (!remaining.length) return
    content.quotes = remaining
    removing.forEach(value => delete content.quoteMetadata[value])
    persist()
  }
  function checkedLesson(draft, original) {
    const lesson = normalizeScheduleLesson(draft)
    const others = original ? content.schedule.filter(item => item.id !== original.id) : content.schedule
    if (!countNewScheduleLessons(others, [lesson])) throw new Error('这节课已在当天课表中')
    return lesson
  }
  function addLesson(draft) {
    content.schedule.push({ ...checkedLesson(draft), id: id('lesson') })
    persist()
  }
  function updateLesson(lesson, patch) {
    Object.assign(lesson, checkedLesson({ ...lesson, ...patch }, lesson))
    persist()
  }
  function removeLesson(lesson) {
    content.schedule = content.schedule.filter(item => item.id !== lesson.id)
    persist()
  }
  function importSchedule(lessons, replace = false) {
    const previous = content.schedule.length
    content.schedule = mergeSchedule(content.schedule, lessons, replace, () => id('lesson'))
    persist()
    return replace ? content.schedule.length : content.schedule.length - previous
  }
  function setScheduleWeekOne(date) {
    if (date !== '' && !isDateString(date)) return
    content.scheduleWeekOne = date
    persist()
  }
  function addHomework(item) {
    if (!item.content?.trim()) return
    content.homework.push({ id: id('homework'), subject: item.subject || '其他', content: item.content.trim(), startAt: item.startAt || '', dueAt: item.dueAt || '', completed: false, createdAt: Date.now() })
    persist()
  }
  function updateHomework(item, patch) {
    if (!patch.content?.trim()) return
    Object.assign(item, { subject: patch.subject || '其他', content: patch.content.trim(), startAt: patch.startAt ?? item.startAt ?? '', dueAt: patch.dueAt ?? item.dueAt ?? '' })
    persist()
  }
  function removeHomework(item, { toHistory = false, reason = 'manual' } = {}) {
    if (toHistory) addToHistory(item, reason)
    content.homework = content.homework.filter(entry => entry.id !== item.id)
    persist()
  }
  function addToHistory(item, reason = 'auto') {
    content.homeworkHistory.push({
      id: id('hw-hist'), subject: item.subject, content: item.content,
      startAt: item.startAt || '', dueAt: item.dueAt || '',
      completed: item.completed, createdAt: item.createdAt,
      removedAt: Date.now(), reason
    })
    persist()
  }
  function stampMs(value) {
    const [date = '', time = '00:00'] = String(value || '').split('T')
    const [y, mo, d] = date.split('-').map(Number)
    const [h = 0, mi = 0] = time.split(':').map(Number)
    if (!y || !mo || !d) return NaN
    return new Date(y, mo - 1, d, h, mi).getTime()
  }
  function archivePastHomework() {
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    const past = content.homework.filter(item => {
      if (!item.dueAt) return false
      const ms = stampMs(item.dueAt)
      return Number.isFinite(ms) && ms < todayStart.getTime()
    })
    if (!past.length) return
    past.forEach(item => addToHistory(item, 'auto'))
    const ids = new Set(past.map(e => e.id))
    content.homework = content.homework.filter(item => !ids.has(item.id))
    persist()
  }
  function clearHomeworkHistory() { content.homeworkHistory = []; persist() }
  function restoreHomework(historyItem) {
    if (!historyItem?.content?.trim()) return
    content.homework.push({
      id: id('homework'),
      subject: historyItem.subject || '其他',
      content: String(historyItem.content).trim(),
      startAt: historyItem.startAt || '',
      dueAt: historyItem.dueAt || '',
      completed: Boolean(historyItem.completed),
      createdAt: Date.now()
    })
    content.homeworkHistory = content.homeworkHistory.filter(entry => entry.id !== historyItem.id)
    persist()
  }
  function removeHistoryItems(ids) {
    const removing = new Set(ids)
    if (!removing.size) return
    content.homeworkHistory = content.homeworkHistory.filter(entry => !removing.has(entry.id))
    persist()
  }

  function recordSchoolDay(dateStr = localDateStr()) {
    if (!isDateString(dateStr)) return false
    let changed = false
    if (dateStr === localDateStr() && !content.duty.activeDays.includes(dateStr)) {
      content.duty.activeDays.push(dateStr)
      content.duty.activeDays.sort()
      changed = true
    }
    if (!content.duty.schoolDays.includes(dateStr)) {
      content.duty.schoolDays.push(dateStr)
      content.duty.schoolDays.sort()
      changed = true
    }
    if (changed) persist()
    return changed
  }
  function setFreezeUnstartedDays(enabled) {
    setStartupRotationPolicy(content.duty, enabled)
    persist()
  }
  let savingCleaningPlans = false
  async function saveCleaningPlans(cleaningPlans, newMembers = [], patch = {}) {
    if (savingCleaningPlans) throw new Error('正在保存上一份清洁名单，请稍后重试')
    savingCleaningPlans = true
    try {
      // Publish the new rotation only after the browser and desktop have accepted it.
      const members = content.duty.members.map(member => ({ ...member }))
      const known = new Map(members.map(m => [m.name, m]))
      for (const { name, gender, enName } of newMembers) {
        const current = known.get(name)
        if (current) {
          if (!current.gender && gender) current.gender = gender
          continue
        }
        const entry = { id: id('member'), name, gender: gender || '', enName: enName || '' }
        members.push(entry)
        known.set(name, entry)
      }
      const updated = { ...content, duty: { ...content.duty, ...patch, cleaningPlans, members: sortMembersPinyin(members) } }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated))
      try {
        await persistDesktopValue(STORAGE_KEY, updated)
      } catch (error) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(content))
        throw error
      }
      Object.assign(content.duty, patch, { cleaningPlans })
      if (newMembers.length) content.duty.members = updated.duty.members
      persist()
    } catch {
      throw new Error('清洁名单保存失败，原排班已保留。请检查设备存储后重试。')
    } finally {
      savingCleaningPlans = false
    }
  }
  function updateDuty(patch) {
    Object.assign(content.duty, patch)
    persist()
  }
  function sortMembers() {
    content.duty.members = sortMembersPinyin(content.duty.members)
  }
  function addMember(member) {
    const name = String(member?.name || '').trim()
    if (!name) return null
    const entry = {
      id: id('member'),
      name,
      enName: String(member.enName || '').trim(),
      gender: member.gender === 'female' ? 'female' : member.gender === 'male' ? 'male' : ''
    }
    content.duty.members.push(entry)
    sortMembers()
    persist()
    return entry
  }
  function updateMember(member, patch) {
    if (patch.name !== undefined) {
      const name = String(patch.name).trim() || member.name
      if (name !== member.name && content.duty.members.some(m => m.name === name)) throw new Error('姓名重复，请加学号区分')
      Object.assign(content.duty, renameCleaning(content.duty, member.name, name))
      member.name = name
    }
    if (patch.enName !== undefined) member.enName = String(patch.enName).trim()
    if (patch.gender !== undefined) member.gender = patch.gender
    sortMembers()
    persist()
  }
  function removeMember(member) {
    const plans = content.duty.cleaningPlans
    if (plans.some((p, i) => (!plans[i + 1] || plans[i + 1].start > localDateStr()) &&
        planMembers(p).some(m => m.name === member.name))) {
      throw new Error('此人仍参与清洁，请先在「名单与任务」取消参与并生成新计划，生效后再删除。')
    }
    content.duty.members = content.duty.members.filter(item => item.id !== member.id)
    content.duty.rosters.forEach(roster => {
      roster.memberIds = (roster.memberIds || []).filter(memberId => memberId !== member.id)
      ;(roster.chores || []).forEach(chore => { if (chore.queue) chore.queue = chore.queue.filter(memberId => memberId !== member.id) })
    })
    persist()
  }
  function importMembers(list) {
    let added = 0
    const existing = new Set(content.duty.members.map(member => member.name))
    for (const item of list || []) {
      const name = String(item?.name || '').trim()
      if (!name || existing.has(name)) continue
      existing.add(name)
      content.duty.members.push({
        id: id('member'),
        name,
        enName: String(item.enName || '').trim(),
        gender: item.gender === 'female' ? 'female' : item.gender === 'male' ? 'male' : ''
      })
      added++
    }
    if (added) sortMembers()
    persist()
    return added
  }
  function addRoster(name) {
    const roster = { id: id('roster'), name: String(name || '').trim() || '新名单', enabled: true, mode: 'auto', weekdays: [], memberIds: [], chores: [], offset: 0 }
    content.duty.rosters.push(roster)
    persist()
    return roster
  }
  function updateRoster(roster, patch) {
    Object.assign(roster, patch)
    persist()
  }
  function removeRoster(roster) {
    content.duty.rosters = content.duty.rosters.filter(item => item.id !== roster.id)
    Object.keys(content.duty.overrides).forEach(date => {
      if (content.duty.overrides[date]) delete content.duty.overrides[date][roster.id]
    })
    delete content.duty.anchors[roster.id]
    persist()
  }
  function addChore(roster, chore) {
    const entry = {
      id: id('chore'),
      name: String(chore?.name || '').trim() || '新任务',
      slots: normalizeSlots(chore?.slots),
      genderRule: ['no-female', 'no-male'].includes(chore?.genderRule) ? chore.genderRule : 'any',
      phase: Number(chore?.phase) || 0,
      noRepeat: chore?.noRepeat !== false,
      queue: Array.isArray(chore?.queue) ? [...chore.queue] : []
    }
    roster.chores.push(entry)
    persist()
    return entry
  }
  function updateChore(chore, patch) {
    Object.assign(chore, patch)
    if (patch.slots !== undefined) chore.slots = normalizeSlots(patch.slots)
    persist()
  }
  function removeChore(roster, chore) {
    roster.chores = roster.chores.filter(item => item.id !== chore.id)
    Object.keys(content.duty.overrides).forEach(date => {
      const byRoster = content.duty.overrides[date]
      if (byRoster?.[roster.id]) byRoster[roster.id] = byRoster[roster.id].filter(entry => entry.choreId !== chore.id)
    })
    persist()
  }
  function setOverride(dateStr, rosterId, entries) {
    if (!dateStr || !rosterId) return
    if (!content.duty.overrides[dateStr]) content.duty.overrides[dateStr] = {}
    content.duty.overrides[dateStr][rosterId] = entries
    persist()
  }
  function clearOverride(dateStr, rosterId) {
    const byRoster = content.duty.overrides[dateStr]
    if (!byRoster) return
    delete byRoster[rosterId]
    if (!Object.keys(byRoster).length) delete content.duty.overrides[dateStr]
    persist()
  }
  function setRosterOffset(roster, delta) {
    roster.offset = Number(roster.offset || 0) + delta
    persist()
  }
  function setRosterAnchor(roster, dateStr, index) {
    if (!dateStr) return
    if (!content.duty.anchors[roster.id]) content.duty.anchors[roster.id] = {}
    content.duty.anchors[roster.id][dateStr] = Math.max(0, Number(index) || 0)
    persist()
  }
  function clearRosterAnchor(roster, dateStr) {
    const byRoster = content.duty.anchors[roster.id]
    if (!byRoster) return
    delete byRoster[dateStr]
    if (!Object.keys(byRoster).length) delete content.duty.anchors[roster.id]
    persist()
  }
  function setHomeworkSubjectPresets(subjects) {
    const list = [...new Set((subjects || []).map(item => String(item || '').trim()).filter(Boolean))].slice(0, 24)
    content.homeworkSubjectPresets = list.length ? list : ['其他']
    persist()
  }
  function saveHomeworkTemplate(subject, template) {
    const key = String(subject || '').trim()
    if (!key) return
    content.homeworkTemplates[key] = {
      startTime: String(template?.startTime || ''),
      dueOffsetDays: Math.max(0, Math.min(365, Math.round(Number(template?.dueOffsetDays) || 0))),
      dueTime: String(template?.dueTime || '')
    }
    persist()
  }
  function clearHomeworkTemplate(subject) {
    const key = String(subject || '').trim()
    if (!key || !(key in content.homeworkTemplates)) return
    delete content.homeworkTemplates[key]
    persist()
  }
  function updateNotepad(text) {
    content.notepad = String(text || '')
    persist()
  }
  function reanchorRoster(roster) {
    const count = countOccurrences(content.duty, roster, localDateStr())
    roster.offset = 1 - count
    persist()
  }

  watch(content, persist, { deep: true })
  return { content, addImportantDay, updateImportantDay, removeImportantDay, addQuote, addQuotes, removeQuote, removeQuotes, addLesson, updateLesson, removeLesson, importSchedule, setScheduleWeekOne, addHomework, updateHomework, removeHomework, archivePastHomework, clearHomeworkHistory, restoreHomework, removeHistoryItems, recordSchoolDay, setFreezeUnstartedDays, updateDuty, saveCleaningPlans, addMember, updateMember, removeMember, importMembers, addRoster, updateRoster, removeRoster, addChore, updateChore, removeChore, setOverride, clearOverride, setRosterOffset, reanchorRoster, setRosterAnchor, clearRosterAnchor, setHomeworkSubjectPresets, saveHomeworkTemplate, clearHomeworkTemplate, updateNotepad }
})
