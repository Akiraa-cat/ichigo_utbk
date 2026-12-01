import { createError, defineEventHandler, getRouterParam } from 'h3'
import { callAppsScript } from '../../utils/apps-script.js'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Vocabulary ID wajib diisi.' })
  return callAppsScript(event, 'getVocabulary', { vocabulary_id: id })
})
