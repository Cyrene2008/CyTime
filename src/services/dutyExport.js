import { serializeCsv } from '../utils/csv.js'
import { weekdayIndex } from './duty.js'

const textCell = value => /^\s*[=+@-]/.test(value) ? `'${value}` : value
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function serializeDutyPreview(roster, rows, members) {
  const cleaning = roster.mode === 'cleaning'
  const byId = new Map(members.map(member => [member.id, member.name]))
  return serializeCsv([
    ['日期', '星期', '名单', cleaning ? '时段' : '轮换次数', '任务', '人员', '安排'],
    ...rows.flatMap(row => row.lines.map(line => [
      row.date, weekdays[weekdayIndex(row.date)] || '', textCell(roster.name),
      cleaning ? line.time || '' : roster.mode === 'manual' ? '' : row.occurrence + 1, textCell(line.job || line.name),
      textCell((line.names || line.memberIds.map(id => byId.get(id) || '—')).join('、')),
      line.extra ? '临时任务' : line.overridden ? '单日调整' : roster.mode === 'manual' || row.manual ? '手动指定' : roster.mode === 'cleaning' ? '自主排班' : '自动轮换'
    ]))
  ])
}

export function serializeDutyStats(roster, rows) {
  return serializeCsv([
    ['名单', '姓名', '次数', '任务明细'],
    ...rows.map(row => [textCell(roster.name), textCell(row.member.name), row.total, textCell(Object.entries(row.chores).map(([name, count]) => `${name}×${count}`).join(' · '))])
  ])
}

export function serializeCleaningWeek(rows) {
  return serializeCsv([['日期', '星期', '班次', '任务', '人员'], ...rows.flatMap(({ date, section }) =>
    section.lines.map(line => {
      const names = line.names.join('、')
      return [date, weekdays[weekdayIndex(date)], textCell(section.roster.name), textCell(line.name), textCell(names)]
    }))])
}
