// Prepare a detached draft. The source, including every override and ID, is
// kept intact and is only switched off in the same write as the new plan.
import { createCleaningCalendar, emptyChanges, updateDay } from './cleaningCalendar.js'
import { weekOrder } from './cleaningRules.js'

export function fromManual(duty, roster) {
  if (duty.cleaningPlans.length || roster.mode !== 'manual') throw new Error('请从现有清洁名单中调整排班')
  if (!roster.chores?.length) throw new Error('请先给手动名单添加值日任务')
  const members = duty.members.filter(m => !roster.memberIds?.length || roster.memberIds.includes(m.id))
  const lookup = new Map(duty.members.map(m => [m.id, m.name]))
  const records = []
  for (const [date, day] of Object.entries(duty.overrides || {}).sort(([a], [b]) => a.localeCompare(b))) {
    const used = new Set()
    const jobs = new Set()
    for (const line of day[roster.id] || []) {
      if (!line.memberIds?.length) continue
      const job = roster.chores.find(c => c.id === line.choreId)?.name || line.name
      const names = line.memberIds.map(id => lookup.get(id))
      if (!job || jobs.has(job) || names.some(n => !n || used.has(n)) || new Set(names).size !== names.length)
        throw new Error(date + ' 有重复岗位、重复人员或失效成员，请核对原名单')
      jobs.add(job)
      names.forEach(n => used.add(n))
      records.push({ date, time: '', job, names })
    }
  }
  const days = roster.weekdays?.length ? [...roster.weekdays] : [...weekOrder]
  const jobs = roster.chores.map(c => ({
    name: c.name, count: Math.max(1, Number(c.slots) || 1),
    gender: ({ 'no-female': 'male', 'no-male': 'female' })[c.genderRule] || 'any'
  }))
  return { id: roster.id, name: roster.name, members, rules: [{ title: '', days, time: '晚上', jobs }], records }
}

export function manualPatch(duty, draft, plans, start) {
  const calendar = createCleaningCalendar({ ...duty, cleaningPlans: plans })
  let cleaningChanges = emptyChanges()
  for (const record of draft.records) {
    if (record.date < start) continue
    const lines = calendar.day(record.date).lines.filter(l => l.job === record.job)
    if (lines.length !== 1 || record.names.some(n => !lines[0].names.includes(n))) {
      throw new Error(record.date + ' 的「' + record.job + '」无法保留，请核对原指定、岗位、适用星期和休息期。')
    }
    cleaningChanges = updateDay({ cleaningChanges }, record.date, lines[0])
  }
  return {
    cleaningChanges, cleaningName: draft.name, cleaningEnabled: true,
    rosters: duty.rosters.map(r => r.id === draft.id ? { ...r, enabled: false } : r)
  }
}
