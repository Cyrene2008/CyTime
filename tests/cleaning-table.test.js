import assert from 'node:assert/strict'
import test from 'node:test'
import * as XLSX from 'xlsx'
import { parseCleaningTable, tableDate, datedRecords, rulesFromRecords } from '../src/services/cleaningTable.js'
import { tableMembers } from '../src/services/cleaningHandover.js'
import { serializeCleaningWeek } from '../src/services/dutyExport.js'
import { readCleaningRoster } from '../src/services/cleaningImport.js'

const ref = '2026-12-12'
const read = async text => datedRecords(await parseCleaningTable('排班.csv', text), ref)
const expected = [
  { date: '2026-12-11', time: '', job: '扫地', names: ['甲', '乙'] },
  { date: '2026-12-11', time: '', job: '拖地', names: ['丙'] },
  { date: '2026-12-12', time: '', job: '扫地', names: ['丁'] },
  { date: '2026-12-12', time: '', job: '拖地', names: ['戊'] }
]
test('matrix accepts mixed dates, notes and multiple names, and infers weekday staffing', async () => {
  const rows = await read('班级排班表\n日期,星期,扫地,拖地,备注\n2026年12月11日,周五,甲 乙,丙,交接\n12/12,周六,丁,戊,已完成')
  assert.deepEqual(rows, expected)
  const rules = rulesFromRecords(rows)
  assert.deepEqual(rules.map(r => r.jobs[0].count), [2, 1])
})
test('tasks down the left, dates across the top', async () => {
  assert.deepEqual(await read('岗位,周五,星期六\n扫地,甲、乙,丁\n拖地,丙,戊'), expected)
})
test('separate date/name blocks and vertically stacked tasks', async () => {
  const side = '扫地,,拖地,\n日期,姓名,日期,姓名\n12.11,甲、乙,12.11,丙\n12.12,丁,12.12,戊'
  assert.deepEqual(await read(side), expected)
  assert.deepEqual(await read('扫地\n日期,人员\n12/11,甲、乙\n12/12,丁\n拖地\n日期,人员\n12/11,丙\n12/12,戊'), expected)
})
test('long table fills merged dates, deduplicates, keeps gender labels and supports quoted separators', async () => {
  const result = await parseCleaningTable('原表.csv','sep=;\n日期;任务;人员;性别\n20261211;扫地;"甲,乙";男\n;扫地;乙;男\n;拖地;丙（女）;\n周六;扫地;丁;\n;拖地;戊;')
  assert.deepEqual(datedRecords(result, ref), expected)
  assert.deepEqual(tableMembers(result.entries).map(m => m.gender), ['male','male','female','',''])
})
test('Excel multi-sheet selection combines jobs, honors true date cells and excludes hidden sheets', async () => {
  const book = XLSX.utils.book_new()
  for (const [name, a, b] of [['扫地','甲、乙','丁'],['拖地','丙','戊'],['旧班','壹','贰']]) {
    const sheet = XLSX.utils.aoa_to_sheet([['日期','姓名'],[new Date(2026,11,11),a],[new Date(2026,11,12),b]])
    XLSX.utils.book_append_sheet(book, sheet, name)
  }
  XLSX.utils.book_set_sheet_visibility(book, 2, 1)
  const file = new File([XLSX.write(book,{type:'buffer',bookType:'xlsx'})], '任务.xlsx')
  const signal = new AbortController().signal
  const { choice } = await readCleaningRoster(file, signal, { table: true })
  assert.deepEqual(choice.sheets, ['扫地','拖地'])
  const result = await readCleaningRoster(file, signal, { table: true, sheets: choice.sheets })
  assert.deepEqual(datedRecords(result, ref), expected)
})
test('year boundary, invalid calendar dates and empty input', async () => {
  assert.equal(tableDate('1月2日',ref), '2027-01-02')
  assert.equal(tableDate('2026.2.29',ref), null)
  assert.equal(tableDate('周日',ref), '2026-12-13')
  await assert.rejects(read('日期,拖地\n2026/02/30,甲'), /无效/)
  await assert.rejects(read('日期,拖地\n未确定,甲'))
  await assert.rejects(read('日期,拖地\n周一,休息'))
})
test('own export can be re-imported without mistaking metadata for people', async () => {
  const rows = [{ date: ref, section: { roster: { name: '晚间日常清洁' }, lines: [{ name: '拖地', names: ['甲','乙'] }] } }]
  assert.deepEqual(await read(serializeCleaningWeek(rows)), [{ date:ref, job:'拖地', names:['甲','乙'], time:'晚上' }])
})
test('roster is authoritative and never drops absent members or invents missing gender', async () => {
  const roster = [{name:'甲', gender:'male'}, {name:'乙', gender:''}]
  assert.deepEqual(tableMembers([{name:'乙'}],roster),roster)
  assert.throws(() => tableMembers([{name:'丙'}],roster), /不在名单/)
  assert.throws(() => tableMembers([{name:'甲',gender:'female'}],roster), /不一致/)
  assert.throws(() => tableMembers([], [...roster, roster[0]]), /重名/)
  const file = new File(['姓名\n甲\n乙'], '名册.csv')
  const result = await readCleaningRoster(file,new AbortController().signal,{optionalGender:true})
  assert.deepEqual(result.members.map(m => m.gender),['',''])
})
test('undated job columns require an explicit first date before assigning consecutive days', async () => {
  const text = '扫地,拖地\n甲、乙,丙\n丁,戊'
  assert.equal((await parseCleaningTable('表.csv',text)).choice.kind,'firstDay')
  assert.deepEqual(datedRecords(await parseCleaningTable('表.csv',text,{firstDay:'2026-12-11'}),ref),expected)
})
test('prefixed date/person pairs and separate date + time columns', async () => {
  assert.deepEqual(await read('扫地日期,扫地人员,拖地日期,拖地人员\n12.11,甲、乙,12.11,丙\n12.12,丁,12.12,戊'),expected)
  assert.deepEqual(await read('日期,时间,任务,人员\n12/12,下午,扫地,丁'),[{...expected[2],time:'下午'}])
})
