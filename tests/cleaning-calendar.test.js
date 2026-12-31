import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continueCleaningPlans, validCleaningPlans } from '../src/services/cleaning.js'
import { cleaningStats, createCleaningCalendar, emptyChanges, formatDutyDate, newEvent,
  renameCleaning, restartAfter, scheduleDiff, togglePerson, undoRestart, updateDay, validChanges, validatePins } from '../src/services/cleaningCalendar.js'
import { fromManual, manualPatch } from '../src/services/cleaningManual.js'
import { applicableDate, dateAdd, nextDutyDate, resolveDay } from '../src/services/duty.js'
import { serializeDutyPreview, serializeDutyStats } from '../src/services/dutyExport.js'
import { parseBackup } from '../src/services/backup.js'
import { parseCsvRows } from '../src/utils/csv.js'
import { homeworkPageMs, homeworkDuration } from '../src/services/homeworkTiming.js'

const start = '2026-12-21'
const d = i => dateAdd(start, i)
const all = [0, 1, 2, 3, 4, 5, 6]
const role = (name = '扫地', gender = 'any', count = 1) => ({ name, count, gender })
const rule = (days = all, jobs = [role()], time = '晚上') => ({ title: '', time, days, jobs })
const people = [...'甲乙丙丁'].map((name, i) => ({ name, gender: ['male', 'female', 'male', ''][i], id: String(i) }))
function fixture(members = people, rules = [rule()], rest = 0, history = []) {
  const cleaningPlans = continueCleaningPlans([], { name: '一班', members }, start, rules, history, rest)
  return { cleaningPlans, cleaningChanges: emptyChanges(), cleaningSchool: true, members, schoolDays: [start], rosters: [], holidays: [] }
}
const cal = duty => createCleaningCalendar(duty, start)
const line = (duty, i, job = 0) => cal(duty).day(d(i)).lines[job]
const set = (duty, i, name, job = 0) => { duty.cleaningChanges = togglePerson(duty, cal(duty), d(i), line(duty, i, job), name) }
const add = (duty, names, from = 0, count = 2) => { duty.cleaningChanges = newEvent(duty, { names, kind: 'credit', count, from: d(from) }) }
const leave = (duty, names, from, to) => { duty.cleaningChanges = newEvent(duty, { names, kind: 'leave', from: d(from), to: d(to) }) }
function reroll(duty, from = 0) { duty.cleaningChanges = restartAfter(duty, cal(duty), d(from)) }

test('single date and roster title even when different days have different jobs and sessions', () => {
  const duty = fixture(people, [rule([1, 2, 3, 5, 6]), rule([1], [role('拖地')], '下午')])
  duty.cleaningName = '教室'
  assert.equal(formatDutyDate(start), '12月21日 周一')
  const [s] = resolveDay(duty, start)
  assert.equal(s.roster.name, '教室')
  assert.deepEqual(s.lines.map(l => l.name), ['下午 · 拖地', '晚上 · 扫地'])
  assert.equal(new Set(s.lines.map(l => l.choreId)).size, 2)
  assert.ok(!JSON.stringify(s).includes('周一、'))
  assert.equal(cal(duty).next(d(2), 1), d(4))
})
test('tap replacement affects one job on one day and restoring it retains another job', () => {
  const duty = fixture(people, [rule(all, [role(), role('开窗')])])
  const initial = cal(duty).rows(start, 28)
  const original = structuredClone(duty.cleaningPlans)
  const [a,b] = people.filter(p => !initial[0].lines.some(l => l.names.includes(p.name)))
  set(duty, 0, a.name)
  set(duty, 0, b.name, 1)
  assert.deepEqual(cal(duty).rows(start, 28).slice(1), initial.slice(1))
  assert.deepEqual(resolveDay(duty, start)[0].lines.map(l => l.names), [[a.name],[b.name]])
  duty.cleaningChanges = updateDay(duty, start, line(duty, 0), true)
  assert.deepEqual(line(duty, 0), initial[0].lines[0])
  assert.deepEqual(line(duty, 0, 1).names, [b.name])
  duty.cleaningChanges = updateDay(duty, start)
  assert.deepEqual(cal(duty).rows(start, 28), initial)
  assert.deepEqual(duty.cleaningPlans, original)
})
test('restart previews a detached result, preserves the selected date and later explicit assignments', () => {
  const duty = fixture()
  set(duty, 0, '乙')
  set(duty, 3, '丙')
  const old = structuredClone(duty)
  const next = restartAfter(duty, cal(duty), start)
  const changes = scheduleDiff(duty, next, d(1))
  assert.ok(changes.changes.some(c => c.date === d(1)))
  assert.deepEqual(duty, old)
  duty.cleaningChanges = next
  assert.equal(line(duty, 0).names[0], '乙')
  assert.notEqual(line(duty, 1).names[0], '乙')
  assert.equal(line(duty, 3).names[0], '丙')
  const future = cal(duty).rows(d(3), 28)
  set(duty, 2, line(duty, 2).names[0] === '丁' ? '甲' : '丁')
  assert.deepEqual(cal(duty).rows(d(3), 28), future)
  reroll(duty, 2)
  assert.deepEqual(duty.cleaningChanges.runs.map(r => r.after), [start, d(2)])
  assert.equal(line(duty, 3).names[0], '丙')
})
test('two credits consume two personal turns, never two consecutive calendar days or two reads', () => {
  const duty = fixture()
  const rows = cal(duty).rows(start, 14)
  const turns = rows.filter(r => r.lines[0].names.includes('甲'))
  add(duty, ['甲'])
  const c = cal(duty)
  c.day(d(60))
  for (const pass of [c, cal(duty), cal(structuredClone(duty))]) {
    const updated = pass.rows(start, 14)
    assert.deepEqual(updated.filter(r => r.waived.includes('甲')).map(r => r.date), turns.slice(0, 2).map(r => r.date))
    assert.equal(pass.day(turns[2].date).lines[0].names[0], '甲')
    assert.equal(updated.reduce((n, r) => n + r.lines[0].missing, 0), 0)
  }
  assert.throws(() => add(duty, ['甲']), /已登记/)
  assert.throws(() => add(duty, ['乙'], 1, 0), /次数/)
})
test('leave, holidays and manual assignments do not burn an exemption; same-day public groups work', () => {
  const duty = fixture()
  set(duty, 0, '丙')
  duty.holidays = [d(4)]
  leave(duty, ['甲'], 5, 10)
  add(duty, ['甲', '乙'])
  const rows = cal(duty).rows(start, 36)
  assert.deepEqual(rows[0].lines[0].names, ['丙'])
  assert.equal(rows[0].waived.length, 0)
  assert.ok(!rows.some(r => r.date === d(4)))
  for (const n of ['甲', '乙']) assert.equal(rows.filter(r => r.waived.includes(n)).length, 2)
  assert.ok(rows.filter(r => r.date <= d(10)).every(r => !r.waived.includes('甲') && !r.lines[0].names.includes('甲')))
  assert.throws(() => leave(duty, ['丙'], 0, 2), /手动指定/)
  assert.throws(() => set(duty, 7, '甲'), /请假/)
  assert.throws(() => leave(duty, ['甲'], 3, 1), /核对日期/)
})
test('vacancies stay visible; never fill a restricted job with an ineligible member', () => {
  const duty = fixture(people.slice(0, 2), [rule(all, [role('拖地', 'male')])])
  add(duty, ['甲'])
  const row = cal(duty).day(start)
  assert.equal(row.lines[0].missing, 1)
  assert.deepEqual(row.lines[0].names, [])
  assert.throws(() => set(duty, 0, '乙'), /范围/)
  assert.equal(line(duty, 2).names[0], '甲')
})
test('eligibility, duplicates and capacity are checked before any write', () => {
  const duty = fixture(people, [rule(all, [role('擦窗', 'any', 2), role('拖地', 'male')])])
  const full = line(duty, 0)
  const other = line(duty, 0, 1).names[0]
  const free = people.find(m => !full.names.includes(m.name) && m.name !== other)
  assert.throws(() => set(duty, 0, other), /已有其他岗位/)
  assert.throws(() => set(duty, 0, free.name), /人数已满/)
  assert.deepEqual(duty.cleaningChanges, emptyChanges())
  set(duty, 0, full.names[0])
  assert.equal(line(duty, 0).missing, 1)
  set(duty, 0, free.name)
  assert.equal(line(duty, 0).missing, 0)
})
test('a weekly restart reserves scarce members for the later gender-limited task', () => {
  const duty = fixture(people.slice(0, 3), [rule([1,2]), rule([3], [role('拖地','male')])], 6)
  reroll(duty)
  const last = new Map()
  for (const row of cal(duty).rows(start, 156)) {
    const l = row.lines[0], n = l.names[0]
    assert.equal(l.missing, 0, row.date)
    if (l.job === '拖地') assert.ok(['甲', '丙'].includes(n))
    if (last.has(n)) assert.ok(row.date >= dateAdd(last.get(n), 7))
    last.set(n, row.date)
  }
})
test('calendar sync handles holidays, startup policy, skipped weekends and extra work on an off day', () => {
  const duty = fixture(people, [rule([6,0])])
  duty.skipWeekends = true
  assert.equal(cal(duty).next(start, 1), null)
  duty.cleaningChanges = updateDay(duty, d(4), { name: '临时公区', choreId: 'extra', names: ['丙'], extra: true })
  assert.equal(nextDutyDate(duty, start, 1, start), d(4))
  assert.equal(nextDutyDate(duty, d(7), -1, start), d(4))
  assert.ok(applicableDate(duty, d(4)))
  duty.cleaningEnabled = false
  assert.equal(nextDutyDate(duty, start, 1), null)
  assert.equal(resolveDay(duty, d(4)).length, 0)
  const running = fixture()
  Object.assign(running, { rotationPolicyStart: start, freezeUnstartedDays: true, activeDays: [] })
  assert.equal(cal(running).day(start).lines.length, 0)
  running.activeDays = [start]
  assert.equal(cal(running).day(start).lines.length, 1)
  running.cleaningChanges.manualFrom = start
  assert.equal(line(running, 1).names.length, 0)
  set(running, 1, '乙')
  assert.equal(line(running, 1).names[0], '乙')
  assert.throws(() => reroll(running), /自主排班/)
})
test('historical import, date correction, statistics and safe CSV all read one roster', () => {
  const duty = fixture(people, [rule()], 0, [{ date: d(-12), time: '', job: '擦窗', names: ['甲'] }])
  duty.cleaningName = '=一班'
  set(duty, -12, '乙')
  const c = cal(duty)
  assert.equal(c.first, d(-12))
  assert.equal(c.next(start, -1), d(-12))
  const stats = cleaningStats(c, c.first, d(-1))
  assert.deepEqual(stats.map(s => [s.member.name, s.total]), [['乙',1]])
  const csv = parseCsvRows(serializeDutyPreview(c.roster, c.rows(c.first, 1), people))
  assert.deepEqual(csv[1].slice(2), ["'=一班", '', '擦窗', '乙', '单日调整'])
  assert.equal(parseCsvRows(serializeDutyStats(c.roster, stats))[1][3], '擦窗×1')
})
test('correcting a spelling propagates to jobs, versions, pins, events, history and backup', () => {
  const duty = fixture()
  set(duty, 2, '甲')
  add(duty, ['甲'])
  reroll(duty)
  const before = structuredClone(duty)
  const patch = renameCleaning(duty, '甲', '甲一')
  assert.deepEqual(duty, before)
  assert.ok(validCleaningPlans(patch.cleaningPlans))
  assert.ok(validChanges(patch.cleaningChanges))
  assert.ok(!JSON.stringify(patch).includes('"甲"'))
  assert.deepEqual(parseBackup({ content: { duty: patch } }).content.duty, patch)
  assert.throws(() => renameCleaning(duty, '甲', '乙'), /已存在/)
  for (const bad of [{ edits: { bad: [] } }, { runs: [null] }, { events: [{ from: start, kind: 'credit', names: ['丁'], count: 0 }] }]) {
    assert.throws(() => parseBackup({ content: { duty: { cleaningChanges: { ...emptyChanges(), ...bad } } } }), /清洁调整/)
  }
})
test('new rules may not silently remove an explicit future job', () => {
  const duty = fixture()
  set(duty, 4, '丁')
  validatePins(duty, start)
  duty.cleaningPlans = fixture(people.slice(0, 3)).cleaningPlans
  assert.throws(() => validatePins(duty, start), /指定/)
})
test('manual takeover is detached, preserves exact dates and disables the original only on confirmation', () => {
  const roster = { id:'old', name:'教室卫生', mode:'manual', enabled:true, chores:[{ id:'j', name:'拖地', slots:1, genderRule:'no-female' }] }
  const duty = { members: people, rosters:[roster], cleaningPlans:[], overrides:{} }
  for (const i of [-7, 0, 3]) duty.overrides[d(i)] = { old: [{ choreId:'j', name:'拖地', memberIds:['2'] }] }
  const original = structuredClone(duty)
  const draft = fromManual(duty, roster)
  const plans = continueCleaningPlans([], draft, start, draft.rules, draft.records, 0)
  const patch = manualPatch(duty, draft, plans, start)
  assert.deepEqual(duty, original)
  const next = { ...duty, ...patch, cleaningPlans: plans }
  reroll(next)
  for (const i of [-7, 0, 3]) assert.deepEqual(line(next, i).names, ['丙'])
  assert.equal(patch.rosters[0].enabled, false)
  assert.equal(next.cleaningName, '教室卫生')
  draft.records.at(-1).names = ['乙']
  assert.throws(() => manualPatch(duty, draft, plans, start), /无法保留/)
})
test('homework auto is exactly half the former total including floor, slow copy and fractions', () => {
  const row = {subject:'数学',content:'做例题三。'}
  for (const speed of [10, 23, 30, 60]) for (const interval of [3,10,60]) for (const items of [[row],[row,row,row],[{content:'字'}]]) {
    assert.equal(homeworkDuration(items, {homeworkPageInterval:interval,homeworkCopySpeed:speed}), homeworkPageMs(items, interval, speed) / 2)
  }
  assert.equal(homeworkDuration([{content:'一'}]), 5000)
  assert.equal(homeworkDuration([]), 0)
})
test('fixed and per-page seconds are absolute; manual stops the timer; corrupt options rejected', () => {
  const opts = { homeworkTurnMode:'fixed', homeworkFixedSeconds:13, homeworkPageTimes:{2:41} }
  assert.equal(homeworkDuration([{}], opts, 1), 13000)
  assert.equal(homeworkDuration([{}], opts, 2), 41000)
  assert.equal(homeworkDuration([{}], opts, 3), 13000)
  assert.equal(homeworkDuration([{}], { ...opts, homeworkTurnMode:'manual' }), 0)
  assert.deepEqual(parseBackup({settings:opts}).settings, opts)
  for (const bad of [{homeworkTurnMode:'xx'}, {homeworkFixedSeconds:0}, {homeworkPageTimes:{1:0}}, {homeworkPageTimes:{'0':3}}])
    assert.throws(() => parseBackup({settings:bad}), /作业/)
})
test('restarting after editing an imported historical date keeps the intervening source rows', () => {
  const duty = fixture(people, [rule()], 0, [-10, -5].map(i => ({date:d(i),job:'整理',time:'上午',names:['甲']})))
  set(duty, -10, '丙')
  reroll(duty, -10)
  assert.equal(duty.cleaningChanges.runs[0].after, d(-1))
  assert.deepEqual(line(duty, -10).names, ['丙'])
  assert.deepEqual(line(duty, -5).names, ['甲'])
  assert.ok(!['丙', '甲'].includes(line(duty, 0).names[0]))
})
test('switching to automatic keeps manual dates and does not double-book the same person', () => {
  const duty = fixture(people, [rule(all,[role(),role('拖地')])])
  const second = line(duty, 0, 1).names[0]
  duty.cleaningChanges.manualFrom = start
  set(duty, 0, second)
  delete duty.cleaningChanges.manualFrom
  assert.deepEqual(line(duty, 0).names, [second])
  assert.deepEqual(line(duty, 0, 1).names, [])
  assert.equal(line(duty, 0, 1).missing, 1)
  reroll(duty)
  assert.equal(line(duty, 1, 1).missing, 0)
})
test('multiple shift CSV can be read back with exact task, date, time and people', async () => {
  const { parseCleaningTable, datedRecords } = await import('../src/services/cleaningTable.js')
  const duty = fixture(people,[rule(all,[role()],'下午'),rule(all,[role()],'晚上')])
  duty.cleaningName = '晚自习卫生'
  const c = cal(duty)
  const rows = c.rows(start,4)
  const csv = serializeDutyPreview(c.roster,rows,people)
  const table = await parseCleaningTable('原表.csv',csv)
  assert.deepEqual(table.issues, [])
  const results = datedRecords(table, start)
  assert.deepEqual(results, rows.flatMap(row => row.lines.map(l => ({ date: row.date, time:l.time, job:l.job, names:l.names }))))
})
test('removing a future pin after a restart restores distinct workers and preserves the following week', () => {
  const duty = fixture(people,[rule(all,[role(),role('拖地')])])
  const names = cal(duty).day(d(3)).lines.flatMap(l => l.names)
  set(duty,3,people.find(p=> !names.includes(p.name)).name)
  reroll(duty)
  const future = cal(duty).rows(d(4), 14)
  duty.cleaningChanges = updateDay(duty,d(3))
  const restored = cal(duty).day(d(3)).lines.flatMap(l=>l.names)
  assert.equal(new Set(restored).size,2)
  assert.deepEqual(cal(duty).rows(d(4),14),future)
})

test('undo restores a superseded reroll seed without losing later single-date edits', () => {
  const duty = fixture()
  set(duty, 1, '丁')
  reroll(duty, 1)
  const first = cal(duty).rows(start, 22)
  reroll(duty, 0)
  const restored = undoRestart(parseBackup({content:{duty}}).content.duty.cleaningChanges)
  assert.deepEqual(cal({...duty, cleaningChanges:restored}).rows(start, 22), first)
  set(duty, 8, line(duty, 8).names[0] === '丙' ? '甲' : '丙')
  assert.ok(undoRestart(duty.cleaningChanges).edits[d(8)].length)
})
test('cannot register an unknown person or reuse a waived name in the same turn', () => {
  const duty = fixture()
  assert.throws(() => add(duty, ['外班同学']), /本期参与人员/)
  add(duty, ['甲'])
  assert.throws(() => set(duty, 0, '甲'), /本次免值/)
})
test('reserve substitutes for constrained jobs after waivers without rewriting dates before a new leave', () => {
  const members = Array.from({length:23}, (_,i) => ({
    id: String(i), name: '同学' + i, gender: i%5 === 0 ? '' : i%2 ? 'male' : 'female'
  }))
  const duties = [rule(all,[role('拖地','male'),role('擦窗')],'下午'),rule([1,3,5],[role('擦黑板','female')])]
  const duty = fixture(members, duties, 6)
  duty.holidays = [d(4),d(21),d(31)]
  const used = cal(duty).day(start).lines.flatMap(l => l.names)
  set(duty,0,members.find(m => !used.includes(m.name)).name,1)
  reroll(duty)
  add(duty, ['同学7','同学9'],1)
  const first = cal(duty).rows(start, Infinity, d(7))
  leave(duty, ['同学7','同学8'], 8, 15)
  const c = cal(duty)
  assert.deepEqual(c.rows(start, Infinity, d(7)), first)
  const rows = c.rows(start, 90)
  assert.equal(rows.flatMap(r => r.waived).length, 4)
  assert.equal(rows.flatMap(r => r.lines).reduce((n,l) => n + l.missing, 0), 0)
})
