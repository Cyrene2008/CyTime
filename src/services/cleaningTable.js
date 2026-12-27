import { dateAdd, isDateString, weekdayIndex } from '../utils/dutyDate.js'
import { parseCsvRows } from '../utils/csv.js'
import { decodeRoster, normalizeGender, workbookFile } from '../utils/dutyRoster.js'
import { checkRules, periods, weekOrder } from './cleaningRules.js'

const text = value => String(value ?? '').trim()
const key = value => text(value).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const dates = /^(?:值日|清洁|排班|劳动|工作)?(?:日期|时间|星期|周几|日子|date|day|日期[\\/、]星期)$/
const jobs = /^(?:工作|清洁|值日|劳动|卫生)?(?:岗位|内容|任务|项目|分工|区域|事项|类别|工种|job|task|duty|role)$/
const people = /^(?:负责|值日|清洁|值班|安排|学生|同学|组员)?(?:人员|名单|姓名|名字|人|成员|同学|学生|name|names|person|people)\d*$|^(?:值日生|负责人|值日|组员|值班|安排人员)$/
const timeHeaders = /^(?:班次|时段|时间|时间段|shift|名单)$/
const ignored = /^(?:周次|周数|星期几|序号|编号|性别|班级|工号|学号|轮换次数|小组|组别|备注.*|说明.*|状态|安排|检查.*|得分|评分|人数|总计|周|#|id|note.*|sex|gender)$/
const empty = /^(?:[-—/～]+|无|空|休息|放假|待定|免做|暂无|待指定|机动|不排班|无需|无安排)$/
const week = /^(?:星期|周|礼拜)([日天一二三四五六1-7])$/
const cleanDate = value => key(value).replace(/\(?(?:周|星期)[日天一二三四五六]\)?$/, match => key(value) === match ? match : '').replace(/(?:早上|上午|中午|下午|晚上|晚间)$/, '')
const calendar = /^(?:(\d{4})[-年./])?(\d{1,2})[-月./](\d{1,2})[日号]?$/
const looksDate = v => week.test(cleanDate(v)) || calendar.test(cleanDate(v)) || /^\d{8}$/.test(key(v))

export function tableDate(raw, reference) {
  const value = cleanDate(raw)
  if (!isDateString(reference)) throw new Error('请选择有效的接续日期')
  const w = value.match(week)?.[1]
  if (w) {
    const day = /^[1-7]$/.test(w) ? +w % 7 : '日一二三四五六'.indexOf(w === '天' ? '日' : w)
    return dateAdd(reference, (day + 6) % 7 - (weekdayIndex(reference) + 6) % 7)
  }
  const parsed = value.match(calendar) || value.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!parsed) return null
  const [, year, month, day] = parsed
  const y = Number(reference.slice(0, 4))
  const candidates = (year ? [year] : [y, y - 1, y + 1])
    .map(n => [String(n).padStart(4, '0'), month.padStart(2, '0'), day.padStart(2, '0')].join('-'))
    .filter(isDateString)
  const distance = d => Math.abs(Date.parse(d) - Date.parse(reference))
  return candidates.sort((a, b) => distance(a) - distance(b))[0] || null
}

function shift(value) {
  const str = key(value)
  return periods.find(t => str.includes(t)) || (/晚/.test(str) ? '晚上' : /晨|早/.test(str) ? '早上' : '')
}
function title(value) {
  return text(value).replace(/^(?:清洁岗位|清洁项目|任务|岗位|项目)\s*[:：]\s*/, '')
    .replace(/^(?:早上|上午|中午|下午|晚上|晚间)[·:：\s-]*/, '').replace(/[（(]\d+人[）)]$/, '').trim()
}
function extractNames(value) {
  const result = []
  for (let part of text(value).split(/[、,，;；\n\r\/／|＋+&]+/u)) {
    part = part.trim()
    if (!part || empty.test(part)) continue
    // Space-separated Chinese names are common. Preserve spaces in Latin names.
    for (const entry of /\p{Script=Han}/u.test(part) ? part.replace(/\s+([（(][男女]生?[）)])/g, '$1').split(/\s+/) : [part]) {
      const gender = entry.match(/[（(](男生?|女生?|[MF])[）)]$/i)
      const name = gender ? entry.slice(0, -gender[0].length).trim() : entry
      if (!name || empty.test(name)) continue
      if (/^[=+@-]|^\d+$|^第?\d+组$/.test(name) || looksDate(name)) throw new Error(`「${name}」无法确认为姓名，请填写实际人员`)
      result.push({ name, gender: normalizeGender(gender?.[1]) })
    }
  }
  return result
}

// Keep the original date token until confirmation: changing the reference
// week/year in the preview must also change all inferred dates.
export function readTableRows(rows, sheet = '') {
  const entries = []
  let blocks = []
  let section = ''
  const issues = []
  const warn = (i, msg) => issues.push(`${sheet} 第 ${rows[i].sourceRow || i + 1} 行：${msg}`)
  function add(i, date, task, cell, period, gender = '') {
    if (!text(cell) || empty.test(text(cell))) return
    if (!looksDate(date) || !title(task)) return warn(i, '缺少日期或岗位')
    const list = extractNames(cell)
    for (const person of list) entries.push({
      raw: text(date), job: title(task), time: shift(period) || shift(task) || shift(date),
      name: person.name, gender: person.gender || normalizeGender(gender)
    })
  }
  for (const [i, row] of rows.entries()) {
    const fields = Array.from(row, key)
    const used = fields.flatMap((v, j) => v ? [j] : [])
    if (!used.length) continue
    if (/^(?:合计|总计|说明|备注|注[:：])/.test(fields[used[0]])) continue
    const dateCols = used.filter(j => dates.test(fields[j]) || /.+日期$/.test(fields[j]))
    const inlineDates = used.filter(j => looksDate(row[j]))
    // Header dates with job names down the left edge.
    if (inlineDates.length && inlineDates[0] > 0 && !looksDate(row[0]) &&
      (jobs.test(fields[0]) || !fields[0] || /日期|星期|岗位|项目|任务/.test(fields[0]))) {
      blocks = [{ horizontal: inlineDates, header: row }]
      continue
    }
    if (used.length === 1 && !inlineDates.length && !dateCols.length && !people.test(fields[used[0]])) {
      section = text(row[used[0]])
      blocks = []
      continue
    }
    if (dateCols.length) {
      const primary = dateCols.filter(j => !/^(星期|周几)$/.test(fields[j]))
      const starts = primary.length ? primary : dateCols
      if (starts.some(j => fields[j] === '日期') && starts.some(j => fields[j] === '时间') &&
          rows[i+1]?.some((v, j) => fields[j] === '时间' && shift(v))) {
        starts.splice(starts.findIndex(j => fields[j] === '时间'), 1)
      }
      blocks = starts.map((d, idx) => {
        const cols = used.filter(j => j >= (idx ? d : 0) && j < (starts[idx + 1] ?? row.length) && (!dateCols.includes(j) || (!starts.includes(j) && fields[j] === '时间')))
        const job = cols.find(j => jobs.test(fields[j]))
        // Old exports used 名单 as a shift. New exports have a separate 时段.
        // A lone 名单 alongside a task is a list of people, never a roster label.
        const rosterColumn = cols.some(j => fields[j] !== '名单' && people.test(fields[j]))
          ? cols.find(j => fields[j] === '名单') : undefined
        const time = cols.find(j => fields[j] !== '名单' && timeHeaders.test(fields[j])) ?? rosterColumn
        const gender = cols.find(j => /^(?:性别|gender|sex)$/.test(fields[j]))
        const cells = cols.filter(j => j !== job && j !== time && j !== rosterColumn && !ignored.test(fields[j]))
        const named = cells.filter(j => people.test(fields[j]))
        const prior = rows[i - 1] || []
        const prefix = text(row[d]).replace(/日期$/, '')
        const group = (dates.test(fields[d]) ? '' : prefix) || text(prior[d] || prior[cells[0]]) || section || sheet
        return { d, job, time, gender, header: row, cells: named.length && job !== undefined ? named : cells, group, last: '', task: '' }
      })
      continue
    }
    // A row of grouped job headings may span pairs of date/name columns.
    if (!inlineDates.length && rows[i + 1]?.some(v => dates.test(key(v))) && used.length > 1) {
      blocks = []
      continue
    }
    if (!blocks.length && inlineDates[0] === 0) {
      // Headerless records, or a job title followed by date/name pairs.
      const single = section || (sheet && !/^sheet\d*$/i.test(sheet) && used.length === 2 ? sheet : '')
      if (used.length >= (single ? 2 : 3)) {
        for (const c of used.slice(single ? 1 : 2)) add(i, row[0], single || row[1], row[c])
      } else warn(i, '请在人员列上方标明岗位')
      continue
    }
    if (!blocks.length) {
      if (entries.length || used.length > 1) warn(i, '未识别的表头或数据')
      continue
    }
    for (const b of blocks) {
      if (b.horizontal) {
        for (const c of b.horizontal) add(i, b.header[c], row[0], row[c])
        continue
      }
      if (fields[b.d]) b.last = row[b.d]
      if (text(row[b.job])) b.task = row[b.job]
      for (const c of b.cells) {
        const label = text(b.header[c]).replace(/(?:人员|姓名|负责人)$/, '')
        const job = b.job !== undefined ? b.task : people.test(key(b.header[c])) ? b.group : label
        add(i, b.last, job, row[c], row[b.time], row[b.gender])
      }
      if (!b.cells.length) warn(i, '未识别人员列')
    }
  }
  return { entries, issues }
}

function workbookRows(sheet, XLSX, date1904) {
  const rows = new Map()
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith('!') || cell.v == null || cell.v === '') continue
    const { r, c } = XLSX.utils.decode_cell(address)
    const row = rows.get(r) || []
    row.sourceRow = r + 1
    const date = cell.t === 'n' && XLSX.SSF.is_date(cell.z || '') && XLSX.SSF.parse_date_code(cell.v, { date1904 })
    row[c] = date ? `${date.y}-${date.m}-${date.d}` : XLSX.utils.format_cell(cell)
    rows.set(r, row)
  }
  return [...rows.values()].sort((a, b) => a.sourceRow - b.sourceRow)
}

export async function parseCleaningTable(name, input, selection = {}) {
  let tables
  if (workbookFile(name)) {
    const xlsxModule = await import('xlsx')
    const XLSX = xlsxModule.SSF ? xlsxModule : xlsxModule.default
    const book = XLSX.read(input, { type: 'array', cellNF: true })
    const visible = book.SheetNames.filter((n, i) => !book.Workbook?.Sheets?.[i]?.Hidden)
    if (visible.length > 1 && !selection.sheets) return { choice: { kind: 'tables', sheets: visible } }
    tables = visible.filter(n => !selection.sheets || selection.sheets.includes(n)).map(n =>
      [n, workbookRows(book.Sheets[n], XLSX, Boolean(book.Workbook?.WBProps?.date1904))])
  } else {
    const data = (typeof input === 'string' ? input : decodeRoster(new Uint8Array(input))).replace(/^\uFEFF/, '')
    const directive = data.match(/^sep=([;,\t])\r?\n/i)
    const body = directive ? data.slice(directive[0].length) : data
    const delimiter = directive?.[1] || (/\.tsv$/i.test(name) ? '\t' : [',','\t',';'].map(d =>
      ({ d, score: body.split(/\r?\n/, 30).filter(line => line.includes(d)).length })).sort((a,b) => b.score - a.score)[0].d)
    tables = [['', parseCsvRows(body, delimiter, true)]]
  }
  const result = { name: name.replace(/\.[^.]+$/, ''), entries: [], issues: [] }
  for (const [sheet, rows] of tables) {
    let data = rows
    const populated = rows.filter(row => row.some(v => text(v)))
    if (populated.length > 1 && !populated.some(row => row.some(v => looksDate(v) || dates.test(key(v)) || /.+日期$/.test(key(v))))) {
      const headers = populated[0].filter(v => text(v))
      if (headers.some(v => jobs.test(key(v)) || people.test(key(v)))) throw new Error('表中缺少值日日期，请增加日期列')
      if (!selection.firstDay) return { choice: { kind: 'firstDay', headers, count: populated.length - 1 } }
      if (!isDateString(selection.firstDay)) throw new Error('请选择第一行的日期')
      data = populated.map((row, i) => [i ? dateAdd(selection.firstDay, i - 1) : '日期', ...row])
    }
    const { entries, issues } = readTableRows(data, sheet)
    if (!entries.length) throw new Error(`「${sheet || name}」未识别到排班。请添加“日期、岗位、人员”表头或用岗位名作列标题。`)
    result.entries = result.entries.concat(entries)
    result.issues = result.issues.concat(issues)
  }
  if (!result.entries.length) throw new Error('请选择至少一个排班工作表')
  return result
}

export function datedRecords(table, reference) {
  if (table.issues.length) throw new Error(table.issues.slice(0, 3).join('。'))
  const groups = new Map()
  for (const { raw, time, job, name } of table.entries) {
    const date = tableDate(raw, reference)
    if (!date) throw new Error(`「${raw}」日期无效，请检查年份、月份和日期`)
    const id = JSON.stringify([date, time, job])
    if (!groups.has(id)) groups.set(id, { date, time, job, names: [] })
    const line = groups.get(id)
    if (!line.names.includes(name)) line.names.push(name)
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || periods.indexOf(a.time) - periods.indexOf(b.time))
}

// Infer the latest observed staffing for each weekday and period. Never infer
// a restriction from the gender of a person who did that job in the past.
export function rulesFromRecords(records) {
  const days = new Map()
  for (const line of records) {
    const day = weekdayIndex(line.date)
    const time = line.time || '晚上'
    const k = day + time
    if (days.get(k)?.date !== line.date) days.set(k, { day, time, date: line.date, jobs: new Map() })
    const jobs = days.get(k).jobs
    jobs.set(line.job, (jobs.get(line.job) || 0) + line.names.length)
  }
  const groups = new Map()
  for (const row of days.values()) {
    const jobs = [...row.jobs].map(([name, count]) => ({ name, count, gender: 'any' }))
    const k = JSON.stringify([row.time, jobs])
    if (!groups.has(k)) groups.set(k, { time: row.time, days: [], title: '', jobs })
    groups.get(k).days.push(row.day)
  }
  const rules = [...groups.values()]
  for (const rule of rules) rule.days = weekOrder.filter(d => rule.days.includes(d))
  checkRules(rules)
  return rules
}
