// The old interval remains the minimum for each entry. The speed is a
// classroom preference, not a measured writing speed for individual pupils.
export function homeworkPageMs(items, minimum = 10, speed = 30) {
  const floor = Math.min(60, Math.max(3, Number(minimum) || 10))
  const perMinute = Math.min(60, Math.max(10, Number(speed) || 30))
  let seconds = 0
  for (const item of items) {
    const chars = Array.from(`${item.subject || ''}${item.content || ''}`.replace(/\s/gu, '')).length
    seconds += Math.max(floor, chars * 1.5 * 60 / perMinute)
  }
  return Math.min(2147483647, Math.ceil(seconds) * 1000)
}
