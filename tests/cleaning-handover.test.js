import assert from 'node:assert/strict'
import test from 'node:test'
import { cleaningSections, continueCleaningPlans, reviewChanges, updateCleaningPlans, validCleaningPlans } from '../src/services/cleaning.js'
import { matchSlots, tableMembers } from '../src/services/cleaningHandover.js'
import { applicableDate, nextDutyDate, resolveDay, dateAdd } from '../src/services/duty.js'
import { job, weekOrder } from '../src/services/cleaningRules.js'
import { parseBackup } from '../src/services/backup.js'

const start = '2026-12-14'
const rule = (jobs, days = [1]) => [{ title:'', days, time:'晚上', jobs }]
const jobs = rule([job('扫地'), job('拖地',1,'male')])
const roster = { name:'测试', members: ['甲','乙','丙','丁','戊'].map((name, i) => ({ name, gender: ['male','female','male','female',''][i] })) }
const line = (date, job, ...names) => ({date,job,time:'',names})
const namesAt = (plans, date) => cleaningSections(plans,date).flatMap(s => s.lines.flatMap(l => l.names))
const input = [
  line('2026-11-23','拖地','乙'), line('2026-12-13','拖地','丁'),
  line(start,'拖地','乙'), line(start,'扫地','甲'), line('2026-12-21','拖地','甲')
]
test('keep actual history, retain eligible jobs, replace conflicts and continue the next round', () => {
  const plans = continueCleaningPlans([],roster,start,jobs,input)
  assert.deepEqual(namesAt(plans,'2026-12-13'), ['丁'])
  assert.deepEqual(namesAt(plans,start), ['甲','丙'])
  assert.equal(namesAt(plans,'2026-12-21')[1], '甲')
  const changes = reviewChanges(plans,input,start)
  assert.deepEqual(changes, [{ ...input[2], removed:['乙'], assigned:['丙'] }])
  const seen = new Set()
  for (let day=0;day<150;day+=7) {
    const names = namesAt(plans,dateAdd(start,day))
    assert.ok(['甲','丙'].includes(names[1]))
    names.forEach(name => seen.add(name))
  }
  assert.equal(seen.size,5)
  assert.equal(updateCleaningPlans(plans,roster,dateAdd(start,21),jobs),plans)
})
test('rest beats a requested assignment and older work breaks ties', () => {
  const plans = continueCleaningPlans([],roster,start,rule([job('擦窗')]),[
    line('2026-12-13','擦窗','甲'), line('2026-12-01','擦窗','乙'), line(start,'擦窗','甲')
  ])
  assert.deepEqual(namesAt(plans,start),['丙'])
})
test('limited job cannot take an unknown member or somebody resting', () => {
  const members = tableMembers([{name:'甲',gender:'male'},{name:'乙'}])
  const plans = continueCleaningPlans([],{members},start,jobs)
  assert.deepEqual(namesAt(plans,start),['乙','甲'])
  assert.throws(() => continueCleaningPlans([],{members},start,jobs,[line('2026-12-13','扫地','甲')]),/无法排满/)
  assert.throws(() => continueCleaningPlans([],{members:[{name:'甲'},{name:'乙'}]},start,jobs), /补充性别/)
})
test('disabled cleaning is hidden in both navigation directions, leaving regular duty intact', () => {
  const duty = { cleaningPlans:continueCleaningPlans([],roster,start,jobs,input), rosters:[],schoolDays:[],holidays:[] }
  assert.equal(nextDutyDate(duty,start,-1),'2026-12-13')
  assert.equal(nextDutyDate(duty,'2026-11-23',1),'2026-12-13')
  assert.equal(nextDutyDate(duty,'2026-12-13',1),start)
  duty.cleaningEnabled=false
  assert.equal(nextDutyDate(duty,start,-1),null)
  assert.equal(nextDutyDate(duty,start,1),null)
  assert.equal(applicableDate(duty,start),false)
  assert.deepEqual(resolveDay(duty,start),[])
  duty.rosters.push({id:'manual',mode:'manual',chores:[]})
  assert.equal(resolveDay(duty,start,'2026-12-10').length,1)
  duty.cleaningEnabled=true
  assert.equal(resolveDay(duty,start,'2026-12-10').length,2)
})
test('weekly and daily handovers maintain cooldown and staffing for 365 days', () => {
  for (const rest of [0,6]) {
    const members = Array.from({length:rest?19:4},(_,i)=>({name:'成员'+i,gender:['male','female','male',''][i%4]}))
    const plans = continueCleaningPlans([],{members},start,rule(jobs[0].jobs,weekOrder),[],rest)
    const last = new Map()
    for (let i=0;i<365;i++) {
      const people = namesAt(plans,dateAdd(start,i))
      assert.equal(people.length,2)
      assert.equal(members.find(m=>m.name===people[1]).gender,'male')
      for (const name of people) {
        assert.ok(i - (last.get(name) ?? -7) > rest)
        last.set(name,i)
      }
    }
    assert.equal(last.size,members.length)
  }
})
test('re-import leaves previously published dates and subsequent plans intact', () => {
  const plans = continueCleaningPlans([],roster,start,jobs,input)
  const copy = structuredClone(plans)
  const future = continueCleaningPlans(plans,roster,'2026-12-21',jobs,[line(start,'拖地','乙')])
  assert.deepEqual(namesAt(future,start),['甲','丙'])
  assert.deepEqual(plans,copy)
  assert.throws(() => continueCleaningPlans(future,roster,start,jobs),/更晚/)
  assert.ok(validCleaningPlans(future))
})
test('reject corrupted handover and backup fields, restore disabled state and snapshots', () => {
  const plans = continueCleaningPlans([],roster,start,jobs,input)
  const backup = { content:{ duty: { cleaningEnabled:false, cleaningPlans:plans } } }
  assert.deepEqual(parseBackup(JSON.stringify(backup)),backup)
  for (const change of [
    p=>{p.weeks[0][1]='乙'}, p=>{p.weeks[0][1]='未知'}, p=>{p.weeks[0][0]=p.weeks[0][1]},
    p=>{p.history[0].date=start}, p=>{p.history[0].names=null}, p=>{p.unknown=['甲']},
    p=>{p.restDays=2}, p=>{p.weeks=[]}, p=>{p.rules[0].jobs[0].count=1e8}
  ]) {
    const next = structuredClone(backup)
    change(next.content.duty.cleaningPlans[0])
    assert.throws(()=>parseBackup(next),/清洁排班/)
  }
  backup.content.duty.cleaningEnabled='false'
  assert.throws(()=>parseBackup(backup),/开关/)
})
test('matching agrees with exhaustive search on 1,200 deterministic small constrained matrices', () => {
  let seed=4187
  const rand = n => (seed = (seed*16807)%2147483647) % n
  for (let k=0;k<1200;k++) {
    const n=1+rand(5), m=n+rand(3)
    const costs=Array.from({length:n},()=>Array.from({length:m},()=>rand(4)?rand(11):Infinity))
    let best=Infinity
    function visit(i,mask,cost) {
      if (cost>=best) return
      if (i===n) { best=cost; return }
      for(let j=0;j<m;j++) if (!(mask & (1<<j))) visit(i+1,mask|(1<<j),cost+costs[i][j])
    }
    visit(0,0,0)
    const chosen=matchSlots(costs)
    if (chosen) assert.equal(new Set(chosen).size,n)
    assert.equal(chosen?chosen.reduce((total,col,row)=>total+costs[row][col],0):Infinity,best)
  }
})
