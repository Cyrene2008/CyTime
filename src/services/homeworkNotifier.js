// 作业开始 / 结束提醒。
//
// 约定（不可自定义）：
//   标题：任务开始 / 任务结束，显示 5 秒
//   正文：20 秒，强调 + 置顶，不支持自定义文本
//   同时开始多个作业时并列，只报科目与作业区间，不报具体内容
//   与其它提醒冲突时排队避让：前一条播完才发下一条

import { ccicClient } from './ccic.js'

const TITLE_START = '任务开始'
const TITLE_END = '任务结束'
const TITLE_SECONDS = 5
const CONTENT_SECONDS = 20

const seen = new Set()
let timer = null
let lastTick = 0
let chain = Promise.resolve()
let readHomework = () => []
let isEnabled = () => true

/**
 * 启动作业提醒调度。
 * @param {{ homework: () => Array, enabled: () => boolean }} options
 */
export function startHomeworkNotifier({ homework, enabled } = {}) {
  if (typeof homework === 'function') readHomework = homework
  if (typeof enabled === 'function') isEnabled = enabled
  if (timer) return
  lastTick = Date.now()
  timer = setInterval(tick, 1000)
}

export function stopHomeworkNotifier() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function tick() {
  const now = Date.now()
  const from = lastTick
  lastTick = now

  if (!isEnabled() || !ccicClient.connected) return

  let items = []
  try {
    items = readHomework() || []
  } catch {
    return
  }

  const starts = []
  const dues = []

  for (const item of items) {
    if (!item || item.completed) continue
    const startMs = stampMs(item.startAt)
    const dueMs = stampMs(item.dueAt)
    if (Number.isFinite(startMs) && startMs > from && startMs <= now) {
      const key = `${item.id}:start:${startMs}`
      if (!seen.has(key)) {
        seen.add(key)
        starts.push(item)
      }
    }
    if (Number.isFinite(dueMs) && dueMs > from && dueMs <= now) {
      const key = `${item.id}:due:${dueMs}`
      if (!seen.has(key)) {
        seen.add(key)
        dues.push(item)
      }
    }
  }

  // 先收尾再开场：同一时刻既有结束又有开始时，开始的那条会排在结束之后。
  if (dues.length) enqueue(TITLE_END, buildEndText(dues))
  if (starts.length) enqueue(TITLE_START, buildStartText(starts))
}

function enqueue(title, content) {
  chain = chain
    .then(async () => {
      if (!content || !ccicClient.connected) return
      try {
        const payload = {
          title,
          titleDuration: TITLE_SECONDS,
          content,
          contentDuration: CONTENT_SECONDS,
          emphasize: true,
          topmost: true,
          wait: true
        }

        if (ccicClient.transport === 'uri') {
          // URI 没有播放回执，给一个固定间隔避免把请求挤在一起。
          await ccicClient.notifyViaUri(payload)
          await new Promise(resolve => setTimeout(resolve, 400))
        } else {
          await ccicClient.notify(payload)
        }
      } catch (error) {
        console.warn('[ccic] 作业提醒发送失败:', error)
      }
    })
    .catch(() => {})
}

function buildStartText(items) {
  const parts = items.map(item => {
    const range = formatRange(item.startAt, item.dueAt)
    const subject = subjectLabel(item)
    return range ? `${subject}作业「${range}」` : `${subject}作业`
  })
  return `${parts.join('和')}开始啦♪`
}

function buildEndText(items) {
  return `${items.map(item => `${subjectLabel(item)}作业`).join('、')} 结束啦♪`
}

function subjectLabel(item) {
  const subject = String(item?.subject || '').trim()
  return subject || '未命名科目'
}

function formatRange(startAt, dueAt) {
  const start = parseStamp(startAt)
  const due = parseStamp(dueAt)
  if (!start) return ''
  if (!due) return clock(start)
  if (sameDay(start, due)) return `${clock(start)}-${clock(due)}`
  return `${dateClock(start)}-${dateClock(due)}`
}

function stampMs(value) {
  const stamp = parseStamp(value)
  return stamp ? new Date(stamp.year, stamp.month - 1, stamp.day, stamp.hour, stamp.minute).getTime() : NaN
}

function parseStamp(value) {
  const text = String(value || '')
  const [date = '', time = ''] = text.split('T')
  const [year, month, day] = date.split('-').map(Number)
  if (!year || !month || !day) return null
  const [hour = 0, minute = 0] = time.split(':').map(Number)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  return { year, month, day, hour, minute }
}

function sameDay(a, b) {
  return a.year === b.year && a.month === b.month && a.day === b.day
}

const pad = value => String(value).padStart(2, '0')

function clock(stamp) {
  return `${pad(stamp.hour)}:${pad(stamp.minute)}`
}

function dateClock(stamp) {
  return `${pad(stamp.month)}-${pad(stamp.day)} ${clock(stamp)}`
}
