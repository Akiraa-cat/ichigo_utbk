export function splitVocabularyText(text, word) {
  const source = String(text || '')
  const term = String(word || '').trim()
  if (!source || !term) return [source]

  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?=$|[^A-Za-z0-9])`, 'gi')
  const parts = []
  let lastIndex = 0
  let match

  while ((match = regex.exec(source)) !== null) {
    const start = match.index + match[1].length
    if (start > lastIndex) parts.push({ text: source.slice(lastIndex, start), highlight: false })
    parts.push({ text: source.slice(start, start + match[2].length), highlight: true })
    lastIndex = start + match[2].length
    if (match[0].length === 0) regex.lastIndex++
  }
  if (lastIndex < source.length) parts.push({ text: source.slice(lastIndex), highlight: false })
  return parts
}
