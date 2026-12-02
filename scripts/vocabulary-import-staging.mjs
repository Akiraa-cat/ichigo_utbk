import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { parseVocabularyCsv, VOCABULARY_IMPORT_CONFIG } from '../app/utils/vocabularyCsv.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDirectory = path.join(root, 'document')
const legacyFixtureNames = ['tes1.csv', 'tes25.csv', 'tes50.csv', 'dup.csv']
const additionalFixtureNames = ['invalid.csv', 'edge-case.csv', 'unicode.csv', 'language.csv']
const additionalOnly = process.argv.includes('--additional-edge-cases')
const fixtureNames = additionalOnly ? additionalFixtureNames : legacyFixtureNames
const sourcePath = path.join(root, 'Code.gs')
const vocabularyHeaders = [
  'vocabulary_id', 'language', 'word', 'part_of_speech', 'definition',
  'example_sentence', 'created_at', 'updated_at',
]
const synonymHeaders = [
  'synonym_id', 'vocabulary_id', 'synonym', 'sort_order', 'created_at',
]
const importIdHeaders = [
  'request_id', 'action', 'payload_hash', 'status', 'entity_id',
  'created_at', 'updated_at',
]
const batchHeaders = [
  'import_id', 'batch_number', 'payload_hash', 'status', 'state_json',
  'created_at', 'updated_at',
]

class MemorySheet {
  constructor(name, writeLog, readLog, headers = []) {
    this.name = name
    this.writeLog = writeLog
    this.readLog = readLog
    this.grid = [[], [], [], headers.slice()]
    this.hidden = false
    this.failNextSetValues = false
  }

  getName() {
    return this.name
  }

  getLastColumn() {
    return this.grid[3].length
  }

  getLastRow() {
    for (let index = this.grid.length - 1; index >= 0; index--) {
      if (this.grid[index]?.some(value => value !== '' && value !== null && value !== undefined)) {
        return index + 1
      }
    }
    return 0
  }

  getRange(row, column, numRows, numColumns) {
    const sheet = this
    const readRange = () => {
      const values = Array.from({ length: numRows }, (_, rowOffset) => {
        const sourceRow = sheet.grid[row - 1 + rowOffset] || []
        return Array.from(
          { length: numColumns },
          (_, columnOffset) => sourceRow[column - 1 + columnOffset] ?? '',
        )
      })
      sheet.readLog.push({ sheet: sheet.name, row, column, numRows, numColumns })
      return values
    }

    return {
      getValues: readRange,
      getDisplayValues: () => readRange().map(values => values.map(value => String(value ?? ''))),
      setValues(values) {
        if (sheet.failNextSetValues) {
          sheet.failNextSetValues = false
          throw new Error('Staging write failure')
        }
        values.forEach((valuesRow, rowOffset) => {
          const targetIndex = row - 1 + rowOffset
          if (!sheet.grid[targetIndex]) sheet.grid[targetIndex] = []
          valuesRow.forEach((value, columnOffset) => {
            sheet.grid[targetIndex][column - 1 + columnOffset] = value
          })
        })
        sheet.writeLog.push({ sheet: sheet.name, row, rows: values.length })
        return this
      },
    }
  }

  records() {
    return this.grid.slice(4).filter(row => row?.some(value => value !== ''))
  }

  isSheetHidden() {
    return this.hidden
  }

  hideSheet() {
    this.hidden = true
    return this
  }
}

class MemorySpreadsheet {
  constructor(writeLog, readLog) {
    this.writeLog = writeLog
    this.readLog = readLog
    this.sheets = [
      new MemorySheet('vocabularies', writeLog, readLog, vocabularyHeaders),
      new MemorySheet('vocabulary_synonyms', writeLog, readLog, synonymHeaders),
    ]
  }

  getSheetByName(name) {
    return this.sheets.find(sheet => sheet.getName() === name) || null
  }

  getSheets() {
    return this.sheets.slice()
  }

  insertSheet(name) {
    const sheet = new MemorySheet(name, this.writeLog, this.readLog)
    this.sheets.push(sheet)
    return sheet
  }
}

function createStaging() {
  const writeLog = []
  const readLog = []
  const spreadsheet = new MemorySpreadsheet(writeLog, readLog)
  const timingLogs = []
  let generatedId = 0
  let lockHeld = false
  let lockAcquisitions = 0

  const context = {
    console: { log() {}, info() {}, error() {} },
    SpreadsheetApp: { flush() {} },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(content) {
        return {
          getContent: () => content,
          setMimeType() { return this },
        }
      },
    },
    Utilities: {
      newBlob(content) {
        return { getBytes: () => Buffer.from(content, 'utf8') }
      },
    },
    LockService: {
      getScriptLock() {
        return {
          waitLock() {
            if (lockHeld) throw new Error('Staging lock is already held')
            lockHeld = true
            lockAcquisitions++
          },
          releaseLock() {
            lockHeld = false
          },
        }
      },
    },
    Date,
    Buffer,
  }

  vm.createContext(context)
  vm.runInContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: 'Code.gs' })
  context.getSpreadsheet_ = () => spreadsheet
  context.getSheet_ = (key) => {
    const sheetName = key === 'vocabularies'
      ? 'vocabularies'
      : key === 'vocabularySynonyms'
        ? 'vocabulary_synonyms'
        : null
    const sheet = sheetName && spreadsheet.getSheetByName(sheetName)
    if (!sheet) throw new Error(`Unexpected non-staging sheet access: ${key}`)
    return sheet
  }
  context.newId_ = () => `staging-id-${++generatedId}`
  context.now_ = () => 'staging-timestamp'
  context.fingerprintRequest_ = (_action, payload) => JSON.stringify(payload)
  context.logPerformance_ = (label, details) => timingLogs.push({ label, details })
  context.logVocabularyTiming_ = (action, timings) => timingLogs.push({ action, timings })

  const staging = {
    context,
    spreadsheet,
    writeLog,
    readLog,
    timingLogs,
    get lockAcquisitions() { return lockAcquisitions },
    vocabularySheet: spreadsheet.getSheetByName('vocabularies'),
    synonymSheet: spreadsheet.getSheetByName('vocabulary_synonyms'),
    assertIsolation() {
      assert.equal(context.getSpreadsheet_(), spreadsheet)
      assert.equal(context.SpreadsheetApp.openById, undefined)
      assert.equal(context.UrlFetchApp, undefined)
      assert.ok(context.getSheet_('vocabularies') instanceof MemorySheet)
      assert.ok(context.getSheet_('vocabularySynonyms') instanceof MemorySheet)
      assert.ok(writeLog.every(operation =>
        spreadsheet.getSheets().some(sheet => sheet instanceof MemorySheet && sheet.name === operation.sheet),
      ))
    },
  }
  staging.assertIsolation()
  return staging
}

function loadFixture(name) {
  const filePath = path.join(fixtureDirectory, name)
  const readStartedAt = performance.now()
  const bytes = fs.readFileSync(filePath)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const readMs = performance.now() - readStartedAt
  const physicalLines = text.split(/\r\n|\r|\n/)
  if (physicalLines[physicalLines.length - 1] === '') physicalLines.pop()
  const validationStartedAt = performance.now()
  let parsed = null
  let parseError = null
  try {
    parsed = parseVocabularyCsv(text)
  } catch (error) {
    parseError = error.message || String(error)
  }
  return {
    name,
    parsed,
    parseError,
    physicalLineCount: physicalLines.length,
    blankPhysicalLines: physicalLines.filter(line => !line.trim()).length,
    sourceHasTrimWhitespaceWord: /(?:^|,)"[ \t]+[^"\r\n]*[ \t]+"(?:,|\r?$)/m.test(text),
    csvReadMs: readMs,
    csvValidationMs: performance.now() - validationStartedAt,
  }
}

function makeUuid(number) {
  return `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
}

function csvRowToItem(row) {
  return {
    row_number: Number(row.row_number),
    language: row.language,
    word: row.word,
    part_of_speech: row.part_of_speech,
    definition: row.definition,
    synonyms: row.synonyms,
    example_sentence: row.example_sentence,
  }
}

function appScriptRequest(staging, method, payload) {
  staging.assertIsolation()
  const response = method === 'POST'
    ? staging.context.doPost({ postData: { contents: JSON.stringify(payload) } })
    : staging.context.doGet({ parameter: payload })
  return JSON.parse(response.getContent())
}

function sendBatch(staging, importId, requestId, batchNumber, totalRows, rows) {
  const payload = {
    action: 'bulkImportVocabularyBatch',
    import_id: importId,
    request_id: requestId,
    batch_number: batchNumber,
    total_rows: totalRows,
    items: rows.map(csvRowToItem),
  }
  const readStart = staging.readLog.length
  const writeStart = staging.writeLog.length
  const timingStart = staging.timingLogs.length
  const startedAt = performance.now()
  const envelope = appScriptRequest(staging, 'POST', payload)
  const durationMs = performance.now() - startedAt
  assert.equal(envelope.success, true, envelope.error || 'Apps Script POST failed')
  assert.equal(envelope.data.batch_status, 'complete')
  assert.equal(envelope.data.total_received, rows.length)
  assert.ok(Number.isFinite(Number(envelope.data.total_imported)))
  assert.ok(Number.isFinite(Number(envelope.data.total_skipped)))
  assert.ok(Number.isFinite(Number(envelope.data.total_failed)))
  assert.ok(Array.isArray(envelope.data.errors))
  const valueReads = staging.readLog.slice(readStart)
  const sheetReads = name => valueReads.filter(read => read.sheet === name).length
  assert.equal(sheetReads('vocabularies'), 1, 'one vocabulary getValues range per batch')
  assert.equal(sheetReads('vocabulary_synonyms'), 1, 'one synonym getValues range per batch')
  return {
    request: payload,
    result: envelope.data,
    durationMs,
    reads: valueReads,
    writes: staging.writeLog.slice(writeStart),
    timings: staging.timingLogs.slice(timingStart),
  }
}

function importFixture(staging, fixture, importNumber) {
  const rows = fixture.parsed.valid
  const batches = []
  const importId = makeUuid(importNumber)
  const locksBefore = staging.lockAcquisitions
  for (let offset = 0; offset < rows.length; offset += VOCABULARY_IMPORT_CONFIG.BATCH_SIZE) {
    const batchNumber = Math.floor(offset / VOCABULARY_IMPORT_CONFIG.BATCH_SIZE) + 1
    const requestId = makeUuid(importNumber * 100 + batchNumber)
    batches.push(sendBatch(
      staging,
      importId,
      requestId,
      batchNumber,
      fixture.parsed.totalRows,
      rows.slice(offset, offset + VOCABULARY_IMPORT_CONFIG.BATCH_SIZE),
    ))
  }
  assert.equal(staging.lockAcquisitions - locksBefore, batches.length)

  const backendErrors = batches.flatMap(batch => batch.result.errors)
  const localErrors = fixture.parsed.errors
  return {
    fixture: fixture.name,
    totalRows: fixture.parsed.totalRows,
    imported: batches.reduce((sum, batch) => sum + batch.result.total_imported, 0),
    duplicate: batches.reduce((sum, batch) => sum + batch.result.total_skipped, 0) +
      localErrors.filter(error => error.status === 'skipped_duplicate').length,
    failedOther: batches.reduce((sum, batch) => sum + batch.result.total_failed, 0) +
      localErrors.filter(error => error.status !== 'skipped_duplicate').length,
    errors: [...backendErrors, ...localErrors],
    batches,
    importId,
  }
}

function getAction(staging, action, params = {}) {
  const envelope = appScriptRequest(staging, 'GET', { action, ...params })
  assert.equal(envelope.success, true, envelope.error || `${action} failed`)
  return envelope.data
}

function assertReadableDetails(staging, expectedRows) {
  const languages = [...new Set(expectedRows.map(row => row.language))]
  const listed = languages.flatMap(language =>
    getAction(staging, 'listVocabularies', { language, page: 1, per_page: 100 }).items,
  )
  assert.equal(listed.length, expectedRows.length)

  const expectedByKey = new Map(expectedRows.map(row => [
    `${row.language}\u0000${row.word.trim().normalize('NFC').toLowerCase()}`,
    row,
  ]))
  const ids = new Set()
  listed.forEach(item => {
    assert.ok(!ids.has(item.vocabulary_id), `duplicate vocabulary ID ${item.vocabulary_id}`)
    ids.add(item.vocabulary_id)
    const key = `${item.language}\u0000${item.word.trim().normalize('NFC').toLowerCase()}`
    const expected = expectedByKey.get(key)
    assert.ok(expected, `unexpected listed vocabulary: ${item.word}`)
    const detail = getAction(staging, 'getVocabulary', { vocabulary_id: item.vocabulary_id })
    assert.equal(detail.language, expected.language)
    assert.equal(detail.word, expected.word)
    assert.equal(detail.part_of_speech, expected.part_of_speech)
    assert.equal(detail.definition, expected.definition)
    assert.equal(detail.example_sentence, expected.example_sentence)
    assert.deepEqual(detail.synonyms, expected.synonyms)
  })

  const vocabularyById = new Map(staging.vocabularySheet.records().map(row => [row[0], row]))
  const synonymsById = new Map()
  staging.synonymSheet.records().forEach(row => {
    assert.ok(String(row[2] || '').trim(), 'no empty synonym should be stored')
    assert.ok(vocabularyById.has(row[1]), `orphan synonym vocabulary_id ${row[1]}`)
    const list = synonymsById.get(row[1]) || []
    list.push(row)
    synonymsById.set(row[1], list)
  })
  expectedRows.forEach(row => {
    const actual = listed.find(item =>
      item.language === row.language &&
      item.word.trim().normalize('NFC').toLowerCase() ===
        row.word.trim().normalize('NFC').toLowerCase(),
    )
    assert.equal((synonymsById.get(actual.vocabulary_id) || []).length, row.synonyms.length)
  })
}

function assertFreshImport(staging, fixture, result) {
  assert.equal(staging.vocabularySheet.records().length, result.imported)
  const expectedSynonyms = fixture.parsed.valid
    .slice(0, result.imported)
    .reduce((sum, row) => sum + row.synonyms.length, 0)
  assert.equal(staging.synonymSheet.records().length, expectedSynonyms)
  assertReadableDetails(staging, fixture.parsed.valid)
}

const fixtures = Object.fromEntries(fixtureNames.map(name => [name, loadFixture(name)]))
const summary = []
const totalStartedAt = performance.now()

if (additionalOnly) {
  const invalid = fixtures['invalid.csv']
  assert.equal(invalid.parsed, null, 'invalid.csv should be rejected as malformed')
  assert.match(invalid.parseError, /baris 3: karakter ditemukan setelah tanda kutip penutup/i)
  assert.equal(invalid.physicalLineCount - 1, 5)
  assert.equal(invalid.blankPhysicalLines, 0, 'invalid.csv has no explicit blank physical line')
  summary.push({
    fixture: invalid.name,
    total_rows: invalid.physicalLineCount - 1,
    imported: 0,
    duplicate: 0,
    validation_errors: 0,
    parsing_errors: 1,
    processing_errors: 0,
    result: 'file_rejected',
    rows: Array.from({ length: invalid.physicalLineCount - 1 }, (_, index) => ({
      row_number: index + 2,
      status: index === 0 ? 'failed_parsing' : 'not_evaluated_file_rejected',
      reason: invalid.parseError,
    })),
    note: 'The unclosed quote on row 2 prevents reliable parsing of later rows; field validation was not reached. No explicit blank line exists in this fixture.',
  })

  {
    const fixture = fixtures['edge-case.csv']
    assert.ok(fixture.parsed, fixture.parseError || 'edge-case.csv must parse')
    assert.equal(fixture.parsed.totalRows, 5)
    assert.equal(fixture.parsed.valid.length, 5)
    assert.equal(fixture.parsed.errors.length, 0)
    const staging = createStaging()
    const result = importFixture(staging, fixture, 31)
    assert.equal(result.imported, 5)
    assert.equal(result.duplicate, 0)
    assert.equal(result.failedOther, 0)
    assertFreshImport(staging, fixture, result)

    const storedByWord = new Map(
      staging.vocabularySheet.records().map(row => [row[2], row]),
    )
    assert.ok(storedByWord.has('Meticulous'), 'surrounding word whitespace should be trimmed before storage')
    assert.ok(!storedByWord.has('  Meticulous  '))
    const synonymsByVocabularyId = new Map()
    staging.synonymSheet.records().forEach(row => {
      const synonyms = synonymsByVocabularyId.get(row[1]) || []
      synonyms.push(row[2])
      synonymsByVocabularyId.set(row[1], synonyms)
    })
    for (const word of ['WhitespaceTest', 'WordWithoutSynonyms', 'AnotherWithoutSynonyms']) {
      const vocabulary = storedByWord.get(word)
      assert.ok(vocabulary, `${word} must be stored`)
      assert.deepEqual(synonymsByVocabularyId.get(vocabulary[0]) || [], [])
      const detail = getAction(staging, 'getVocabulary', { vocabulary_id: vocabulary[0] })
      assert.deepEqual(detail.synonyms, [])
    }

    summary.push({
      fixture: fixture.name,
      total_rows: fixture.parsed.totalRows,
      imported: result.imported,
      duplicate: result.duplicate,
      validation_errors: result.failedOther,
      parsing_errors: 0,
      processing_errors: 0,
      result: 'all_rows_persisted_and_read_back',
      rows: fixture.parsed.valid.map(row => ({
        row_number: row.row_number,
        word: row.word,
        status: 'imported_and_verified',
        synonyms_stored: row.synonyms.length,
      })),
      checks: {
        surrounding_word_whitespace_trimmed: true,
        whitespace_only_synonyms_stored_as_empty_array: true,
        empty_synonyms_created_no_synonym_relations: true,
      },
      counts: {
        vocabularies: staging.vocabularySheet.records().length,
        synonyms: staging.synonymSheet.records().length,
      },
      batches: result.batches.map(summarizeBatch),
    })
  }

  {
    const fixture = fixtures['unicode.csv']
    assert.ok(fixture.parsed, fixture.parseError || 'unicode.csv must parse')
    assert.equal(fixture.parsed.totalRows, 4)
    assert.equal(fixture.parsed.valid.length, 3)
    assert.equal(fixture.parsed.errors.length, 1)
    assert.equal(fixture.parsed.errors[0].status, 'skipped_duplicate')
    assert.equal(fixture.parsed.errors[0].row_number, 3)
    const staging = createStaging()
    const result = importFixture(staging, fixture, 32)
    assert.equal(result.imported, 3)
    assert.equal(result.duplicate, 1)
    assert.equal(result.failedOther, 0)
    assertFreshImport(staging, fixture, result)

    const backendDuplicateResults = fixture.parsed.errors.map((row, index) => {
      const batch = sendBatch(staging, makeUuid(33 + index), makeUuid(3301 + index), 1, 1, [row])
      assert.equal(batch.result.total_imported, 0)
      assert.equal(batch.result.total_skipped, 1)
      assert.equal(batch.result.errors[0].status, 'skipped_duplicate')
      return {
        row_number: row.row_number,
        word: row.word,
        status: 'backend_failed_duplicate_verified',
        reason: batch.result.errors[0].reason,
      }
    })
    assert.equal(staging.vocabularySheet.records().length, 3, 'backend NFC duplicate checks must not add rows')
    assertReadableDetails(staging, fixture.parsed.valid)

    const backendByRow = new Map(backendDuplicateResults.map(row => [row.row_number, row]))
    summary.push({
      fixture: fixture.name,
      total_rows: fixture.parsed.totalRows,
      imported: result.imported,
      duplicate: result.duplicate,
      validation_errors: 0,
      parsing_errors: 0,
      processing_errors: 0,
      result: 'stored_rows_read_back_and_nfc_duplicates_verified_in_backend',
      rows: fixture.parsed.valid.map(row => ({
        row_number: row.row_number,
        word: row.word,
        status: 'imported_and_verified',
      })).concat(fixture.parsed.errors.map(row => ({
        ...backendByRow.get(row.row_number),
        frontend_status: row.status,
      }))).sort((left, right) => left.row_number - right.row_number),
      checks: {
        frontend_normalizes_nfc_for_duplicates: true,
        backend_normalizes_nfc_for_duplicates: true,
        resume_pair_is_not_unicode_equivalent_in_fixture: true,
        vocabulary_rows_after_backend_duplicate_recheck: staging.vocabularySheet.records().length,
      },
      note: 'Rows 2/3 are NFC-equivalent. Rows 4/5 are not: "Résumé" has two accented e characters, while "Resumé" accents only the final e.',
      counts: {
        vocabularies: staging.vocabularySheet.records().length,
        synonyms: staging.synonymSheet.records().length,
      },
      batches: result.batches.map(summarizeBatch),
    })
  }

  {
    const fixture = fixtures['language.csv']
    assert.ok(fixture.parsed, fixture.parseError || 'language.csv must parse')
    assert.equal(fixture.parsed.totalRows, 4)
    assert.equal(fixture.parsed.valid.length, 4)
    assert.equal(fixture.parsed.errors.length, 0)
    const staging = createStaging()
    const result = importFixture(staging, fixture, 34)
    assert.equal(result.imported, 4)
    assert.equal(result.duplicate, 0)
    assert.equal(result.failedOther, 0)
    assertFreshImport(staging, fixture, result)
    assert.equal(staging.vocabularySheet.records().length, 4)
    assert.equal(
      staging.vocabularySheet.records().filter(row => row[2] === 'Gift').length,
      2,
      'same word in EN and ID should be stored as separate vocabulary entries',
    )
    assert.equal(
      staging.vocabularySheet.records().filter(row => row[2] === 'Light').length,
      2,
      'same word in EN and ID should be stored as separate vocabulary entries',
    )
    summary.push({
      fixture: fixture.name,
      total_rows: fixture.parsed.totalRows,
      imported: result.imported,
      duplicate: result.duplicate,
      validation_errors: 0,
      parsing_errors: 0,
      processing_errors: 0,
      result: 'all_rows_persisted_and_read_back',
      rows: fixture.parsed.valid.map(row => ({
        row_number: row.row_number,
        word: row.word,
        language: row.language,
        status: 'imported_and_verified',
      })),
      checks: {
        duplicate_identity_includes_language: true,
        vocabulary_entries_after_import: staging.vocabularySheet.records().length,
      },
      counts: {
        vocabularies: staging.vocabularySheet.records().length,
        synonyms: staging.synonymSheet.records().length,
      },
      batches: result.batches.map(summarizeBatch),
    })
  }
} else {
for (const [name, size, importNumber] of [
  ['tes1.csv', 1, 1],
  ['tes25.csv', 25, 2],
  ['tes50.csv', 50, 3],
]) {
  const scenarioStartedAt = performance.now()
  const fixture = fixtures[name]
  assert.equal(fixture.parsed.totalRows, size, `${name} data row count`)
  assert.equal(fixture.parsed.valid.length, size, `${name} valid row count`)
  assert.equal(fixture.parsed.errors.length, 0, `${name} should not have local validation errors`)
  const staging = createStaging()
  const before = {
    vocabulary: staging.vocabularySheet.records().length,
    synonyms: staging.synonymSheet.records().length,
  }
  const result = importFixture(staging, fixture, importNumber)
  assert.equal(result.imported, size)
  assert.equal(result.duplicate, 0)
  assert.equal(result.failedOther, 0)
  assertFreshImport(staging, fixture, result)
  result.counts = {
    before,
    after: {
      vocabulary: staging.vocabularySheet.records().length,
      synonyms: staging.synonymSheet.records().length,
    },
  }

  if (name === 'tes25.csv') {
    const successfulBatch = result.batches[0]
    const beforeRetry = staging.writeLog.length
    const retryEnvelope = appScriptRequest(staging, 'POST', successfulBatch.request)
    assert.equal(retryEnvelope.success, true)
    assert.equal(retryEnvelope.data.total_imported, 25)
    assert.equal(staging.writeLog.length, beforeRetry, 'successful retry must not write new rows')
    assert.equal(staging.vocabularySheet.records().length, 25)
    assert.equal(staging.synonymSheet.records().length, result.counts.after.synonyms)
    result.retry = 'same request_id returned prior result; no additional writes'
  }

  result.scenarioDurationMs = performance.now() - scenarioStartedAt
  summary.push(result)
}

{
  const scenarioStartedAt = performance.now()
  const fixture = fixtures['dup.csv']
  assert.equal(fixture.parsed.totalRows, 6)
  assert.equal(fixture.parsed.errors.filter(row => row.status === 'skipped_duplicate').length, 2)
  const staging = createStaging()
  const tes1Setup = importFixture(staging, fixtures['tes1.csv'], 11)
  const tes25Setup = importFixture(staging, fixtures['tes25.csv'], 12)
  const before = {
    vocabulary: staging.vocabularySheet.records().length,
    synonyms: staging.synonymSheet.records().length,
  }
  const lowercaseAcquire = fixture.parsed.errors.find(row => row.word.toLowerCase() === 'acquire')
  assert.ok(lowercaseAcquire, 'dup.csv must include the lowercase acquire row')
  const lowercaseResult = sendBatch(
    staging,
    makeUuid(14),
    makeUuid(1401),
    1,
    fixture.parsed.totalRows,
    [lowercaseAcquire],
  )
  assert.equal(lowercaseResult.result.total_skipped, 1)
  assert.equal(lowercaseResult.result.errors[0].status, 'skipped_duplicate')

  const firstUnique = fixture.parsed.valid.find(row => row.word === 'UniqueTest')
  const secondUnique = fixture.parsed.errors.find(row => row.word === 'UniqueTest')
  assert.ok(firstUnique && secondUnique)
  const withinFileStaging = createStaging()
  const withinFileResult = sendBatch(
    withinFileStaging,
    makeUuid(15),
    makeUuid(1501),
    1,
    fixture.parsed.totalRows,
    [firstUnique, secondUnique],
  )
  assert.equal(withinFileResult.result.total_imported, 1)
  assert.equal(withinFileResult.result.total_skipped, 1)
  assert.equal(withinFileStaging.vocabularySheet.records().length, 1)

  const result = importFixture(staging, fixture, 13)

  const backendDuplicateWords = result.errors
    .filter(error => error.status === 'skipped_duplicate')
    .map(error => error.word.toLowerCase())
  assert.ok(backendDuplicateWords.includes('abundant'))
  assert.ok(backendDuplicateWords.includes('acquire'))
  assert.equal(result.imported, 2)
  assert.equal(result.duplicate, 4)
  assert.equal(result.failedOther, 0)
  assert.equal(staging.vocabularySheet.records().length, before.vocabulary + 2)
  const expectedRows = [
    ...fixtures['tes1.csv'].parsed.valid,
    ...fixtures['tes25.csv'].parsed.valid,
    ...fixture.parsed.valid.filter(row =>
      !['abundant', 'acquire'].includes(row.word.toLowerCase()),
    ),
  ]
  assertReadableDetails(staging, expectedRows)
  result.setup = {
    tes1_imported: tes1Setup.imported,
    tes25_imported: tes25Setup.imported,
    lowercase_acquire_backend_duplicate: lowercaseResult.result.total_skipped,
    unique_test_duplicate_in_backend: withinFileResult.result.total_skipped,
    counts_before_dup: before,
  }
  result.counts = {
    after: {
      vocabulary: staging.vocabularySheet.records().length,
      synonyms: staging.synonymSheet.records().length,
    },
  }
  result.scenarioDurationMs = performance.now() - scenarioStartedAt
  result.expected_specification = '2 imported / 4 failed_duplicate'
  result.actual_file_and_rules = '2 imported / 4 failed_duplicate: two database duplicates plus two in-file duplicates'
  summary.push(result)
}

{
  const fixture = fixtures['tes1.csv']
  const row = fixture.parsed.valid.find(item => item.synonyms.length > 0)
  assert.ok(row, 'tes1.csv must provide a source row with synonyms for recovery test')
  const staging = createStaging()
  const importId = makeUuid(21)
  const requestId = makeUuid(2101)
  const payload = {
    action: 'bulkImportVocabularyBatch',
    import_id: importId,
    request_id: requestId,
    batch_number: 1,
    total_rows: fixture.parsed.totalRows,
    items: [csvRowToItem(row)],
  }

  staging.synonymSheet.failNextSetValues = true
  const failedEnvelope = appScriptRequest(staging, 'POST', payload)
  assert.equal(failedEnvelope.success, false)
  assert.equal(staging.vocabularySheet.records().length, 1)
  const prepared = getAction(staging, 'getVocabularyImportBatchStatus', {
    import_id: importId,
    batch_number: 1,
  })
  assert.equal(prepared.batch_status, 'prepared')

  const retryEnvelope = appScriptRequest(staging, 'POST', payload)
  assert.equal(retryEnvelope.success, true)
  assert.equal(retryEnvelope.data.total_imported, 1)
  assert.equal(staging.vocabularySheet.records().length, 1)
  assert.equal(staging.synonymSheet.records().length, row.synonyms.length)
  const completed = getAction(staging, 'getVocabularyImportBatchStatus', {
    import_id: importId,
    batch_number: 1,
  })
  assert.equal(completed.batch_status, 'complete')
  assert.equal(staging.lockAcquisitions, 2)
  summary.push({ recovery: 'partial vocabulary write recovered with same request ID; no duplicate row' })
}
}

function summarizeBatch(batch) {
  const gasTiming = batch.timings.find(item =>
    item.action === 'bulkImportVocabularyBatch',
  )?.timings || {}
  const sheetReads = {}
  const sheetWrites = {}
  batch.reads.forEach(read => { sheetReads[read.sheet] = (sheetReads[read.sheet] || 0) + 1 })
  batch.writes.forEach(write => { sheetWrites[write.sheet] = (sheetWrites[write.sheet] || 0) + 1 })
  return {
    batch_number: batch.result.batch_number,
    rows: batch.result.total_received,
    imported: batch.result.total_imported,
    duplicate: batch.result.total_skipped,
    failed_other: batch.result.total_failed,
    duration_ms: Number(batch.durationMs.toFixed(3)),
    stage_timings_ms: gasTiming,
    spreadsheet_value_reads: sheetReads,
    spreadsheet_set_values_calls: sheetWrites,
  }
}

function summarizeScenario(scenario) {
  if (!scenario.batches || scenario.scenarioDurationMs === undefined) return scenario
  return {
    fixture: scenario.fixture,
    total_rows: scenario.totalRows,
    imported: scenario.imported,
    duplicate: scenario.duplicate,
    failed_other: scenario.failedOther,
    counts: scenario.counts,
    retry: scenario.retry,
    setup: scenario.setup,
    expected_specification: scenario.expected_specification,
    actual_file_and_rules: scenario.actual_file_and_rules,
    scenario_duration_ms: Number(scenario.scenarioDurationMs.toFixed(3)),
    batches: scenario.batches.map(summarizeBatch),
    errors: scenario.errors.map(error => ({
      row_number: error.row_number,
      word: error.word,
      language: error.language,
      status: error.status,
      reason: error.reason,
    })),
  }
}

const allSourceRows = fixtureNames.flatMap(name => fixtures[name].parsed
  ? [...fixtures[name].parsed.valid, ...fixtures[name].parsed.errors]
  : [])
const hasTrimWhitespaceVariant = allSourceRows.some(row =>
  String(row.word || '') !== String(row.word || '').trim(),
)
const hasNonNfcWord = allSourceRows.some(row =>
  String(row.word || '') !== String(row.word || '').normalize('NFC'),
)
const report = {
  isolation: 'verified: Code.gs uses only MemorySpreadsheet/MemorySheet; no UrlFetchApp or Apps Script production services are available',
  csv_files: fixtureNames.map(name => ({
    name,
    rows: fixtures[name].parsed?.totalRows ?? fixtures[name].physicalLineCount - 1,
    valid: fixtures[name].parsed?.valid.length ?? null,
    local_errors: fixtures[name].parsed?.errors.length ?? null,
    parse_error: fixtures[name].parseError,
    blank_physical_lines: fixtures[name].blankPhysicalLines,
    csv_read_ms: Number(fixtures[name].csvReadMs.toFixed(3)),
    csv_validation_ms: Number(fixtures[name].csvValidationMs.toFixed(3)),
  })),
  normalization_fixture_coverage: {
    leading_or_trailing_whitespace_word: hasTrimWhitespaceVariant ||
      fixtureNames.some(name => fixtures[name].sourceHasTrimWhitespaceWord),
    non_nfc_word: hasNonNfcWord,
    case_insensitive_duplicate: fixtureNames.includes('dup.csv'),
  },
  totals: additionalOnly ? summary.reduce((totals, scenario) => {
    totals.rows += scenario.total_rows
    totals.imported += scenario.imported
    totals.duplicate += scenario.duplicate
    totals.validation_errors += scenario.validation_errors
    totals.parsing_errors += scenario.parsing_errors
    totals.processing_errors += scenario.processing_errors
    return totals
  }, {
    rows: 0,
    imported: 0,
    duplicate: 0,
    validation_errors: 0,
    parsing_errors: 0,
    processing_errors: 0,
  }) : undefined,
  scenarios: summary.map(summarizeScenario),
  total_test_duration_ms: Number((performance.now() - totalStartedAt).toFixed(3)),
  note: 'All durations are local in-memory staging measurements, not Google Apps Script production benchmarks.',
}

console.log(JSON.stringify(report, null, 2))
