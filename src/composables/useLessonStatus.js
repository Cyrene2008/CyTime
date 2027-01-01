import { computed } from 'vue'
import { useContentStore } from '../stores/content'
import { lessonStatusAt, lessonTimelineForDate } from '../services/schedule'
import { formatDate } from '../utils/time'

export function useLessonStatus(date) {
  const contentStore = useContentStore()
  const day = computed(() => formatDate(date.value))
  const timeline = computed(() => lessonTimelineForDate(
    contentStore.content.schedule, new Date(`${day.value}T12:00:00`), contentStore.content.scheduleWeekOne
  ))
  const status = computed(() => lessonStatusAt(timeline.value, date.value))
  return {
    currentLesson: computed(() => status.value.currentLesson),
    nextLesson: computed(() => status.value.nextLesson),
    breakCountdown: computed(() => status.value.breakCountdown)
  }
}
