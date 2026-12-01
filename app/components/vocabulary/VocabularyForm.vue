<script setup>
import { computed, ref, watch } from 'vue'
import { Check, Plus, X } from '@lucide/vue'

const props = defineProps({
  initialValue: { type: Object, default: null },
  saving: Boolean,
  saveError: { type: String, default: '' },
})
const emit = defineEmits(['save', 'cancel'])

const language = ref(props.initialValue?.language || 'EN')
const word = ref(props.initialValue?.word || '')
const partOfSpeech = ref(props.initialValue?.part_of_speech || 'NOUN')
const definition = ref(props.initialValue?.definition || '')
const synonyms = ref([...(props.initialValue?.synonyms || [])])
const exampleSentence = ref(props.initialValue?.example_sentence || '')
const synonymInput = ref('')

const initialNormalized = () => ({
  language: props.initialValue?.language || 'EN',
  word: props.initialValue?.word || '',
  partOfSpeech: props.initialValue?.part_of_speech || 'NOUN',
  definition: props.initialValue?.definition || '',
  synonyms: [...(props.initialValue?.synonyms || [])].map(item => String(item).trim()).filter(Boolean),
  exampleSentence: props.initialValue?.example_sentence || '',
})
const initialValue = ref(initialNormalized())

watch(() => props.initialValue, () => {
  if (!props.initialValue) return
  initialValue.value = initialNormalized()
  language.value = initialValue.value.language
  word.value = initialValue.value.word
  partOfSpeech.value = initialValue.value.partOfSpeech
  definition.value = initialValue.value.definition
  synonyms.value = [...initialValue.value.synonyms]
  exampleSentence.value = initialValue.value.exampleSentence
})

const normalizedSynonyms = computed(() => {
  const seen = new Set()
  return synonyms.value.map(item => String(item).trim()).filter(item => {
    const key = item.toLowerCase()
    if (!item || seen.has(key)) return false
    seen.add(key)
    return true
  })
})
const dirty = computed(() => {
  const current = {
    language: language.value,
    word: word.value,
    partOfSpeech: partOfSpeech.value,
    definition: definition.value,
    synonyms: normalizedSynonyms.value,
    exampleSentence: exampleSentence.value,
  }
  return JSON.stringify(current) !== JSON.stringify({
    language: initialValue.value.language,
    word: initialValue.value.word,
    partOfSpeech: initialValue.value.partOfSpeech,
    definition: initialValue.value.definition,
    synonyms: [...initialValue.value.synonyms].map(item => String(item).trim()).filter(Boolean),
    exampleSentence: initialValue.value.exampleSentence,
  })
})
const partOptions = computed(() => language.value === 'EN'
  ? [['VERB', 'Verb'], ['NOUN', 'Noun'], ['ADJ', 'Adjective (Adj.)'], ['ADV', 'Adverb (Adv.)']]
  : [['VERB', 'Kata Kerja'], ['NOUN', 'Kata Benda'], ['ADJ', 'Kata Sifat'], ['ADV', 'Kata Keterangan']])

watch(language, () => {
  if (!partOptions.value.some(([value]) => value === partOfSpeech.value)) {
    partOfSpeech.value = 'NOUN'
  }
})

function addSynonym() {
  const value = synonymInput.value.trim()
  if (!value) return
  const exists = synonyms.value.some(item => String(item).trim().toLowerCase() === value.toLowerCase())
  if (!exists) synonyms.value.push(value)
  synonymInput.value = ''
}
function removeSynonym(index) {
  synonyms.value.splice(index, 1)
}
function submit() {
  emit('save', {
    language: language.value,
    word: word.value.trim(),
    part_of_speech: partOfSpeech.value,
    definition: definition.value.trim(),
    synonyms: normalizedSynonyms.value,
    example_sentence: exampleSentence.value.trim(),
  })
}

defineExpose({ dirty, resetDirty: () => {
  initialValue.value = {
    language: language.value,
    word: word.value,
    partOfSpeech: partOfSpeech.value,
    definition: definition.value,
    synonyms: [...normalizedSynonyms.value],
    exampleSentence: exampleSentence.value,
  }
} })
</script>

<template>
  <form class="flex flex-col gap-3 pb-8" @submit.prevent="submit">
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <h2 class="mb-3 font-condensed text-lg font-bold uppercase text-ink">A. Bahasa</h2>
      <div class="grid grid-cols-2 gap-2">
        <button v-for="option in [['EN', 'ENGLISH'], ['ID', 'INDONESIA']]" :key="option[0]" type="button" :aria-pressed="language === option[0]" class="h-11 rounded-lg border text-xs font-bold uppercase" :class="language === option[0] ? 'border-2 border-ink bg-manga-red-soft text-manga-red-dark manga-shadow-sm' : 'border-ink/25 bg-paper text-ink-muted'" @click="language = option[0]">
          {{ option[1] }}
        </button>
      </div>
    </section>
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <label class="block text-xs font-bold uppercase text-ink">B. Kata
        <input v-model="word" required type="text" class="mt-2 h-11 w-full rounded-lg border-2 border-ink/30 bg-paper px-3 text-sm normal-case focus:border-primary focus:outline-none">
      </label>
    </section>
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <h2 class="mb-3 font-condensed text-lg font-bold uppercase text-ink">C. Kelas Kata</h2>
      <div class="grid grid-cols-2 gap-2">
        <label v-for="[value, label] in partOptions" :key="value" class="flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs font-bold" :class="partOfSpeech === value ? 'border-2 border-ink bg-manga-red-soft text-manga-red-dark shadow-[1.5px_1.5px_0_#171717]' : 'border-ink/20 bg-paper text-ink-muted'">
          <span>{{ label }}</span>
          <input v-model="partOfSpeech" type="radio" :value="value" class="h-4 w-4 accent-primary">
        </label>
      </div>
    </section>
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <label class="block text-xs font-bold uppercase text-ink">D. Arti / Definisi
        <textarea v-model="definition" required rows="4" class="mt-2 w-full resize-y rounded-lg border-2 border-ink/30 bg-paper px-3 py-2 text-sm normal-case focus:border-primary focus:outline-none"></textarea>
      </label>
    </section>
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <h2 class="mb-3 font-condensed text-lg font-bold uppercase text-ink">E. Sinonim</h2>
      <div class="flex gap-2">
        <input v-model="synonymInput" type="text" placeholder="Tambahkan sinonim" class="h-11 min-w-0 flex-1 rounded-lg border-2 border-ink/30 bg-paper px-3 text-sm" @keydown.enter.prevent="addSynonym">
        <button type="button" aria-label="Tambah sinonim" class="flex h-11 w-11 items-center justify-center rounded-lg border-2 border-ink bg-primary text-on-primary manga-shadow-sm" @click="addSynonym"><Plus class="h-5 w-5" /></button>
      </div>
      <div v-if="synonyms.length" class="mt-3 flex flex-wrap gap-2">
        <span v-for="(synonym, index) in synonyms" :key="`${synonym}-${index}`" class="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-manga-red-soft px-2.5 py-1 text-xs font-bold text-manga-red-dark">
          {{ synonym }} <button type="button" :aria-label="`Hapus sinonim ${synonym}`" @click="removeSynonym(index)"><X class="h-3.5 w-3.5" /></button>
        </span>
      </div>
    </section>
    <section class="rounded-lg border border-ink/20 bg-surface p-3">
      <label class="block text-xs font-bold uppercase text-ink">F. Contoh Kalimat <span class="font-normal normal-case text-ink-muted">(Opsional)</span>
        <textarea v-model="exampleSentence" rows="4" class="mt-2 w-full resize-y rounded-lg border-2 border-ink/30 bg-paper px-3 py-2 text-sm normal-case focus:border-primary focus:outline-none"></textarea>
      </label>
    </section>
    <p v-if="saveError" class="rounded-lg border border-error/30 bg-error-container p-3 text-sm text-on-error-container" role="alert">{{ saveError }}</p>
    <button type="submit" :disabled="saving" class="flex h-12 items-center justify-center gap-2 rounded-xl border-2 border-ink bg-primary px-4 font-condensed text-lg font-bold uppercase tracking-wide text-on-primary manga-shadow disabled:cursor-not-allowed disabled:opacity-60">
      <span v-if="saving" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"></span>
      <Check v-else class="h-5 w-5" />
      {{ saving ? 'Memuat...' : 'Simpan Kosakata' }}
    </button>
    <button type="button" class="h-11 rounded-xl border-2 border-ink bg-surface font-condensed font-bold uppercase tracking-wide text-ink" :disabled="saving" @click="emit('cancel')">Batal</button>
  </form>
</template>
