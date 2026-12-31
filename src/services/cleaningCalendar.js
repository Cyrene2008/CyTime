// A single roster adapter for the board, day editor, statistics and CSV.
// Imported versions are immutable. Day edits are a separate, sparse overlay.
// Only an explicit restart snapshots the edited history into the rotation.
import { cleaningPlanOn, cleaningSections, nextCleaningDate } from './cleaning.js'
import { defaultRules, sectionInfo } from './cleaningRules.js'
import { matchSlots, planMembers } from './cleaningHandover.js'
import { dateAdd, isDateString, localDateStr, weekdayIndex } from '../utils/dutyDate.js'

export const cleaningId = 'cytime-cleaning'
export const emptyChanges = () => ({ edits: {}, events: [], runs: [] })
const unique = a => [...new Set(a)]
const days = date => Math.round(Date.parse(date) / 86400000)
const clone = data => JSON.parse(JSON.stringify(data))
const nonempty = s => typeof s === 'string' && !!s.trim()
const list = a => Array.isArray(a) && a.every(nonempty) && unique(a).length === a.length
const object = a => a && typeof a === 'object' && !Array.isArray(a)
const key = (time, job) => JSON.stringify([time, job])
const validEdits = edits => object(edits) && Object.entries(edits).every(([date, lines]) =>
  isDateString(date) && Array.isArray(lines) && lines.every(l => nonempty(l?.choreId) &&
    nonempty(l.name) && list(l.names) && typeof l.extra === 'boolean') &&
    unique(lines.map(l => l.choreId)).length === lines.length)

export function validChanges(value) {
  if (!validEdits(value?.edits) || !Array.isArray(value.events) || !Array.isArray(value.runs)) return false
  if (value.manualFrom !== undefined && !isDateString(value.manualFrom)) return false
  if (value.undo && (!isDateString(value.undo.after) ||
      !validChanges({ ...emptyChanges(), runs: value.undo.runs }))) return false
  return value.events.every(e => isDateString(e?.from) && (e.pins === undefined || validEdits(e.pins)) && list(e.names) && e.names.length &&
    (e.kind === 'leave' ? isDateString(e.to) && e.to >= e.from :
      e.kind === 'credit' && Number.isInteger(e.count) && e.count >= 1 && e.count <= 99)) &&
    value.runs.every((r, i) => isDateString(r?.after) && (!i || value.runs[i - 1].after < r.after) &&
      validEdits(r.pins) && Array.isArray(r.seed) && r.seed.every(x =>
        nonempty(x?.name) && Number.isSafeInteger(x.total) && x.total >= 0 && isDateString(x.last) && x.last <= r.after))
}

export function cleaningRoster(duty) {
  return { id: cleaningId, name: duty.cleaningName?.trim() || '班级清洁', mode: 'cleaning',
    enabled: duty.cleaningEnabled !== false }
}

export function formatDutyDate(date) {
  const [, month, day] = date.split('-').map(Number)
  return month + '月' + day + '日 周' + '日一二三四五六'[weekdayIndex(date)]
}

function rawLines(plans, date) {
  const plan = cleaningPlanOn(plans, date)
  const sections = cleaningSections(plans, date)
  const rules = plan?.rules || defaultRules
  const multi = sections.length > 1
  return sections.flatMap(({ roster, lines }) => {
    const rule = plan && rules.find(r => sectionInfo(r).id === roster.id)
    const time = rule?.time || roster.id.slice('imported-'.length)
    return lines.map((l, i) => ({
      choreId: key(time, l.name), job: l.name, time,
      name: multi && time ? time + ' · ' + l.name : l.name,
      gender: rule?.jobs[i].gender || 'any', slots: l.names.length,
      names: l.names, extra: false, overridden: false
    }))
  })
}

function withEdits(lines, entries = []) {
  if (!entries.length) return lines
  const result = [...lines]
  for (const entry of entries) {
    const i = result.findIndex(l => l.choreId === entry.choreId)
    if (i < 0) result.push({ ...entry, slots: 0, extra: true, gender: 'any', overridden: true })
    else result[i] = { ...result[i], names: entry.names, overridden: true }
  }
  return result
}

function record(work, name, date) {
  const last = work.get(name)
  work.set(name, { name, total: (last?.total || 0) + 1, last: date })
}

function eligible(person, line) {
  return line.gender === 'any' || person.gender === line.gender
}

function onLeave(events, name, date) {
  return events.some(e => e.kind === 'leave' && e.from <= date && date <= e.to && e.names.includes(name))
}

// A credit pays for an assignment that would otherwise be made. The projected
// balance is computed from dates, never decremented by reading or refreshing.
function assignDay({ date, lines, pool, work, events, credits, rest, pins, reroll, future }) {
  const reserved = new Set()
  const locked = new Set((pins[date] || []).map(l => l.choreId))
  const requests = []
  // With a seven-day rest rule each person can fill at most one position
  // in this whole window. Consider the later restricted jobs before choosing
  // today's unrestricted replacements. Only today's matches are committed.
  function add(day, jobs) {
    const fixed = pins[day] || []
    for (const l of fixed) for (const n of l.names) reserved.add(n)
    for (const line of jobs) {
      if (fixed.some(l => l.choreId === line.choreId)) continue
      for (const preferred of line.names) requests.push({ line, preferred, day, ordinal: days(day) })
    }
  }
  add(date, lines)
  const now = requests.length
  const last = n => work.has(n) ? days(work.get(n).last) : -Infinity
  const count = n => work.get(n)?.total || 0
  // A waived turn also starts the rest period, so that person cannot fill
  // another job in this window. Only consider events already in force.
  const pending = new Set([...credits].filter(([, balance]) => balance > 0).map(([n]) => n))
  if (!reroll && !pending.size && !locked.size && !reserved.size &&
      requests.every(({ preferred: n, ordinal }) => !onLeave(events, n, date) && ordinal - last(n) > rest) &&
      !future.some(([d]) => pins[d]?.length)) return { result: lines, waived: [] }
  for (const [d, jobs] of future) add(d, jobs)
  const rank = new Map([...pool].sort((a, b) =>
    count(a.name) - count(b.name) || last(a.name) - last(b.name)
  ).map((m, i) => [m.name, i]))
  const constrained = new Set(requests.map(q => q.line.gender).filter(g => g !== 'any'))
  // When just one substitute remains in a restricted group, keep that
  // person available before spending them on an open job. The preference
  // cannot outweigh two turns of accumulated work.
  const scarce = new Set([...constrained].filter(g => pending.size && rest &&
    pool.filter(p => p.gender === g && !pending.has(p.name)).length <=
      requests.filter(q => q.line.gender === g).length + 1))
  const weight = (pool.length + 1) * (requests.length + 1)
  const totals = pool.map(p => count(p.name))
  const minCount = Math.min(...totals)
  const fairnessScale = 2 * (2 + Math.max(...totals) - minCount)
  function matches(blockCredits) {
    const costs = requests.map(({ line, preferred, day, ordinal }) => pool.map(person => {
      const n = person.name
      if (reserved.has(n) || !eligible(person, line) || onLeave(events, n, day) ||
          ordinal - last(n) <= rest || (blockCredits && pending.has(n))) return Infinity
      const change = !reroll && preferred !== n ? weight : 0
      // Outside the one-person reserve, break ties by eligibility,
      // then by the date of the last assignment.
      const open = line.gender === 'any'
      const reserve = open && constrained.has(person.gender) ? pool.length : 0
      const buffer = open && scarce.has(person.gender) ? 1 : 0
      const fair = (count(n) - minCount + buffer) * (2 * pool.length + 1) + reserve + rank.get(n)
      return change + (day === date ? fair / fairnessScale : 0)
    }))
    // First maximise coverage, then protect immediate and restricted jobs.
    const missing = 8 * weight * (requests.length + 1)
    const choice = matchSlots(costs) || matchSlots(costs.map((row, i) =>
      [...row, ...requests.map((_, j) => i !== j ? Infinity : missing +
        (i < now ? 3 * weight : 0) + (requests[i].line.gender === 'any' ? 0 : 2 * weight))]))
    return choice.slice(0, now).map(i => pool[i]?.name)
  }
  const original = matches(false)
  const waived = original.filter(n => n && credits.get(n) > 0)
  const picks = pending.size ? matches(true) : original
  for (const name of waived) {
    credits.set(name, credits.get(name) - 1)
    record(work, name, date)
  }
  let pos = 0
  const result = lines.map(line => {
    if (locked.has(line.choreId)) return line
    const names = picks.slice(pos, pos + line.slots).filter(Boolean)
    pos += line.slots
    return { ...line, names }
  })
  return { result, waived }
}

export function createCleaningCalendar(duty, today = localDateStr()) {
  const plans = duty.cleaningPlans || []
  const state = duty.cleaningChanges || emptyChanges()
  const { edits, events, runs } = state
  const first = plans[0]?.history?.[0]?.date || plans[0]?.start
  const roster = cleaningRoster(duty)
  const holidays = new Set(duty.holidays)
  const present = new Set(duty.schoolDays)
  const active = new Set(duty.activeDays)
  // Read reactive policy switches once per calendar, even if the cached
  // result was populated by a different view before a setting changed.
  const syncSchool = duty.cleaningSchool
  const weekends = duty.skipWeekends
  const policyStart = duty.rotationPolicyStart
  const freeze = duty.freezeUnstartedDays
  const policies = Object.entries(duty.startupFreezeRules || {}).sort(([a], [b]) => a.localeCompare(b))
  const special = Object.keys(edits).filter(d => edits[d].length).sort()
  const byName = new Map((duty.members || []).map(m => [m.name, m]))
  const pools = new Map()
  function pool(date) {
    const plan = cleaningPlanOn(plans, date) || plans[0]
    if (!plan) return []
    if (!pools.has(plan)) pools.set(plan, planMembers(plan))
    return pools.get(plan)
  }
  function participants(date) {
    const candidates = new Map(pool(date).map(m => [m.name, m]))
    const people = []
    for (const n of byName.keys()) if (candidates.has(n)) {
      people.push(candidates.get(n))
      candidates.delete(n)
    }
    return [...people, ...candidates.values()]
  }
  function skipped(date) {
    if (!syncSchool || date < plans[0]?.start) return false
    if (holidays.has(date) || (weekends && [0, 6].includes(weekdayIndex(date)))) return true
    if (date > today || !policyStart || date < policyStart) return false
    const policy = policies.filter(([d]) => d <= date).at(-1)?.[1] ?? freeze
    return policy && (!active.has(date) || !present.has(date))
  }
  function next(from, direction) {
    if (!isDateString(from) || ![1, -1].includes(direction)) return null
    const fixed = direction > 0 ? special.find(d => d > from) : special.filter(d => d < from).at(-1)
    let cursor = from
    while (cursor) {
      const plan = cleaningPlanOn(plans, cursor)
      if (plan && syncSchool && weekends &&
          !(plan.rules || defaultRules).some(rule => rule.days.some(d => d > 0 && d < 6))) {
        if (direction === 1) {
          const later = plans.find(p => p.start > cursor)
          if (!later) return fixed || null
          cursor = dateAdd(later.start, -1)
        } else cursor = plan.start
      }
      cursor = nextCleaningDate(plans, cursor, direction)
      if (!cursor || (fixed && (direction === 1 ? fixed <= cursor : fixed >= cursor))) return fixed || null
      if (!skipped(cursor)) return cursor
    }
    return fixed || null
  }
  const raw = new Map()
  function base(date) {
    if (!raw.has(date)) raw.set(date, skipped(date) ? [] : rawLines(plans, date))
    return raw.get(date)
  }
  const generated = new Map()
  const restarts = new Map(runs.map(r => [dateAdd(r.after, 1), r]))
  const eventPins = new Map(events.filter(e => e.pins).map(e => [e.from, e.pins]))
  let pins = {}
  const starts = [...events.map(e => e.from), ...restarts.keys()].filter(Boolean).sort()
  let cursor = first && starts.length ? (starts[0] > first ? starts[0] : first) : null
  let run
  let work = new Map()
  const credits = new Map()
  const grants = events.filter(e => e.kind === 'credit').sort((a,b) => a.from.localeCompare(b.from))
  let grant = 0
  function generate(until) {
    while (cursor && cursor <= until) {
      const date = cursor
      cursor = dateAdd(date, 1)
      while (grant < grants.length && grants[grant].from <= date) {
        const e = grants[grant++]
        for (const n of e.names) credits.set(n, (credits.get(n) || 0) + e.count)
      }
      const plan = cleaningPlanOn(plans, date)
      const restart = restarts.get(date)
      if (restart) {
        run = restart
        pins = restart.pins
        work = new Map(run.seed.map(x => [x.name, x]))
      } else if (!generated.size) {
        for (let i = 6; i > 0; i--) {
          const before = dateAdd(date, -i)
          for (const l of base(before)) for (const n of l.names) record(work, n, before)
        }
      }
      if (plan && run && plan.start > dateAdd(run.after, 1)) run = null
      const lines = base(date)
      let result = lines
      let restored
      let waived = []
      // A newer restart is the authoritative snapshot of the explicit jobs.
      if (!restart && eventPins.has(date)) pins = eventPins.get(date)
      if (plan && lines.length && !(state.manualFrom && date >= state.manualFrom)) {
        const rest = plan.restDays ?? 6
        const future = []
        for (let i = 1; i <= rest; i++) {
          const d = dateAdd(date, i)
          if (!d || cleaningPlanOn(plans, d) !== plan || (state.manualFrom && d >= state.manualFrom)) break
          future.push([d, base(d)])
        }
        const activeEvents = events.filter(e => e.kind === 'leave' && e.from <= date && e.to >= date)
        const input = { date, lines, pool: pool(date), work, events: activeEvents, credits, rest, pins, reroll: !!run, future }
        // Removing a pinned line must restore the work it would have received,
        // even when another line took its original person after the restart.
        // Keep that local correction out of the published rotation seed.
        if (pins[date]?.some(l => !edits[date]?.some(x => x.choreId === l.choreId))) {
          restored = assignDay({ ...input, work: new Map(work), credits: new Map(credits), pins: { ...pins, [date]: edits[date] } })
        }
        ;({ result, waived } = assignDay(input))
      }
      if (state.manualFrom && date >= state.manualFrom) result = lines.map(l => ({ ...l, names: [] }))
      generated.set(date, restored || { result, waived })
      for (const l of withEdits(result, pins[date])) for (const n of l.names) record(work, n, date)
    }
  }
  function day(date) {
    if (!isDateString(date) || !first) return { date, lines: [], waived: [] }
    generate(date)
    const data = generated.get(date)
    const isManual = state.manualFrom && date >= state.manualFrom
    const rows = data?.result || (isManual ? base(date).map(l => ({ ...l, names: [] })) : base(date))
    // Switching back from manual mode may expose a generated assignment for
    // someone just pinned to another job. Keep the pin and show the vacancy.
    const assigned = new Set((edits[date] || []).flatMap(l => l.names))
    const lines = withEdits(rows, edits[date]).map(l => {
      const line = l.overridden || !assigned.size ? l : { ...l, names: l.names.filter(n => !assigned.has(n)) }
      return {
        ...line, memberIds: line.names.map(n => byName.get(n)?.id ?? 'cleaning-name:' + n),
        missing: Math.max(0, line.slots - line.names.length)
      }
    })
    return { date, lines, waived: data?.waived || [], overridden: !!edits[date]?.length, manual: !!isManual }
  }
  function rows(from, limit = 14, end = '9999-12-31') {
    const result = []
    if (!first || !isDateString(from) || from > end) return result
    let date = day(from).lines.length ? from : next(from, 1)
    while (date && result.length < limit && date <= end) {
      result.push(day(date))
      date = next(date, 1)
    }
    return result
  }
  return { day, next, rows, pool: participants, first, roster, skipped }
}

export function updateDay(duty, date, entry, remove = false) {
  if (!isDateString(date)) throw new Error('请先选择有效日期')
  const state = duty.cleaningChanges || emptyChanges()
  const edits = { ...state.edits }
  const lines = (edits[date] || []).filter(l => l.choreId !== entry?.choreId)
  if (entry && !remove) {
    const { choreId, name, names, extra } = entry
    if (!nonempty(choreId) || !nonempty(name) || !list(names)) throw new Error('请核对岗位和姓名')
    lines.push({ choreId, name, names: [...names], extra: !!extra })
  }
  if (entry && lines.length) edits[date] = lines
  else delete edits[date]
  return { ...state, edits }
}

// Replacing a single place is one click. Multi-person jobs allow a partial
// assignment, but never silently discard someone when the group is full.
export function togglePerson(duty, calendar, date, line, name) {
  let names = [...line.names]
  if (names.includes(name)) names = names.filter(n => n !== name)
  else {
    const person = calendar.pool(date).find(m => m.name === name)
    if (!person || !eligible(person, line)) throw new Error('该同学不在此岗位的参与范围内')
    if (onLeave(duty.cleaningChanges?.events || [], name, date)) throw new Error(name + ' 当天请假，请先更改请假记录')
    if (calendar.day(date).waived.includes(name)) throw new Error(name + ' 本次免值，请先调整免值记录')
    if (calendar.day(date).lines.some(l => l.choreId !== line.choreId && l.names.includes(name))) {
      throw new Error(name + ' 当天已有其他岗位，请先取消原安排')
    }
    if (line.slots === 1) names = [name]
    else if (line.slots && names.length >= line.slots) throw new Error('人数已满，请先点选要替换的同学')
    else names.push(name)
  }
  return updateDay(duty, date, { ...line, names })
}

export function newEvent(duty, input) {
  const state = duty.cleaningChanges || emptyChanges()
  const plan = cleaningPlanOn(duty.cleaningPlans, input.from)
  const members = new Set(planMembers(plan).map(m => m.name))
  if (!plan || input.names?.some(n => !members.has(n))) throw new Error('请核对开始日期及本期参与人员')
  const event = { ...input, names: unique(input.names || []) }
  event.pins = clone(Object.fromEntries(Object.entries(state.edits).filter(([date]) => date >= input.from)))
  if (!event.names.length) throw new Error('请点选至少一名同学')
  const next = { ...state, events: [...state.events, event] }
  if (!validChanges(next)) throw new Error('请核对日期，免值次数须为 1 至 99 的整数')
  if (state.events.some(e => e.from === event.from && e.kind === event.kind &&
      e.names.some(n => event.names.includes(n)))) throw new Error('同一人同一天已登记，请先撤销重复记录')
  if (event.kind === 'leave') {
    for (const [date, lines] of Object.entries(state.edits)) {
      if (event.from <= date && date <= event.to && lines.some(l => l.names.some(n => event.names.includes(n)))) {
        throw new Error(date + ' 有手动指定，请先修改当天的安排')
      }
    }
  }
  return next
}

export function restartAfter(duty, calendar, after) {
  const state = duty.cleaningChanges || emptyChanges()
  const first = duty.cleaningPlans[0]?.start
  if (after < first && after >= calendar.first) after = dateAdd(first, -1)
  const plan = cleaningPlanOn(duty.cleaningPlans, after) || (dateAdd(after, 1) === first ? duty.cleaningPlans[0] : null)
  const from = dateAdd(after, 1)
  if (!from || !plan || cleaningPlanOn(duty.cleaningPlans, from) !== plan)
    throw new Error('次日属于其他计划，请在当前计划内选择日期')
  if (state.manualFrom && from >= state.manualFrom) throw new Error('请先启用自主排班')
  const work = new Map()
  for (const row of calendar.rows(calendar.first, Infinity, after)) {
    for (const line of row.lines) for (const n of line.names) record(work, n, row.date)
    for (const n of row.waived) record(work, n, row.date)
  }
  const pins = Object.fromEntries(Object.entries(state.edits).filter(([d]) => d > after && cleaningPlanOn(duty.cleaningPlans, d) === plan))
  const runs = state.runs.filter(r => r.after < after || cleaningPlanOn(duty.cleaningPlans, dateAdd(r.after, 1)) !== plan)
  runs.push({ after, seed: [...work.values()], pins: clone(pins) })
  runs.sort((a,b) => a.after.localeCompare(b.after))
  return { ...state, runs, undo: { after, runs: state.runs } }
}

export function undoRestart(state) {
  if (!state.undo) return state
  const { undo, ...rest } = state
  return { ...rest, runs: undo.runs }
}

export function scheduleDiff(duty, next, from, limit = 14) {
  const before = createCleaningCalendar(duty)
  const after = createCleaningCalendar({ ...duty, cleaningChanges: next })
  const rows = after.rows(from, limit)
  const changes = []
  let missing = 0
  for (const row of rows) {
    const old = before.day(row.date)
    for (const l of row.lines) {
      missing += l.missing
      const prev = old.lines.find(x => x.choreId === l.choreId)?.names || []
      if (JSON.stringify(prev) !== JSON.stringify(l.names)) {
        changes.push({ date: row.date, name: l.name, before: prev.join('、') || '待指定', after: l.names.join('、') || '待指定' })
      }
    }
  }
  return { changes, missing, count: rows.length }
}

// Older plans identify people by unique display name. Rename every snapshot
// together, including queued jobs, so a spelling correction cannot split totals.
export function renameCleaning(duty, oldName, name) {
  if (!duty.cleaningPlans?.length || !name || name === oldName) return {}
  const map = n => n === oldName ? name : n
  function renameEdits(edits) {
    for (const rows of Object.values(edits)) for (const row of rows) row.names = row.names.map(map)
  }
  const plans = clone(duty.cleaningPlans)
  for (const plan of plans) {
    for (const group of ['male', 'female', 'unknown', 'order']) if (plan[group]) plan[group] = plan[group].map(map)
    if (plan.weeks) plan.weeks = plan.weeks.map(w => w.map(map))
    for (const row of plan.history || []) row.names = row.names.map(map)
    const all = planMembers(plan).map(p => p.name)
    if (unique(all).length < all.length) throw new Error('清洁名单中已存在这个姓名')
  }
  const changes = clone(duty.cleaningChanges || emptyChanges())
  renameEdits(changes.edits)
  for (const e of changes.events) {
    e.names = e.names.map(map)
    if (e.pins) renameEdits(e.pins)
  }
  for (const r of [...changes.runs, ...(changes.undo?.runs || [])]) {
    renameEdits(r.pins)
    for (const x of r.seed) x.name = map(x.name)
  }
  if (!validChanges(changes)) throw new Error('改名后会与已有指定或免值记录重名')
  return { cleaningPlans: plans, cleaningChanges: changes }
}

export function cleaningStats(calendar, from, to) {
  const totals = new Map()
  for (const row of calendar.rows(from, Infinity, to)) {
    for (const line of row.lines) for (const name of line.names) {
      if (!totals.has(name)) totals.set(name, { member: { name, id: name }, total: 0, chores: Object.create(null) })
      const item = totals.get(name)
      item.total++
      item.chores[line.name] = (item.chores[line.name] || 0) + 1
    }
  }
  return [...totals.values()].sort((a, b) => b.total - a.total)
}

// Refuse a new plan that would silently strand an existing manual placement.
export function validatePins(duty, start) {
  const cal = createCleaningCalendar(duty)
  for (const [date, lines] of Object.entries(duty.cleaningChanges?.edits || {})) {
    if (date < start) continue
    const jobs = rawLines(duty.cleaningPlans, date)
    const assigned = withEdits(jobs, lines).flatMap(l => l.names)
    if (unique(assigned).length !== assigned.length) throw new Error(date + ' 的手动指定与新排班重复，请先调整当日人员。')
    for (const l of lines) {
      const role = jobs.find(j => j.choreId === l.choreId)
      if (!l.extra && (!role || l.names.length > role.slots) ||
          l.names.some(n => !cal.pool(date).some(m => m.name === n && (!role || eligible(m, role))))) {
        throw new Error(date + ' 的指定「' + l.name + '」与新规则冲突，请先修改该日或调整接续日期。')
      }
    }
  }
}
