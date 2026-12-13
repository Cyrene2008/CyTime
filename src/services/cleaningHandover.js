import { dateAdd, isDateString, weekdayIndex } from '../utils/dutyDate.js'
import { checkRules, periods, sectionInfo, weekOrder, weeklyDemand } from './cleaningRules.js'

const groups = ['male', 'female', 'unknown']
const validName = name => typeof name === 'string' && name.length && name.trim() === name
const byTime = (a, b) => periods.indexOf(a.time) - periods.indexOf(b.time)
const dayIndex = (start, day) => Math.round((Date.parse(day) - Date.parse(start)) / 86400000)

export function planMembers(plan) {
  return groups.flatMap(gender => (plan?.[gender] || []).map(name => ({ name, gender: gender === 'unknown' ? '' : gender })))
}

// The supplied roster is authoritative. Never add a misspelling as another pupil.
export function tableMembers(entries, roster = []) {
  const members = new Map()
  for (const person of roster) {
    if (members.has(person.name)) throw new Error(`「${person.name}」重名，请用学号区分`)
    members.set(person.name, { name: person.name, gender: person.gender || '' })
  }
  for (const { name, gender } of entries) {
    if (!members.has(name)) {
      if (roster.length) throw new Error(`排班表中的「${name}」不在名单中，请核对姓名或学号`)
      members.set(name, { name, gender: '' })
    }
    const person = members.get(name)
    if (gender && person.gender && gender !== person.gender) throw new Error(`「${name}」的性别记录不一致，请核对`)
    if (gender) person.gender = gender
  }
  return [...members.values()]
}

// Rectangular Hungarian assignment. Infinite edges are forbidden, including
// conflicts with the previous six days. A greedy choice can strand a later job.
export function matchSlots(costs) {
  const n = costs.length
  if (!n) return []
  const m = costs[0].length
  if (n > m) return null
  const u = new Float64Array(n + 1)
  const v = new Float64Array(m + 1)
  const owner = new Int32Array(m + 1)
  const prev = new Int32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    owner[0] = i
    let col = 0
    const min = new Float64Array(m + 1).fill(Infinity)
    const seen = new Uint8Array(m + 1)
    do {
      seen[col] = 1
      const row = owner[col]
      let delta = Infinity
      let next = 0
      for (let j = 1; j <= m; j++) {
        if (seen[j]) continue
        const cost = costs[row - 1][j - 1] - u[row] - v[j]
        if (cost < min[j]) { min[j] = cost; prev[j] = col }
        if (min[j] < delta) { delta = min[j]; next = j }
      }
      if (!Number.isFinite(delta)) return null
      for (let j = 0; j <= m; j++) {
        if (seen[j]) { u[owner[j]] += delta; v[j] -= delta }
        else min[j] -= delta
      }
      col = next
    } while (owner[col])
    do {
      const from = prev[col]
      owner[col] = owner[from]
      col = from
    } while (col !== 0)
  }
  const result = Array(n)
  for (let j = 1; j <= m; j++) if (owner[j]) result[owner[j] - 1] = j - 1
  return result
}

function weekSlots(plan) {
  const slots = []
  for (let day = 0; day < 7; day++) {
    const weekday = (weekdayIndex(plan.start) + day) % 7
    for (const rule of plan.rules.filter(r => r.days.includes(weekday)).sort(byTime)) {
      for (const job of rule.jobs) {
        for (let k = 0; k < job.count; k++) slots.push({ day, rule, job })
      }
    }
  }
  return slots
}

function preference(line, slot) {
  return line.job === slot.job.name && (!line.time || line.time === slot.rule.time)
}

function countWork(work, name, date) {
  const previous = work.get(name)
  work.set(name, { total: (previous?.total || 0) + 1, last: date > (previous?.last || '') ? date : previous.last })
}

function assign(plan, slots, members, work, ready, byDate, offset) {
  const size = members.length
  const rank = new Map([...members].sort((a, b) => {
    const x = work.get(a.name), y = work.get(b.name)
    return (x?.total || 0) - (y?.total || 0) || (x?.last || '').localeCompare(y?.last || '')
  }).map((member, i) => [member.name, i]))
  // One additional exact match outweighs all possible fairness tie-breaks.
  const penalty = slots.length * size + 1
  const costs = slots.map(slot => {
    const date = dateAdd(plan.start, offset + slot.day)
    const requested = new Set((byDate.get(date) || []).filter(line => preference(line, slot)).flatMap(line => line.names))
    return members.map(({ name, gender }) => {
      if (slot.job.gender !== 'any' && gender !== slot.job.gender) return Infinity
      if (plan.restDays && (ready.get(name) || 0) > offset + slot.day) return Infinity
      return rank.get(name) + (requested.has(name) ? 0 : penalty)
    })
  })
  const chosen = matchSlots(costs)
  if (!chosen) throw new Error(`${dateAdd(plan.start, offset + slots[0].day)} 起的班次无法排满。请核对人数、性别限制和休息期，或后移接续日期。`)
  return chosen.map((index, i) => {
    const name = members[index].name
    const day = offset + slots[i].day
    countWork(work, name, dateAdd(plan.start, day))
    ready.set(name, day + 7)
    return name
  })
}

export function handoverPlan({ name, start, rules, members, restDays = 6, records, ready, history }) {
  if (!isDateString(start) || ![0, 6].includes(restDays)) throw new Error('请核对日期和休息期')
  checkRules(rules)
  const plan = { name, start, rules: JSON.parse(JSON.stringify(rules)), restDays, male: [], female: [], unknown: [], weeks: [] }
  const names = new Set()
  for (const person of members) {
    if (!validName(person.name) || names.has(person.name)) throw new Error('请先核对空姓名或重名')
    names.add(person.name)
    plan[groups.includes(person.gender) ? person.gender : 'unknown'].push(person.name)
  }
  if (!names.size) throw new Error('请先添加成员或导入排班表')
  if (history.length) plan.history = history
  const demand = weeklyDemand(rules)
  if (demand.total > (restDays ? 1 : 7) * names.size) throw new Error(`每周需要 ${demand.total} 人次，现有 ${names.size} 人。请增加人员、减少岗位或调整休息期。`)
  for (const gender of ['male','female']) {
    const minimum = restDays ? demand[gender] : Math.max(...weekOrder.map(day =>
      rules.filter(r => r.days.includes(day)).flatMap(r => r.jobs)
        .reduce((n, j) => n + (j.gender === gender ? j.count : 0), 0)))
    if (plan[gender].length < minimum) {
      throw new Error(`限定岗位至少需要 ${minimum} 名${gender === 'male' ? '男生' : '女生'}，已确认 ${plan[gender].length} 名。请展开名单补充性别或修改参与范围。`)
    }
  }
  const work = new Map()
  let last = 0
  const byDate = new Map()
  for (const line of records) {
    if (line.date < start) {
      for (const pupil of line.names) countWork(work, pupil, line.date)
    } else {
      last = Math.max(last, dayIndex(start, line.date))
      if (!byDate.has(line.date)) byDate.set(line.date, [])
      byDate.get(line.date).push(line)
    }
  }
  if (last > 730) throw new Error('待接续日期跨度超过两年，请核对表内年份或选择本学期的工作表')
  const slots = weekSlots(plan)
  const batches = restDays ? [slots] : Array.from({ length: 7 }, (_, day) => slots.filter(s => s.day === day))
  for (let offset = 0; offset <= last; offset += 7) {
    const week = []
    for (const batch of batches) week.push(...assign(plan, batch, members, work, ready, byDate, offset))
    plan.weeks.push(week)
  }
  for (const group of groups) {
    plan[group].sort((a,b) => (work.get(a)?.total || 0) - (work.get(b)?.total || 0) ||
      (work.get(a)?.last || '').localeCompare(work.get(b)?.last || ''))
  }
  return plan
}

export function validHistory(history, start) {
  return Array.isArray(history) && history.every(line => isDateString(line?.date) && line.date < start &&
    (line.time === '' || periods.includes(line.time)) && validName(line.job) &&
    Array.isArray(line.names) && line.names.length > 0 && line.names.every(validName))
}

export function validHandover(plan) {
  if (![6, 0].includes(plan.restDays) || !Array.isArray(plan.weeks) || !plan.weeks.length || plan.weeks.length > 105) return false
  if (!Array.isArray(plan.unknown) || !plan.unknown.every(validName)) return false
  const names = new Map(planMembers(plan).map(m => [m.name, m.gender]))
  if (names.size !== plan.male.length + plan.female.length + plan.unknown.length) return false
  const total = weeklyDemand(plan.rules).total
  if (total > names.size * (plan.restDays ? 1 : 7)) return false
  const slots = weekSlots(plan)
  const last = new Map()
  for (const [index, week] of plan.weeks.entries()) {
    if (!Array.isArray(week) || week.length !== total) return false
    for (const [i, name] of week.entries()) {
      const { job, day } = slots[i]
      const date = index * 7 + day
      if (!names.has(name) || (job.gender !== 'any' && job.gender !== names.get(name))) return false
      if (date - (last.get(name) ?? -7) <= plan.restDays) return false
      last.set(name, date)
    }
  }
  return true
}

export function historySections(history, date) {
  const sections = new Map()
  for (const line of history || []) {
    if (line.date !== date) continue
    if (!sections.has(line.time)) sections.set(line.time, {
      roster: { id: 'imported-' + line.time, name: line.time || '原排班', mode: 'cleaning' }, lines: []
    })
    sections.get(line.time).lines.push({ choreId: line.job, name: line.job, names: [...line.names] })
  }
  return [...sections.values()]
}

const layouts = new WeakMap()
function rotation(plan) {
  if (layouts.has(plan)) return layouts.get(plan)
  const slots = weekSlots(plan)
  const last = plan.weeks.at(-1)
  // Seed queues by *job eligibility*, not by the gender that happened to
  // occupy an open job. Otherwise an all-male first week can permanently
  // exclude everyone else. Daily mode uses disjoint queues within each day.
  const positions = []
  const batches = plan.restDays ? [slots.keys()] :
    Array.from({ length: 7 }, (_, d) => slots.flatMap((s, i) => s.day === d ? [i] : []))
  for (const batch of batches) {
    const pools = new Map()
    const used = new Set()
    for (const i of batch) {
      const key = slots[i].job.gender
      if (!pools.has(key)) pools.set(key, { order: [], step: 0 })
      const pool = pools.get(key)
      positions[i] = { pool, index: pool.step++ }
      pool.order.push(last[i])
      used.add(last[i])
    }
    for (const group of ['unknown', 'male', 'female']) {
      for (const name of plan[group]) {
        if (used.has(name)) continue
        const open = pools.get('any')
        const limited = pools.get(group)
        const pool = !open || (limited && limited.order.length * open.step <= open.order.length * limited.step)
          ? limited : open
        pool?.order.push(name)
      }
    }
  }
  const layout = { positions, slots }
  layouts.set(plan, layout)
  return layout
}

export function handoverSections(plan, date) {
  const offset = dayIndex(plan.start, date)
  const index = Math.floor(offset / 7)
  const week = plan.weeks[index] || plan.weeks.at(-1)
  const { slots, positions } = rotation(plan)
  const result = new Map()
  for (const [i, slot] of slots.entries()) {
    if (slot.day !== offset % 7) continue
    const { rule, job } = slot
    if (!result.has(rule)) result.set(rule, { roster: sectionInfo(rule), lines: [] })
    const lines = result.get(rule).lines
    if (lines.at(-1)?.name !== job.name) lines.push({ choreId: job.name, name: job.name, names: [] })
    const name = week[i]
    const { pool, index: position } = positions[i]
    const turns = index - plan.weeks.length + 1
    lines.at(-1).names.push(turns <= 0 ? name : pool.order[(position + turns * pool.step) % pool.order.length])
  }
  return [...result.values()]
}
