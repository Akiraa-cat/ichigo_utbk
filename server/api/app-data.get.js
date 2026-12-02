import { createError, defineEventHandler, send, setHeader } from 'h3'
import { callAppsScript } from '../utils/apps-script.js'

export default defineEventHandler(async (event) => {
  const startedAt = Date.now()
  try {
    const data = await callAppsScript(event, 'getAppData')

    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      !data.settings ||
      typeof data.settings !== 'object' ||
      Array.isArray(data.settings) ||
      ![data.applications, data.tryouts, data.sessions, data.activityTypes, data.schedules]
        .every(Array.isArray) ||
      !data.sessions.every((session) => Array.isArray(session.subtests))
    ) {
      throw createError({
        statusCode: 502,
        statusMessage: 'Google Apps Script mengirim data dengan format yang tidak sesuai.',
      })
    }

    const serializationStartedAt = Date.now()
    const responseBody = JSON.stringify(data)
    const serializationDuration = Date.now() - serializationStartedAt
    const responseBytes = Buffer.byteLength(responseBody, 'utf8')
    event.node.res.once('finish', () => {
      console.info('[APP-DATA]', JSON.stringify({
        status: 'success',
        total_duration_ms: Date.now() - startedAt,
        serialization_duration_ms: serializationDuration,
        response_bytes: responseBytes,
        apps_script_actions: 1
      }))
    })

    setHeader(event, 'content-type', 'application/json; charset=utf-8')
    return send(event, responseBody)
  } catch (error) {
    console.warn('[APP-DATA]', JSON.stringify({
      status: 'error',
      total_duration_ms: Date.now() - startedAt
    }))
    throw error
  }
})
