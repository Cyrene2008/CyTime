<script setup>
import { computed, ref, useId, watch } from 'vue'
import { isImportantDate } from '../services/importantDays'

const props = defineProps({
  modelValue: { type: String, default: '' },
  label: { type: String, required: true },
  required: Boolean,
  invalid: Boolean
})
const emit = defineEmits(['update:modelValue', 'change'])
const id = useId()
const input = ref(null)
const text = ref(props.modelValue)
const invalidText = ref(false)
const pickerValue = computed(() => isImportantDate(text.value) ? text.value : '')

defineExpose({ focus: () => input.value?.focus() })

watch(() => props.modelValue, value => {
  text.value = value
  invalidText.value = false
})

function updateText(value) {
  text.value = value
  invalidText.value = false
  emit('update:modelValue', value)
}

function commitText() {
  const value = text.value.trim()
  if (value && !isImportantDate(value)) {
    invalidText.value = true
    return
  }
  if (value !== text.value) updateText(value)
  emit('change', value)
}

function chooseDate(value) {
  if (value === '' ? props.required : !isImportantDate(value)) return
  updateText(value)
  emit('change', value)
}
</script>

<template>
  <div class="fluent-date-field">
    <label :for="id">{{ label }}</label>
    <div class="date-entry">
      <input :id="id" ref="input" :value="text" type="text" maxlength="10" placeholder="YYYY-MM-DD"
        autocomplete="off" spellcheck="false" :required="required" :aria-invalid="invalid || invalidText || undefined"
        :aria-describedby="invalidText && !required ? `${id}-hint` : undefined"
        @input="updateText($event.target.value)" @change="commitText" />
      <FluentCalendarDatePicker class="compact-date" :label="`打开${label}日历`" :model-value="pickerValue" min="0001-01-01" max="9999-12-31"
        @update:model-value="chooseDate" />
    </div>
    <small v-if="invalidText && !required" :id="`${id}-hint`" role="alert">请输入有效日期，格式为 YYYY-MM-DD。</small>
  </div>
</template>

<style scoped>
.fluent-date-field { display: grid; gap: 5px; min-width: 0; color: var(--text-secondary); font-size: 12px; }
.date-entry { display: grid; grid-template-columns: minmax(0, 1fr) 38px; gap: 4px; min-width: 0; }
.date-entry input {
  box-sizing: border-box; min-width: 0; width: 100%; min-height: 38px; padding: 0 9px;
  border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--bg-card-solid);
  color: var(--text-primary); font: inherit; font-variant-numeric: tabular-nums;
}
.date-entry :deep(.calendar-date-picker-input) { box-sizing: border-box; height: 38px; justify-content: center; padding: 0; }
.date-entry :deep(.input-text) { display: none; }
.date-entry :deep(.input-icon) { margin-right: 0; }
.date-entry input:focus-visible, .date-entry :deep(.calendar-date-picker-input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
