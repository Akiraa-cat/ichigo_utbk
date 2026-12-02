
/**
 * UTBK STUDY JOURNAL
 * Google Apps Script Web App
 *
 * Database layout:
 * Row 1-3 : Title / description / notes
 * Row 4   : Column headers
 * Row 5+  : Database records
 *
 * Timezone: Asia/Jakarta
 */

const CONFIG = {
  HEADER_ROW: 4,
  DATA_START_ROW: 5,
  TIMEZONE: 'Asia/Jakarta',

  SHEETS: {
    settings: 'settings',
    applications: 'applications',
    tryouts: 'tryout_scores',
    sessions: 'study_sessions',
    sessionSubtests: 'study_session_subtests',
    activityTypes: 'activity_types',
    schedules: 'schedule_entries',
    notes: 'notes',
    noteSubtests: 'note_subtests',
    vocabularies: 'vocabularies',
    vocabularySynonyms: 'vocabulary_synonyms'
  },

  ID_FIELDS: {
    applications: 'application_id',
    tryouts: 'tryout_id',
    sessions: 'session_id',
    sessionSubtests: 'session_subtest_id',
    schedules: 'schedule_id',
    notes: 'note_id',
    noteSubtests: 'note_subtest_id',
    vocabularies: 'vocabulary_id',
    vocabularySynonyms: 'synonym_id'
  },

  SUBTESTS: ['PU', 'PPU', 'PBM', 'PK', 'LBI', 'LBE', 'PM'],
  NOTE_CATEGORIES: ['UTBK', 'RANDOM'],
  NOTES_DEFAULT_PER_PAGE: 10,
  NOTES_MAX_PER_PAGE: 50,
  VOCABULARIES_DEFAULT_PER_PAGE: 20,
  VOCABULARIES_MAX_PER_PAGE: 100,
  VOCABULARY_LANGUAGES: ['EN', 'ID'],
  VOCABULARY_PARTS_OF_SPEECH: ['VERB', 'NOUN', 'ADJ', 'ADV'],
  IDEMPOTENCY_SHEET: '_request_ledger'
};
const IDEMPOTENCY_HEADERS = [
  'request_id',
  'action',
  'payload_hash',
  'status',
  'entity_id',
  'created_at',
  'updated_at'
];
const VOCABULARY_IMPORT_CONFIG = {
  MAX_ROWS: 500,
  MAX_FILE_SIZE_MB: 2,
  BATCH_SIZE: 25,
  BATCH_SHEET: '_vocabulary_import_batches'
};
const VOCABULARY_IMPORT_HEADERS = [
  'import_id',
  'batch_number',
  'payload_hash',
  'status',
  'state_json',
  'created_at',
  'updated_at'
];
let requestSpreadsheetCache_ = null;


/* =====================================================
   1. WEB APP ENTRY POINTS
===================================================== */

function doGet(e) {
  return handleRequest_(e, 'GET');
}

function doPost(e) {
  return handleRequest_(e, 'POST');
}

function handleRequest_(e, method) {
  const requestStartedAt = Date.now();
  let action = '';
  requestSpreadsheetCache_ = null;
  try {
    let payload = {};

    if (method === 'GET') {
      payload = e && e.parameter ? e.parameter : {};
    } else {
      const raw = e && e.postData ? e.postData.contents : '{}';
      payload = JSON.parse(raw || '{}');
    }

    action = String(payload.action || '').trim();

    if (!action) {
      throw new Error('Action is required.');
    }

    const result = routeAction_(action, payload);
    logPerformance_('[GAS-ACTION]', {
      action: action,
      success: true,
      duration_ms: Date.now() - requestStartedAt
    });

    return jsonResponse_({
      success: true,
      data: result,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    logPerformance_('[GAS-ACTION]', {
      action: action || 'unknown',
      success: false,
      duration_ms: Date.now() - requestStartedAt
    });
    return jsonResponse_({
      success: false,
      error: error.message || String(error),
      timestamp: new Date().toISOString()
    });
  }
}

function jsonResponse_(data) {
  const serializationStartedAt = Date.now();
  const json = JSON.stringify(data);
  logPerformance_('[GAS-SERIALIZATION]', {
    duration_ms: Date.now() - serializationStartedAt,
    response_bytes: Utilities.newBlob(json).getBytes().length
  });
  return ContentService
    .createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

function logPerformance_(label, details) {
  if (typeof console !== 'undefined' && console.log) {
    console.log(label + ' ' + JSON.stringify(details));
  }
}


/* =====================================================
   2. ACTION ROUTER
===================================================== */

function routeAction_(action, p) {
  switch (action) {

    case 'health':
      return {
        status: 'ok',
        application: 'UTBK Study Journal',
        timezone: getTimezone_()
      };

    case 'getSettings':
      return getSettings_();

    case 'getAppData':
      return getAppData_();

    case 'saveSettings':
      return withWriteIdempotency_(
        'saveSettings',
        p.request_id,
        p.settings || {},
        () => saveSettings_(p.settings || {})
      );

    case 'listApplications':
      return listRecords_('applications');

    case 'saveApplication':
      return saveRecordAction_('saveApplication', 'applications', p);

    case 'deleteApplication':
      return withWriteIdempotency_(
        'deleteApplication',
        p.request_id,
        { application_id: p.application_id },
        () => deleteRecordIfExists_('applications', p.application_id)
      );

    case 'listTryouts':
      return listRecords_('tryouts');

    case 'saveTryout':
      return saveRecordAction_('saveTryout', 'tryouts', p);

    case 'deleteTryout':
      return withWriteIdempotency_(
        'deleteTryout',
        p.request_id,
        { tryout_id: p.tryout_id },
        () => deleteRecordIfExists_('tryouts', p.tryout_id)
      );

    case 'listSessions':
      return listSessions_(p);

    case 'saveSession':
      return withWriteIdempotency_(
        'saveSession',
        p.request_id,
        p.data || {},
        requestId => saveSession_(p.data || {}, requestId, true)
      );

    case 'deleteSession':
      return withWriteIdempotency_(
        'deleteSession',
        p.request_id,
        { session_id: p.session_id },
        () => deleteSessionIfExists_(p.session_id)
      );

    case 'listActivityTypes':
      return listRecords_('activityTypes');

    case 'listSchedule':
      return listSchedule_(p);

    case 'saveScheduleEntry':
      return withWriteIdempotency_(
        'saveScheduleEntry',
        p.request_id,
        p.data || {},
        requestId => saveScheduleEntry_(p.data || {}, requestId)
      );

    case 'deleteScheduleEntry':
      return withWriteIdempotency_(
        'deleteScheduleEntry',
        p.request_id,
        { schedule_id: p.schedule_id },
        () => deleteRecordIfExists_('schedules', p.schedule_id)
      );

    // MEMORI KESALAHAN
    case 'listNotes':
      return listNotes_(p);

    case 'getNote':
      return getNote_(p.note_id);

    case 'saveNote':
      return withWriteIdempotency_(
        'saveNote',
        p.request_id,
        p.data || {},
        requestId => saveNote_(p.data || {}, requestId, true)
      );

    case 'deleteNote':
      return withWriteIdempotency_(
        'deleteNote',
        p.request_id,
        { note_id: p.note_id },
        () => deleteNoteIfExists_(p.note_id)
      );

    // PERSONAL VOCABULARY
    case 'listVocabularies':
      return listVocabularies_(p);

    case 'getVocabulary':
      return getVocabulary_(p.vocabulary_id);

    case 'saveVocabulary':
      return withWriteIdempotency_(
        'saveVocabulary',
        p.request_id,
        p.data || {},
        () => saveVocabulary_(p.vocabulary_id, p.data || {}, true)
      );

    case 'bulkImportVocabularyBatch':
      return withWriteIdempotency_(
        'bulkImportVocabularyBatch',
        p.request_id,
        {
          import_id: p.import_id,
          batch_number: p.batch_number,
          total_rows: p.total_rows,
          items: p.items || []
        },
        () => bulkImportVocabularyBatch_(p)
      );

    case 'getVocabularyImportBatchStatus':
      return getVocabularyImportBatchStatus_(p);

    case 'deleteVocabulary':
      return withWriteIdempotency_(
        'deleteVocabulary',
        p.request_id,
        { vocabulary_id: p.vocabulary_id },
        () => deleteVocabularyIfExists_(p.vocabulary_id)
      );

    default:
      throw new Error('Unknown action: ' + action);
  }
}


/* =====================================================
   3. SPREADSHEET HELPERS
===================================================== */

function getSpreadsheet_() {
  if (requestSpreadsheetCache_) return requestSpreadsheetCache_;
  const id = PropertiesService
    .getScriptProperties()
    .getProperty('SPREADSHEET_ID');

  if (id) {
    requestSpreadsheetCache_ = SpreadsheetApp.openById(id);
    return requestSpreadsheetCache_;
  }

  const active = SpreadsheetApp.getActiveSpreadsheet();

  if (!active) {
    throw new Error(
      'Spreadsheet not found. Set SPREADSHEET_ID in Script Properties.'
    );
  }

  requestSpreadsheetCache_ = active;
  return requestSpreadsheetCache_;
}

function getSheet_(key) {
  const name = CONFIG.SHEETS[key];

  if (!name) {
    throw new Error('Unknown sheet key: ' + key);
  }

  const sheet = getSpreadsheet_().getSheetByName(name);

  if (!sheet) {
    throw new Error('Sheet not found: ' + name);
  }

  return sheet;
}

function getHeaders_(sheet) {
  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 1) {
    throw new Error('No headers found in ' + sheet.getName());
  }

  return sheet
    .getRange(CONFIG.HEADER_ROW, 1, 1, lastColumn)
    .getValues()[0]
    .map(value => String(value).trim());
}

function getRecords_(key) {
  const sheet = getSheet_(key);
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) {
    throw new Error('No headers found in ' + sheet.getName());
  }
  const lastRow = sheet.getLastRow();
  const endRow = Math.max(lastRow, CONFIG.HEADER_ROW);
  const readStartedAt = Date.now();
  const values = sheet.getRange(
    CONFIG.HEADER_ROW,
    1,
    endRow - CONFIG.HEADER_ROW + 1,
    lastColumn
  ).getValues();
  const headers = values[0].map(value => String(value).trim());
  const dataRows = values.slice(1);

  const records = dataRows
    .filter(row => row.some(value => value !== '' && value !== null))
    .map(row => rowToObject_(headers, row));
  logPerformance_('[GOOGLE-SHEETS]', {
    sheet: sheet.getName(),
    duration_ms: Date.now() - readStartedAt,
    rows_read: dataRows.length,
    records: records.length,
    get_values_calls: 1
  });
  return records;
}

function rowToObject_(headers, row) {
  const result = {};

  headers.forEach((header, index) => {
    result[header] = normalizeValue_(row[index], header);
  });

  return result;
}

function normalizeValue_(value, header) {
  if (!(value instanceof Date)) return value;

  const timezone = getTimezone_();

  if (header === 'start_time') {
    return Utilities.formatDate(value, timezone, 'HH:mm');
  }

  if ([
    'study_date',
    'tryout_date',
    'schedule_date',
    'note_date'
  ].includes(header)) {
    return Utilities.formatDate(value, timezone, 'yyyy-MM-dd');
  }

  if ([
    'created_at',
    'updated_at'
  ].includes(header)) {
    return Utilities.formatDate(
      value,
      timezone,
      "yyyy-MM-dd'T'HH:mm:ss"
    );
  }

  return Utilities.formatDate(value, timezone, 'yyyy-MM-dd');
}

function getTimezone_() {
  return PropertiesService
    .getScriptProperties()
    .getProperty('TIMEZONE') || CONFIG.TIMEZONE;
}

function findRecordRow_(sheet, idField, id) {
  if (!id) return -1;

  const headers = getHeaders_(sheet);
  const idIndex = headers.indexOf(idField);

  if (idIndex < 0) {
    throw new Error('ID column not found: ' + idField);
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < CONFIG.DATA_START_ROW) {
    return -1;
  }

  const values = sheet
    .getRange(
      CONFIG.DATA_START_ROW,
      idIndex + 1,
      lastRow - CONFIG.DATA_START_ROW + 1,
      1
    )
    .getValues();

  const index = values.findIndex(
    row => String(row[0]) === String(id)
  );

  return index < 0 ? -1 : index + CONFIG.DATA_START_ROW;
}

function appendRecord_(sheet, data) {
  const headers = getHeaders_(sheet);

  const row = headers.map(header => {
    return data[header] !== undefined ? data[header] : '';
  });

  sheet.appendRow(row);
}

function updateRecord_(sheet, rowNumber, data) {
  const headers = getHeaders_(sheet);

  const current = sheet
    .getRange(rowNumber, 1, 1, headers.length)
    .getValues()[0];

  const updated = headers.map((header, index) => {
    return data[header] !== undefined
      ? data[header]
      : current[index];
  });

  sheet
    .getRange(rowNumber, 1, 1, headers.length)
    .setValues([updated]);
}

function newId_() {
  return Utilities.getUuid();
}

function now_() {
  return Utilities.formatDate(
    new Date(),
    getTimezone_(),
    "yyyy-MM-dd'T'HH:mm:ss"
  );
}

function validateRequestId_(value) {
  const requestId = String(value || '').trim().toLowerCase();
  if (!requestId) return '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)) {
    throw new Error('request_id must be a UUID.');
  }
  return requestId;
}

function canonicalizeRequestPayload_(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalizeRequestPayload_);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = canonicalizeRequestPayload_(value[key]);
      return result;
    }, {});
  }
  return value;
}

function fingerprintRequest_(action, payload) {
  const serialized = JSON.stringify([
    action,
    canonicalizeRequestPayload_(payload)
  ]);
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    serialized,
    Utilities.Charset.UTF_8
  );
  return Utilities.base64EncodeWebSafe(digest);
}

function getIdempotencySheet_() {
  const spreadsheet = getSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(CONFIG.IDEMPOTENCY_SHEET);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(CONFIG.IDEMPOTENCY_SHEET);
    sheet
      .getRange(CONFIG.HEADER_ROW, 1, 1, IDEMPOTENCY_HEADERS.length)
      .setValues([IDEMPOTENCY_HEADERS]);
  } else {
    const range = sheet.getRange(
      CONFIG.HEADER_ROW,
      1,
      1,
      IDEMPOTENCY_HEADERS.length
    );
    const currentHeaders = range.getValues()[0].map(value => String(value).trim());

    if (currentHeaders.every(header => !header)) {
      range.setValues([IDEMPOTENCY_HEADERS]);
    } else if (currentHeaders.some((header, index) => header !== IDEMPOTENCY_HEADERS[index])) {
      throw new Error('Idempotency ledger headers are invalid.');
    }
  }

  const visibleSheets = spreadsheet.getSheets().filter(item => !item.isSheetHidden());
  if (!sheet.isSheetHidden() && visibleSheets.length > 1) {
    sheet.hideSheet();
  }

  return sheet;
}

function findIdempotencyRow_(sheet, requestId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < CONFIG.DATA_START_ROW) return -1;

  const values = sheet
    .getRange(
      CONFIG.DATA_START_ROW,
      1,
      lastRow - CONFIG.DATA_START_ROW + 1,
      1
    )
    .getDisplayValues();
  const index = values.findIndex(row => String(row[0]) === requestId);
  return index < 0 ? -1 : index + CONFIG.DATA_START_ROW;
}

function saveRecordAction_(action, key, payload) {
  return withWriteIdempotency_(
    action,
    payload.request_id,
    payload.data || {},
    requestId => {
      const data = Object.assign({}, payload.data || {});
      const idField = CONFIG.ID_FIELDS[key];
      const isIdempotentCreate = Boolean(requestId && !data[idField]);

      if (isIdempotentCreate) data[idField] = requestId;
      return saveRecord_(key, data, isIdempotentCreate);
    }
  );
}

function getIdempotencyEntityId_(action, result) {
  const fields = {
    saveApplication: 'application_id',
    saveTryout: 'tryout_id',
    saveSession: 'session_id',
    saveScheduleEntry: 'schedule_id',
    saveNote: 'note_id',
    saveVocabulary: 'vocabulary_id',
    deleteApplication: 'id',
    deleteTryout: 'id',
    deleteSession: 'id',
    deleteScheduleEntry: 'id',
    deleteNote: 'note_id',
    deleteVocabulary: 'vocabulary_id',
    bulkImportVocabularyBatch: 'batch_key'
  };
  const field = fields[action];
  return field && result ? String(result[field] || '') : '';
}

function getIdempotentResult_(action, entityId) {
  if (action === 'saveSettings') return getSettings_();
  if (action.indexOf('delete') === 0) {
    return { deleted: true, id: entityId };
  }

  if (!entityId) {
    throw new Error('Completed idempotency record is missing its entity ID.');
  }

  if (action === 'saveNote') return getNote_(entityId);
  if (action === 'saveVocabulary') return getVocabulary_(entityId);
  if (action === 'bulkImportVocabularyBatch') return getVocabularyImportBatchResult_(entityId);
  if (action === 'saveSession') {
    const session = listSessions_({}).find(item => item.session_id === entityId);
    if (session) return session;
  }

  const targets = {
    saveApplication: ['applications', 'application_id'],
    saveTryout: ['tryouts', 'tryout_id'],
    saveScheduleEntry: ['schedules', 'schedule_id']
  };
  const target = targets[action];
  if (target) {
    const record = getRecords_(target[0]).find(item => item[target[1]] === entityId);
    if (record) return record;
  }

  throw new Error('Completed idempotency result is no longer available.');
}

function withWriteIdempotency_(action, requestIdValue, payload, operation) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const requestId = validateRequestId_(requestIdValue);
    if (!requestId) return operation('');

    const sheet = getIdempotencySheet_();
    const fingerprint = fingerprintRequest_(action, payload);
    let row = findIdempotencyRow_(sheet, requestId);
    let createdAt = now_();

    if (row > 0) {
      const values = sheet
        .getRange(row, 1, 1, IDEMPOTENCY_HEADERS.length)
        .getValues()[0];
      const priorAction = String(values[1]);
      const priorFingerprint = String(values[2]);
      const status = String(values[3]);

      if (priorAction !== action || priorFingerprint !== fingerprint) {
        throw new Error('request_id sudah digunakan untuk payload yang berbeda.');
      }
      if (status === 'COMPLETE') {
        return getIdempotentResult_(action, String(values[4] || ''));
      }
      if (status !== 'PENDING') {
        throw new Error('Status request_id tidak valid; gunakan ID baru untuk operasi baru.');
      }
      createdAt = String(values[5] || createdAt);
    } else {
      row = Math.max(CONFIG.DATA_START_ROW, sheet.getLastRow() + 1);
      sheet.getRange(row, 1, 1, IDEMPOTENCY_HEADERS.length).setValues([[
        requestId,
        action,
        fingerprint,
        'PENDING',
        '',
        createdAt,
        createdAt
      ]]);
    }

    const result = operation(requestId);
    const entityId = getIdempotencyEntityId_(action, result);
    sheet.getRange(row, 4, 1, 4).setValues([[
      'COMPLETE',
      entityId,
      createdAt,
      now_()
    ]]);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function validateDate_(value, fieldName) {
  const text = String(value || '');

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(fieldName + ' must use YYYY-MM-DD.');
  }

  const parts = text.split('-').map(Number);
  const date = new Date(
    Date.UTC(parts[0], parts[1] - 1, parts[2])
  );

  if (
    date.getUTCFullYear() !== parts[0] ||
    date.getUTCMonth() !== parts[1] - 1 ||
    date.getUTCDate() !== parts[2]
  ) {
    throw new Error(fieldName + ' is not a valid date.');
  }

  return text;
}

function validateTime_(value, fieldName) {
  const text = String(value || '');

  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
    throw new Error(fieldName + ' must use HH:mm.');
  }

  return text;
}

function validateNumber_(value, fieldName, min, max) {
  if (value === '' || value === null || value === undefined) {
    return '';
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(
      fieldName + ' must be between ' + min + ' and ' + max + '.'
    );
  }

  return number;
}


/* =====================================================
   4. GENERIC CRUD
===================================================== */

function listRecords_(key) {
  return getRecords_(key);
}

function saveRecord_(key, input, allowCreateWithId) {
  const sheet = getSheet_(key);
  const idField = CONFIG.ID_FIELDS[key];

  if (!idField) {
    throw new Error('ID configuration missing for ' + key);
  }

  const data = Object.assign({}, input);
  const currentTime = now_();

  if (key === 'applications') {
    if (!String(data.application_name || '').trim()) {
      throw new Error('application_name is required.');
    }

    const duplicate = getRecords_(key).find(item =>
      String(item.application_name || '').toLowerCase() ===
        String(data.application_name).trim().toLowerCase() &&
      item.application_id !== data.application_id
    );

    if (duplicate) {
      throw new Error('Application name already exists.');
    }
  }

  if (key === 'tryouts') {
    data.tryout_date = validateDate_(
      data.tryout_date,
      'tryout_date'
    );

    CONFIG.SUBTESTS.forEach(field => {
      data[field] = validateNumber_(data[field], field, 100, 1000);
    });

    if (data.overall_score !== undefined && data.overall_score !== '') {
      data.overall_score = validateNumber_(
        data.overall_score,
        'overall_score',
        100,
        1000
      );
    }

    if (!String(data.tryout_name || '').trim()) {
      throw new Error('tryout_name is required.');
    }
  }

  if (data[idField]) {
    const row = findRecordRow_(sheet, idField, data[idField]);

    if (row < 0 && !allowCreateWithId) {
      throw new Error('Record not found.');
    }

    if (row > 0) {
      data.updated_at = currentTime;
      updateRecord_(sheet, row, data);
    } else {
      data.created_at = currentTime;
      if (getHeaders_(sheet).includes('updated_at')) {
        data.updated_at = currentTime;
      }
      appendRecord_(sheet, data);
    }

  } else {
    data[idField] = newId_();
    data.created_at = currentTime;

    if (getHeaders_(sheet).includes('updated_at')) {
      data.updated_at = currentTime;
    }

    appendRecord_(sheet, data);
  }

  return data;
}

function deleteRecord_(key, id) {
  if (!id) throw new Error('Record ID is required.');

  const sheet = getSheet_(key);
  const idField = CONFIG.ID_FIELDS[key];
  const row = findRecordRow_(sheet, idField, id);

  if (row < 0) {
    throw new Error('Record not found.');
  }

  sheet.deleteRow(row);

  return {
    deleted: true,
    id: id
  };
}

function deleteRecordIfExists_(key, id) {
  if (!id) throw new Error('Record ID is required.');
  const sheet = getSheet_(key);
  const idField = CONFIG.ID_FIELDS[key];
  if (findRecordRow_(sheet, idField, id) < 0) {
    return { deleted: true, id: id };
  }
  return deleteRecord_(key, id);
}


/* =====================================================
   5. SETTINGS
===================================================== */

function getSettings_() {
  const records = getRecords_('settings');
  const settings = {};

  records.forEach(row => {
    settings[row.setting_key] = row.setting_value;
  });

  return settings;
}

function getAppData_() {
  const startedAt = Date.now();
  const data = {
    settings: getSettings_(),
    applications: listRecords_('applications'),
    tryouts: listRecords_('tryouts'),
    sessions: listSessions_({}),
    activityTypes: listRecords_('activityTypes'),
    schedules: listSchedule_({})
  };
  logPerformance_('[APP-DATA]', {
    duration_ms: Date.now() - startedAt,
    counts: {
      applications: data.applications.length,
      tryouts: data.tryouts.length,
      sessions: data.sessions.length,
      activity_types: data.activityTypes.length,
      schedules: data.schedules.length
    }
  });
  return data;
}

function saveSettings_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Settings object is required.');
  }

  const sheet = getSheet_('settings');
  const headers = getHeaders_(sheet);
  const records = getRecords_('settings');

  const keyIndex = headers.indexOf('setting_key');
  const valueIndex = headers.indexOf('setting_value');
  const updatedIndex = headers.indexOf('updated_at');

  if (keyIndex < 0 || valueIndex < 0) {
    throw new Error('Required settings columns not found.');
  }

  Object.keys(input).forEach(key => {
    const row = records.findIndex(
      item => String(item.setting_key) === key
    );

    if (row < 0) {
      throw new Error('Unknown setting: ' + key);
    }

    const actualRow = row + CONFIG.DATA_START_ROW;

    sheet.getRange(actualRow, valueIndex + 1)
      .setValue(input[key]);

    if (updatedIndex >= 0) {
      sheet.getRange(actualRow, updatedIndex + 1)
        .setValue(now_());
    }
  });

  return getSettings_();
}


/* =====================================================
   6. STUDY SESSIONS
===================================================== */

function listSessions_(p) {
  const sessions = getRecords_('sessions');
  const relations = getRecords_('sessionSubtests');
  const groupingStartedAt = Date.now();
  const subtestsBySession = Object.create(null);
  relations.forEach(item => {
    const sessionId = String(item.session_id || '');
    if (!subtestsBySession[sessionId]) subtestsBySession[sessionId] = [];
    subtestsBySession[sessionId].push(item.subtest_code);
  });

  const result = sessions.filter(session => {
    if (p.start_date && session.study_date < p.start_date) {
      return false;
    }

    if (p.end_date && session.study_date > p.end_date) {
      return false;
    }

    return true;
  }).map(session => {
    session.subtests = subtestsBySession[String(session.session_id)] || [];
    return session;
  });
  logPerformance_('[PROCESSING]', {
    operation: 'session_subtest_grouping',
    duration_ms: Date.now() - groupingStartedAt,
    sessions: sessions.length,
    relations: relations.length
  });
  return result;
}

function saveSession_(input, requestId, lockHeld) {
  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);

  try {
    const data = Object.assign({}, input);

    data.study_date = validateDate_(
      data.study_date,
      'study_date'
    );

    data.start_time = validateTime_(
      data.start_time,
      'start_time'
    );

    data.duration_minutes = validateNumber_(
      data.duration_minutes,
      'duration_minutes',
      1,
      1440
    );

    const subtests = Array.isArray(data.subtests)
      ? [...new Set(data.subtests)]
      : [];

    subtests.forEach(code => {
      if (!CONFIG.SUBTESTS.includes(code)) {
        throw new Error('Invalid subtest: ' + code);
      }
    });

    delete data.subtests;

    if (!data.session_id && requestId) data.session_id = requestId;
    const saved = saveRecord_('sessions', data, Boolean(requestId));
    const relationSheet = getSheet_('sessionSubtests');

    const existing = getRecords_('sessionSubtests')
      .filter(item => item.session_id === saved.session_id);

    existing.forEach(item => {
      const row = findRecordRow_(
        relationSheet,
        'session_subtest_id',
        item.session_subtest_id
      );

      if (row > 0) relationSheet.deleteRow(row);
    });

    subtests.forEach(code => {
      appendRecord_(relationSheet, {
        session_subtest_id: newId_(),
        session_id: saved.session_id,
        subtest_code: code,
        created_at: now_()
      });
    });

    saved.subtests = subtests;
    return saved;

  } finally {
    if (lock) lock.releaseLock();
  }
}

function deleteSession_(id, lockHeld) {
  if (!id) throw new Error('session_id is required.');

  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);

  try {
    const relationSheet = getSheet_('sessionSubtests');

    const relations = getRecords_('sessionSubtests')
      .filter(item => item.session_id === id);

    relations.forEach(item => {
      const row = findRecordRow_(
        relationSheet,
        'session_subtest_id',
        item.session_subtest_id
      );

      if (row > 0) relationSheet.deleteRow(row);
    });

    return deleteRecord_('sessions', id);

  } finally {
    if (lock) lock.releaseLock();
  }
}

function deleteSessionIfExists_(id) {
  if (!id) throw new Error('session_id is required.');
  const exists = getRecords_('sessions').some(item => item.session_id === id);
  if (!exists) return { deleted: true, id: id };
  return deleteSession_(id, true);
}


/* =====================================================
   7. SCHEDULE
===================================================== */

function listSchedule_(p) {
  return getRecords_('schedules').filter(item => {
    if (p.start_date && item.schedule_date < p.start_date) {
      return false;
    }

    if (p.end_date && item.schedule_date > p.end_date) {
      return false;
    }

    return true;
  });
}

function saveScheduleEntry_(input, requestId) {
  const data = Object.assign({}, input);

  data.schedule_date = validateDate_(
    data.schedule_date,
    'schedule_date'
  );

  const validCodes = getRecords_('activityTypes')
    .filter(item => String(item.is_active).toUpperCase() !== 'FALSE')
    .map(item => item.activity_code);

  if (!validCodes.includes(data.activity_code)) {
    throw new Error('Invalid or inactive activity_code.');
  }

  const duplicate = getRecords_('schedules').find(item =>
    item.schedule_date === data.schedule_date &&
    item.activity_code === data.activity_code &&
    item.schedule_id !== data.schedule_id
  );

  if (duplicate) {
    throw new Error('This activity already exists on this date.');
  }

  if (!data.schedule_id && requestId) data.schedule_id = requestId;
  return saveRecord_('schedules', data, Boolean(requestId));
}


/* =====================================================
   8. MEMORI KESALAHAN - HELPERS
===================================================== */

function parseNoteContent_(content) {
  if (content === null || content === undefined || content === '') {
    throw new Error('Note content is required.');
  }

  let parsed = content;

  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error('Note content must be valid JSON.');
    }
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.type !== 'doc'
  ) {
    throw new Error('Invalid rich text document format.');
  }

  const serialized = JSON.stringify(parsed);

  if (serialized.length > 45000) {
    throw new Error('Note content is too large.');
  }

  return serialized;
}

function validateNoteCategory_(category) {
  const value = String(category || '').toUpperCase();

  if (!CONFIG.NOTE_CATEGORIES.includes(value)) {
    throw new Error('Category must be UTBK or RANDOM.');
  }

  return value;
}

function validateNoteSubtests_(subtests) {
  if (!Array.isArray(subtests)) {
    throw new Error('Subtests must be an array.');
  }

  const unique = [...new Set(
    subtests.map(code => String(code).toUpperCase())
  )];

  unique.forEach(code => {
    if (!CONFIG.SUBTESTS.includes(code)) {
      throw new Error('Invalid subtest: ' + code);
    }
  });

  return unique;
}

function parseStoredNoteContent_(content) {
  if (!content) return null;

  if (typeof content === 'object') return content;

  try {
    return JSON.parse(String(content));
  } catch (error) {
    return null;
  }
}

function getNoteRelations_() {
  return getRecords_('noteSubtests');
}

function getNoteSubtests_(noteId, relations) {
  return (relations || getNoteRelations_())
    .filter(item => String(item.note_id) === String(noteId))
    .map(item => item.subtest_code);
}

function getTryoutById_(tryoutId) {
  if (!tryoutId) return null;

  return getRecords_('tryouts').find(item =>
    String(item.tryout_id) === String(tryoutId)
  ) || null;
}

function enrichNote_(note, relations, tryouts) {
  const result = Object.assign({}, note);

  result.content = parseStoredNoteContent_(note.content);
  result.subtests = getNoteSubtests_(note.note_id, relations);

  const tryout = (tryouts || []).find(item =>
    String(item.tryout_id) === String(note.tryout_id)
  );

  result.tryout = tryout ? {
    tryout_id: tryout.tryout_id,
    tryout_name: tryout.tryout_name,
    tryout_date: tryout.tryout_date
  } : null;

  return result;
}

function deleteNoteRelations_(noteId) {
  const sheet = getSheet_('noteSubtests');
  const records = getRecords_('noteSubtests')
    .filter(item => String(item.note_id) === String(noteId));

  const rows = records
    .map(item => findRecordRow_(
      sheet,
      'note_subtest_id',
      item.note_subtest_id
    ))
    .filter(row => row > 0)
    .sort((a, b) => b - a);

  rows.forEach(row => sheet.deleteRow(row));
}

function saveNoteRelations_(noteId, subtests) {
  const sheet = getSheet_('noteSubtests');

  deleteNoteRelations_(noteId);

  subtests.forEach(code => {
    appendRecord_(sheet, {
      note_subtest_id: newId_(),
      note_id: noteId,
      subtest_code: code,
      created_at: now_()
    });
  });
}


/* =====================================================
   9. MEMORI KESALAHAN - LIST & PAGINATION
===================================================== */

function listNotes_(p) {
  const page = Math.max(1, parseInt(p.page, 10) || 1);

  const requestedPerPage =
    parseInt(p.per_page, 10) || CONFIG.NOTES_DEFAULT_PER_PAGE;

  const perPage = Math.min(
    CONFIG.NOTES_MAX_PER_PAGE,
    Math.max(1, requestedPerPage)
  );

  const search = String(p.search || '')
    .trim()
    .toLowerCase();

  const category = String(p.category || '')
    .trim()
    .toUpperCase();

  const subtestCode = String(p.subtest_code || '')
    .trim()
    .toUpperCase();

  if (category && !CONFIG.NOTE_CATEGORIES.includes(category)) {
    throw new Error('Invalid note category.');
  }

  if (
    subtestCode &&
    !CONFIG.SUBTESTS.includes(subtestCode)
  ) {
    throw new Error('Invalid subtest filter.');
  }

  if (category === 'RANDOM' && subtestCode) {
    throw new Error('Random notes cannot be filtered by subtest.');
  }

  const notes = getRecords_('notes');
  const relations = getNoteRelations_();
  const tryouts = getRecords_('tryouts');

  let filtered = notes.filter(note => {
    if (category && note.category !== category) {
      return false;
    }

    if (subtestCode) {
      const subtests = getNoteSubtests_(note.note_id, relations);

      if (!subtests.includes(subtestCode)) {
        return false;
      }
    }

    if (search) {
      const contentText = String(note.content || '')
        .toLowerCase();

      const dateText = String(note.note_date || '')
        .toLowerCase();

      const tryout = tryouts.find(item =>
        String(item.tryout_id) === String(note.tryout_id)
      );

      const tryoutName = tryout
        ? String(tryout.tryout_name || '').toLowerCase()
        : '';

      const searchable = [
        contentText,
        dateText,
        String(note.category || '').toLowerCase(),
        tryoutName
      ].join(' ');

      if (!searchable.includes(search)) {
        return false;
      }
    }

    return true;
  });

  filtered.sort((a, b) => {
    const dateCompare = String(b.note_date || '')
      .localeCompare(String(a.note_date || ''));

    if (dateCompare !== 0) return dateCompare;

    return String(b.created_at || '')
      .localeCompare(String(a.created_at || ''));
  });

  const totalItems = filtered.length;
  const totalPages = Math.ceil(totalItems / perPage);

  const safePage = totalPages === 0
    ? 1
    : Math.min(page, totalPages);

  const startIndex = (safePage - 1) * perPage;

  const items = filtered
    .slice(startIndex, startIndex + perPage)
    .map(note => enrichNote_(note, relations, tryouts));

  return {
    items: items,
    current_page: safePage,
    per_page: perPage,
    total_items: totalItems,
    total_pages: totalPages
  };
}


/* =====================================================
   10. MEMORI KESALAHAN - GET DETAIL
===================================================== */

function getNote_(noteId) {
  if (!noteId) {
    throw new Error('note_id is required.');
  }

  const note = getRecords_('notes').find(item =>
    String(item.note_id) === String(noteId)
  );

  if (!note) {
    throw new Error('Note not found.');
  }

  return enrichNote_(
    note,
    getNoteRelations_(),
    getRecords_('tryouts')
  );
}


/* =====================================================
   11. MEMORI KESALAHAN - CREATE & UPDATE
===================================================== */

function saveNote_(input, requestId, lockHeld) {
  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);

  try {
    const data = Object.assign({}, input);

    data.note_date = validateDate_(
      data.note_date,
      'note_date'
    );

    data.category = validateNoteCategory_(data.category);
    data.content = parseNoteContent_(data.content);

    let subtests = Array.isArray(data.subtests)
      ? validateNoteSubtests_(data.subtests)
      : [];

    data.tryout_id = String(data.tryout_id || '').trim();

    if (data.category === 'RANDOM') {
      subtests = [];
      data.tryout_id = '';
    }

    if (data.tryout_id) {
      const tryout = getTryoutById_(data.tryout_id);

      if (!tryout) {
        throw new Error('Selected Try Out does not exist.');
      }
    }

    delete data.subtests;

    const sheet = getSheet_('notes');
    const currentTime = now_();

    let saved;

    if (data.note_id) {
      const row = findRecordRow_(
        sheet,
        'note_id',
        data.note_id
      );

      if (row < 0) {
        throw new Error('Note not found.');
      }

      data.updated_at = currentTime;

      updateRecord_(sheet, row, data);

      saved = Object.assign({}, data);

    } else {
      data.note_id = requestId || newId_();
      data.created_at = currentTime;
      data.updated_at = currentTime;

      appendRecord_(sheet, data);

      saved = Object.assign({}, data);
    }

    saveNoteRelations_(saved.note_id, subtests);

    saved.subtests = subtests;

    return enrichNote_(
      saved,
      getNoteRelations_(),
      getRecords_('tryouts')
    );

  } finally {
    if (lock) lock.releaseLock();
  }
}


/* =====================================================
   12. MEMORI KESALAHAN - DELETE
===================================================== */

function deleteNote_(noteId, lockHeld) {
  if (!noteId) {
    throw new Error('note_id is required.');
  }

  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);

  try {
    const sheet = getSheet_('notes');

    const row = findRecordRow_(
      sheet,
      'note_id',
      noteId
    );

    if (row < 0) {
      throw new Error('Note not found.');
    }

    deleteNoteRelations_(noteId);
    sheet.deleteRow(row);

    return {
      deleted: true,
      note_id: noteId
    };

  } finally {
    if (lock) lock.releaseLock();
  }
}

function deleteNoteIfExists_(noteId) {
  if (!noteId) throw new Error('note_id is required.');
  const exists = getRecords_('notes').some(item => item.note_id === noteId);
  if (!exists) return { deleted: true, note_id: noteId };
  return deleteNote_(noteId, true);
}

/* =====================================================
   13. PERSONAL VOCABULARY
===================================================== */

function validateVocabularyInput_(input) {
  const data = Object.assign({}, input);
  data.language = String(data.language || '').trim().toUpperCase();
  data.word = String(data.word || '').trim();
  data.definition = String(data.definition || '').trim();
  data.part_of_speech = String(data.part_of_speech || '').trim().toUpperCase();
  data.example_sentence = String(data.example_sentence || '').trim();

  if (!CONFIG.VOCABULARY_LANGUAGES.includes(data.language)) {
    throw new Error('Invalid vocabulary language.');
  }
  if (!data.word) throw new Error('word is required.');
  if (!data.definition) throw new Error('definition is required.');
  if (!CONFIG.VOCABULARY_PARTS_OF_SPEECH.includes(data.part_of_speech)) {
    throw new Error('Invalid part_of_speech.');
  }
  if (!Array.isArray(data.synonyms)) throw new Error('synonyms must be an array.');

  const seen = {};
  data.synonyms = data.synonyms
    .map(value => String(value || '').trim())
    .filter(value => {
      if (!value) return false;
      const key = value.toLowerCase();
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });

  return data;
}

function readVocabularySheet_(key) {
  const readStartedAt = Date.now();
  const sheet = getSheet_(key);
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) {
    throw new Error('No headers found in ' + sheet.getName());
  }

  const lastRow = sheet.getLastRow();
  const endRow = Math.max(lastRow, CONFIG.HEADER_ROW);
  const values = sheet.getRange(
    CONFIG.HEADER_ROW,
    1,
    endRow - CONFIG.HEADER_ROW + 1,
    lastColumn
  ).getValues();
  const headers = values[0].map(value => String(value).trim());
  const rows = values.slice(1).reduce((records, row, index) => {
    if (row.some(value => value !== '' && value !== null)) {
      records.push({
        rowNumber: CONFIG.DATA_START_ROW + index,
        record: rowToObject_(headers, row)
      });
    }
    return records;
  }, []);

  logPerformance_('[GOOGLE-SHEETS]', {
    sheet: sheet.getName(),
    duration_ms: Date.now() - readStartedAt,
    rows_read: values.length - 1,
    records: rows.length,
    get_values_calls: 1
  });
  return { sheet, headers, rows };
}

function getVocabularyRecords_(key) {
  return readVocabularySheet_(key).rows.map(item => item.record);
}

function getVocabularySynonyms_(vocabularyId, synonymRecords) {
  const records = synonymRecords === undefined
    ? getVocabularyRecords_('vocabularySynonyms')
    : synonymRecords;

  const synonymsByVocabularyId = indexVocabularySynonyms_(records);
  return synonymsByVocabularyId[String(vocabularyId)] || [];
}

function enrichVocabulary_(item, synonymRecords) {
  const result = Object.assign({}, item);
  result.synonyms = getVocabularySynonyms_(item.vocabulary_id, synonymRecords);
  return result;
}

function indexVocabularySynonyms_(synonymRecords) {
  const synonymsByVocabularyId = Object.create(null);

  synonymRecords.forEach(item => {
    const vocabularyId = String(item.vocabulary_id || '');
    if (!synonymsByVocabularyId[vocabularyId]) {
      synonymsByVocabularyId[vocabularyId] = [];
    }
    synonymsByVocabularyId[vocabularyId].push({
      synonym: String(item.synonym || '').trim(),
      sortOrder: Number(item.sort_order || 0)
    });
  });

  Object.keys(synonymsByVocabularyId).forEach(vocabularyId => {
    synonymsByVocabularyId[vocabularyId].sort((a, b) => a.sortOrder - b.sortOrder);
    synonymsByVocabularyId[vocabularyId] = synonymsByVocabularyId[vocabularyId]
      .map(item => item.synonym)
      .filter(Boolean);
  });

  return synonymsByVocabularyId;
}

function logVocabularyTiming_(action, timings) {
  if (typeof console !== 'undefined' && console.log) {
    console.log('Vocabulary performance ' + JSON.stringify({
      action: action,
      durations_ms: timings
    }));
  }
}

function alphabetOf_(word) {
  const first = String(word || '').trim().charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : '#';
}

function listVocabularies_(p) {
  const requestStart = Date.now();
  const language = String(p.language || 'EN').trim().toUpperCase();
  if (!CONFIG.VOCABULARY_LANGUAGES.includes(language)) {
    throw new Error('Invalid vocabulary language.');
  }
  const search = String(p.search || '').trim().toLowerCase();
  const letter = String(p.letter || '').trim().toUpperCase();
  if (letter && !/^[A-Z]$/.test(letter)) throw new Error('Invalid letter filter.');

  const page = Math.max(1, parseInt(p.page, 10) || 1);
  const requestedPerPage = parseInt(p.per_page, 10) || CONFIG.VOCABULARIES_DEFAULT_PER_PAGE;
  const perPage = Math.min(CONFIG.VOCABULARIES_MAX_PER_PAGE, Math.max(1, requestedPerPage));

  const vocabularyReadStart = Date.now();
  const vocabularies = getVocabularyRecords_('vocabularies');
  const vocabularyReadMs = Date.now() - vocabularyReadStart;

  const synonymsReadStart = Date.now();
  const synonymRecords = getVocabularyRecords_('vocabularySynonyms');
  const synonymsReadMs = Date.now() - synonymsReadStart;
  const groupingStart = Date.now();
  const synonymsByVocabularyId = indexVocabularySynonyms_(synonymRecords);
  const groupingMs = Date.now() - groupingStart;

  const filteringStart = Date.now();
  const filteredLanguage = vocabularies.filter(item =>
    String(item.language || '').toUpperCase() === language
  );
  const alphabetCounts = {};
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(value => { alphabetCounts[value] = 0; });
  filteredLanguage.forEach(item => {
    const alphabet = alphabetOf_(item.word);
    if (alphabetCounts[alphabet] !== undefined) alphabetCounts[alphabet]++;
  });

  let filtered = filteredLanguage.filter(item => {
    if (letter && alphabetOf_(item.word) !== letter) return false;
    if (!search) return true;
    const synonyms = synonymsByVocabularyId[String(item.vocabulary_id)] || [];
    const searchable = [
      String(item.word || '').toLowerCase(),
      String(item.definition || '').toLowerCase(),
      ...synonyms.map(synonym => synonym.toLowerCase())
    ];
    return searchable.some(value => value.indexOf(search) >= 0);
  });
  const filteringMs = Date.now() - filteringStart;

  const sortingStart = Date.now();
  filtered.sort((a, b) =>
    String(a.word || '').toLocaleLowerCase().localeCompare(
      String(b.word || '').toLocaleLowerCase(),
      'id',
      { numeric: true, sensitivity: 'base' }
    )
  );
  const sortingMs = Date.now() - sortingStart;

  const paginationStart = Date.now();
  const totalItems = filtered.length;
  const totalPages = Math.ceil(totalItems / perPage);
  const safePage = totalPages === 0 ? 1 : Math.min(page, totalPages);
  const startIndex = (safePage - 1) * perPage;
  const items = filtered
    .slice(startIndex, startIndex + perPage)
    .map(item => ({
      vocabulary_id: item.vocabulary_id,
      language: item.language,
      word: item.word,
      part_of_speech: item.part_of_speech,
      definition: item.definition,
      synonyms: synonymsByVocabularyId[String(item.vocabulary_id)] || [],
      example_sentence: item.example_sentence
    }));
  const paginationMs = Date.now() - paginationStart;
  const totalMs = Date.now() - requestStart;

  logVocabularyTiming_('listVocabularies', {
    read_vocabularies: vocabularyReadMs,
    read_synonyms: synonymsReadMs,
    grouping: groupingMs,
    filtering: filteringMs,
    sorting: sortingMs,
    pagination: paginationMs,
    total_execution: totalMs
  });

  return {
    items,
    current_page: safePage,
    per_page: perPage,
    total_items: totalItems,
    total_pages: totalPages,
    alphabet_counts: alphabetCounts
  };
}

function getVocabulary_(vocabularyId) {
  const requestStart = Date.now();
  if (!vocabularyId) {
    logVocabularyTiming_('getVocabulary', {
      read_vocabularies: 0,
      read_synonyms: null,
      total_execution: Date.now() - requestStart
    });
    throw new Error('vocabulary_id is required.');
  }

  const vocabularyReadStart = Date.now();
  const item = getVocabularyRecords_('vocabularies').find(record =>
    String(record.vocabulary_id) === String(vocabularyId)
  );
  const vocabularyReadMs = Date.now() - vocabularyReadStart;
  if (!item) {
    logVocabularyTiming_('getVocabulary', {
      read_vocabularies: vocabularyReadMs,
      read_synonyms: null,
      total_execution: Date.now() - requestStart
    });
    throw new Error('Vocabulary not found.');
  }

  const synonymReadStart = Date.now();
  const synonymRecords = getVocabularyRecords_('vocabularySynonyms');
  const synonymsReadMs = Date.now() - synonymReadStart;
  const result = enrichVocabulary_(item, synonymRecords);

  logVocabularyTiming_('getVocabulary', {
    read_vocabularies: vocabularyReadMs,
    read_synonyms: synonymsReadMs,
    total_execution: Date.now() - requestStart
  });

  return result;
}

function deleteVocabularySynonyms_(vocabularyId) {
  const synonymData = readVocabularySheet_('vocabularySynonyms');
  const rows = synonymData.rows
    .filter(item => String(item.record.vocabulary_id) === String(vocabularyId))
    .map(item => item.rowNumber)
    .sort((a, b) => b - a)
    .forEach(rowNumber => synonymData.sheet.deleteRow(rowNumber));
}

function saveVocabularySynonyms_(vocabularyId, synonyms) {
  deleteVocabularySynonyms_(vocabularyId);
  const sheet = getSheet_('vocabularySynonyms');
  synonyms.forEach((synonym, index) => {
    appendRecord_(sheet, {
      synonym_id: newId_(),
      vocabulary_id: vocabularyId,
      synonym: synonym,
      sort_order: index + 1,
      created_at: now_()
    });
  });
}

function saveVocabulary_(vocabularyId, input, lockHeld) {
  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);
  try {
    const data = validateVocabularyInput_(input);
    const sheet = getSheet_('vocabularies');
    const now = now_();
    let savedId = String(vocabularyId || '').trim();

    if (savedId) {
      const row = findRecordRow_(sheet, 'vocabulary_id', savedId);
      if (row < 0) throw new Error('Vocabulary not found.');
      updateRecord_(sheet, row, {
        language: data.language,
        word: data.word,
        part_of_speech: data.part_of_speech,
        definition: data.definition,
        example_sentence: data.example_sentence,
        updated_at: now
      });
    } else {
      savedId = newId_();
      appendRecord_(sheet, {
        vocabulary_id: savedId,
        language: data.language,
        word: data.word,
        part_of_speech: data.part_of_speech,
        definition: data.definition,
        example_sentence: data.example_sentence,
        created_at: now,
        updated_at: now
      });
    }

    saveVocabularySynonyms_(savedId, data.synonyms);
    return getVocabulary_(savedId);
  } finally {
    if (lock) lock.releaseLock();
  }
}

function vocabularyImportKey_(language, word) {
  return String(language || '').trim().toUpperCase() + '\u0000' +
    String(word || '').trim().normalize('NFC').toLowerCase();
}

function getVocabularyImportBatchSheet_() {
  const spreadsheet = getSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(VOCABULARY_IMPORT_CONFIG.BATCH_SHEET);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(VOCABULARY_IMPORT_CONFIG.BATCH_SHEET);
    sheet.getRange(CONFIG.HEADER_ROW, 1, 1, VOCABULARY_IMPORT_HEADERS.length)
      .setValues([VOCABULARY_IMPORT_HEADERS]);
  } else {
    const headers = sheet.getRange(
      CONFIG.HEADER_ROW,
      1,
      1,
      Math.max(sheet.getLastColumn(), VOCABULARY_IMPORT_HEADERS.length)
    ).getValues()[0].map(value => String(value).trim());
    if (headers.slice(0, VOCABULARY_IMPORT_HEADERS.length).every(value => !value)) {
      sheet.getRange(CONFIG.HEADER_ROW, 1, 1, VOCABULARY_IMPORT_HEADERS.length)
        .setValues([VOCABULARY_IMPORT_HEADERS]);
    } else if (VOCABULARY_IMPORT_HEADERS.some((header, index) => headers[index] !== header)) {
      throw new Error('Vocabulary import batch ledger headers are invalid.');
    }
  }

  const visibleSheets = spreadsheet.getSheets().filter(item => !item.isSheetHidden());
  if (!sheet.isSheetHidden() && visibleSheets.length > 1) sheet.hideSheet();
  return sheet;
}

function findVocabularyImportBatchRow_(sheet, importId, batchNumber) {
  const lastRow = sheet.getLastRow();
  if (lastRow < CONFIG.DATA_START_ROW) return -1;
  const keys = sheet.getRange(
    CONFIG.DATA_START_ROW,
    1,
    lastRow - CONFIG.DATA_START_ROW + 1,
    2
  ).getValues();
  const index = keys.findIndex(row =>
    String(row[0]) === importId && Number(row[1]) === batchNumber
  );
  return index < 0 ? -1 : index + CONFIG.DATA_START_ROW;
}

function readVocabularyImportBatchState_(sheet, rowNumber) {
  if (rowNumber < 0) return null;
  const values = sheet.getRange(rowNumber, 1, 1, VOCABULARY_IMPORT_HEADERS.length).getValues()[0];
  let state;
  try {
    state = JSON.parse(String(values[4] || '{}'));
  } catch (error) {
    throw new Error('Vocabulary import batch recovery data is invalid.');
  }
  return {
    importId: String(values[0]),
    batchNumber: Number(values[1]),
    payloadHash: String(values[2]),
    status: String(values[3]),
    state: state
  };
}

function writeVocabularyImportBatchState_(sheet, rowNumber, importId, batchNumber, payloadHash, status, state, createdAt) {
  const now = now_();
  const values = [[
    importId,
    batchNumber,
    payloadHash,
    status,
    JSON.stringify(state),
    createdAt || now,
    now
  ]];
  if (rowNumber < 0) {
    rowNumber = Math.max(CONFIG.DATA_START_ROW, sheet.getLastRow() + 1);
  }
  sheet.getRange(rowNumber, 1, 1, VOCABULARY_IMPORT_HEADERS.length).setValues(values);
  return rowNumber;
}

function getVocabularyImportBatchResult_(batchKey) {
  const parts = String(batchKey || '').split(':');
  if (parts.length !== 2) throw new Error('Vocabulary import batch key is invalid.');
  const sheet = getVocabularyImportBatchSheet_();
  const row = findVocabularyImportBatchRow_(sheet, parts[0], Number(parts[1]));
  const saved = readVocabularyImportBatchState_(sheet, row);
  if (!saved || saved.status !== 'COMPLETE' || !saved.state.result) {
    throw new Error('Completed vocabulary import batch result is unavailable.');
  }
  return Object.assign({}, saved.state.result, { batch_status: 'complete' });
}

function vocabularyImportError_(item, status, reason) {
  return {
    row_number: Number(item && item.row_number) || 0,
    word: String(item && item.word || '').trim(),
    language: String(item && item.language || '').trim().toUpperCase(),
    status: status,
    reason: reason
  };
}

function vocabularyRowsForImport_(headers, records) {
  return records.map(item => headers.map(header =>
    item[header] !== undefined ? item[header] : ''
  ));
}

function bulkImportVocabularyBatch_(payload) {
  const startedAt = Date.now();
  const timings = {};
  const batchNumber = Number(payload && payload.batch_number) || 0;
  const itemCount = Array.isArray(payload && payload.items) ? payload.items.length : 0;
  logPerformance_('[VOCABULARY-IMPORT]', {
    stage: 'request_received',
    batch_number: batchNumber,
    item_count: itemCount
  });
  try {
    return bulkImportVocabularyBatchImpl_(payload, timings);
  } finally {
    timings.total = Date.now() - startedAt;
    logVocabularyTiming_('bulkImportVocabularyBatch', timings);
    logPerformance_('[VOCABULARY-IMPORT]', {
      stage: 'response_returned',
      batch_number: batchNumber,
      item_count: itemCount,
      durations_ms: timings
    });
  }
}

function bulkImportVocabularyBatchImpl_(payload, timings) {
  const importId = validateRequestId_(payload.import_id);
  const batchNumber = Number(payload.batch_number);
  const totalRows = Number(payload.total_rows);
  const items = payload.items;

  const validationStartedAt = Date.now();
  if (!importId) throw new Error('import_id must be a UUID.');
  if (!Number.isInteger(batchNumber) || batchNumber < 1 ||
      batchNumber > Math.ceil(VOCABULARY_IMPORT_CONFIG.MAX_ROWS / VOCABULARY_IMPORT_CONFIG.BATCH_SIZE)) {
    throw new Error('batch_number is invalid.');
  }
  if (!Number.isInteger(totalRows) || totalRows < 1 || totalRows > VOCABULARY_IMPORT_CONFIG.MAX_ROWS) {
    throw new Error('CSV row limit exceeded.');
  }
  if (!Array.isArray(items) || items.length < 1 ||
      items.length > VOCABULARY_IMPORT_CONFIG.BATCH_SIZE || totalRows < items.length) {
    throw new Error('Vocabulary batch size is invalid.');
  }

  const payloadHash = fingerprintRequest_('bulkImportVocabularyBatch', {
    import_id: importId,
    batch_number: batchNumber,
    total_rows: totalRows,
    items: items
  });
  timings.request_validation = Date.now() - validationStartedAt;
  const batchSheet = getVocabularyImportBatchSheet_();
  let vocabularyData = null;
  let batchRow = findVocabularyImportBatchRow_(batchSheet, importId, batchNumber);
  let saved = readVocabularyImportBatchState_(batchSheet, batchRow);

  if (saved && saved.payloadHash !== payloadHash) {
    throw new Error('Batch identity was already used with a different payload.');
  }
  if (saved && saved.status === 'COMPLETE') {
    return Object.assign({}, saved.state.result, { batch_status: 'complete' });
  }
  if (saved && saved.status !== 'PREPARED') {
    throw new Error('Vocabulary import batch state is invalid.');
  }
  if (batchNumber > 1) {
    const previousRow = findVocabularyImportBatchRow_(batchSheet, importId, batchNumber - 1);
    const previousBatch = readVocabularyImportBatchState_(batchSheet, previousRow);
    if (!previousBatch || previousBatch.status !== 'COMPLETE') {
      throw new Error('Vocabulary import batches must be processed sequentially.');
    }
  }

  let state;
  let createdAt = saved ? null : now_();
  if (saved) {
    state = saved.state;
  } else {
    const existingReadStartedAt = Date.now();
    vocabularyData = readVocabularySheet_('vocabularies');
    timings.existing_vocabulary_read = Date.now() - existingReadStartedAt;
    const duplicateLookupStartedAt = Date.now();
    const storedVocabularies = vocabularyData.rows.map(item => item.record);
    const existingKeys = Object.create(null);
    storedVocabularies.forEach(record => {
      existingKeys[vocabularyImportKey_(record.language, record.word)] = true;
    });
    timings.duplicate_lookup_build = Date.now() - duplicateLookupStartedAt;

    state = { validCount: 0, errors: [], planned: [] };
    const fileKeys = Object.create(null);
    let validationDuration = 0;
    let duplicateDuration = 0;
    const planningStartedAt = Date.now();
    items.forEach(item => {
      let data;
      const rowValidationStartedAt = Date.now();
      try {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Vocabulary row must be an object.');
        }
        if (!Number.isInteger(Number(item.row_number)) || Number(item.row_number) < 2) {
          throw new Error('CSV row number is invalid.');
        }
        data = validateVocabularyInput_({
          language: item.language,
          word: item.word,
          part_of_speech: item.part_of_speech,
          definition: item.definition,
          synonyms: item.synonyms === undefined || item.synonyms === null
            ? []
            : item.synonyms,
          example_sentence: item.example_sentence
        });
      } catch (error) {
        state.errors.push(vocabularyImportError_(
          item,
          'failed_validation',
          error.message || 'Vocabulary row is invalid.'
        ));
        return;
      } finally {
        validationDuration += Date.now() - rowValidationStartedAt;
      }

      state.validCount++;
      const key = vocabularyImportKey_(data.language, data.word);
      const duplicateRowStartedAt = Date.now();
      if (existingKeys[key] || fileKeys[key]) {
        state.errors.push(vocabularyImportError_(item, 'skipped_duplicate', 'Duplicate vocabulary'));
        duplicateDuration += Date.now() - duplicateRowStartedAt;
        return;
      }
      duplicateDuration += Date.now() - duplicateRowStartedAt;
      fileKeys[key] = true;
      const vocabularyId = newId_();
      const created = now_();
      state.planned.push({
        row_number: Number(item.row_number),
        vocabulary_id: vocabularyId,
        key: key,
        data: data,
        vocabulary: {
          vocabulary_id: vocabularyId,
          language: data.language,
          word: data.word,
          part_of_speech: data.part_of_speech,
          definition: data.definition,
          example_sentence: data.example_sentence,
          created_at: created,
          updated_at: created
        },
        synonyms: data.synonyms.map((synonym, index) => ({
          synonym_id: newId_(),
          vocabulary_id: vocabularyId,
          synonym: synonym,
          sort_order: index + 1,
          created_at: created
        }))
      });
    });
    timings.vocabulary_validation = validationDuration;
    timings.duplicate_check = duplicateDuration;
    timings.plan_creation = Math.max(
      0,
      Date.now() - planningStartedAt - validationDuration - duplicateDuration
    );

    const prepareStartedAt = Date.now();
    batchRow = writeVocabularyImportBatchState_(
      batchSheet,
      batchRow,
      importId,
      batchNumber,
      payloadHash,
      'PREPARED',
      state,
      createdAt
    );
    timings.prepare_batch = Date.now() - prepareStartedAt;
  }

  if (!vocabularyData) {
    const existingReadStartedAt = Date.now();
    vocabularyData = readVocabularySheet_('vocabularies');
    timings.existing_vocabulary_read = Date.now() - existingReadStartedAt;
  }
  const storedVocabularies = vocabularyData.rows.map(item => item.record);
  const storedById = Object.create(null);
  const storedKeys = Object.create(null);
  storedVocabularies.forEach(record => {
    const id = String(record.vocabulary_id || '');
    storedById[id] = true;
    storedKeys[vocabularyImportKey_(record.language, record.word)] = id;
  });
  const synonymReadStartedAt = Date.now();
  const synonymData = readVocabularySheet_('vocabularySynonyms');
  const storedSynonyms = synonymData.rows.map(item => item.record);
  timings.existing_synonym_read = Date.now() - synonymReadStartedAt;
  const storedSynonymIds = Object.create(null);
  storedSynonyms.forEach(record => { storedSynonymIds[String(record.synonym_id || '')] = true; });

  const vocabularySheet = vocabularyData.sheet;
  const vocabularyHeaders = vocabularyData.headers;
  const synonymSheet = synonymData.sheet;
  const synonymHeaders = synonymData.headers;
  const vocabularyRows = [];
  const synonymRows = [];
  const importedRows = [];

  const duplicateRecheckStartedAt = Date.now();
  state.planned.forEach(plan => {
    const storedId = storedKeys[plan.key];
    if (storedId && storedId !== plan.vocabulary_id) {
      state.errors.push(vocabularyImportError_(
        { row_number: plan.row_number, word: plan.data.word, language: plan.data.language },
        'skipped_duplicate',
        'Duplicate vocabulary'
      ));
      return;
    }

    if (!storedById[plan.vocabulary_id]) {
      vocabularyRows.push(vocabularyRowsForImport_(vocabularyHeaders, [plan.vocabulary])[0]);
      storedById[plan.vocabulary_id] = true;
      storedKeys[plan.key] = plan.vocabulary_id;
    }
    plan.synonyms.forEach(synonym => {
      if (!storedSynonymIds[synonym.synonym_id]) {
        synonymRows.push(synonymHeaders.map(header =>
          synonym[header] !== undefined ? synonym[header] : ''
        ));
        storedSynonymIds[synonym.synonym_id] = true;
      }
    });
    importedRows.push({
      row_number: plan.row_number,
      word: plan.data.word,
      language: plan.data.language,
      status: 'imported',
      reason: ''
    });
  });
  timings.duplicate_recheck = Date.now() - duplicateRecheckStartedAt;

  const vocabularyWriteStartedAt = Date.now();
  if (vocabularyRows.length) {
    const startRow = Math.max(CONFIG.DATA_START_ROW, vocabularySheet.getLastRow() + 1);
    vocabularySheet.getRange(startRow, 1, vocabularyRows.length, vocabularyHeaders.length)
      .setValues(vocabularyRows);
  }
  timings.vocabulary_write = Date.now() - vocabularyWriteStartedAt;

  const synonymWriteStartedAt = Date.now();
  if (synonymRows.length) {
    const startRow = Math.max(CONFIG.DATA_START_ROW, synonymSheet.getLastRow() + 1);
    synonymSheet.getRange(startRow, 1, synonymRows.length, synonymHeaders.length)
      .setValues(synonymRows);
  }
  timings.synonym_write = Date.now() - synonymWriteStartedAt;
  const flushStartedAt = Date.now();
  SpreadsheetApp.flush();
  timings.flush = Date.now() - flushStartedAt;

  const responseBuildStartedAt = Date.now();
  const allErrors = state.errors.slice().sort((a, b) => a.row_number - b.row_number);
  const result = {
    import_id: importId,
    batch_number: batchNumber,
    batch_key: importId + ':' + batchNumber,
    batch_status: 'complete',
    total_received: items.length,
    total_valid: state.validCount,
    total_imported: importedRows.length,
    total_skipped: allErrors.filter(item => item.status === 'skipped_duplicate').length,
    total_failed: allErrors.filter(item => item.status === 'failed_validation' || item.status === 'failed_processing').length,
    errors: allErrors
  };
  state.result = result;
  writeVocabularyImportBatchState_(
    batchSheet,
    batchRow,
    importId,
    batchNumber,
    payloadHash,
    'COMPLETE',
    state,
    createdAt
  );
  timings.response_build_and_ledger = Date.now() - responseBuildStartedAt;
  return result;
}

function getVocabularyImportBatchStatus_(payload) {
  const startedAt = Date.now();
  const importId = validateRequestId_(payload && payload.import_id);
  const batchNumber = Number(payload && payload.batch_number);
  if (!importId) throw new Error('import_id must be a UUID.');
  if (!Number.isInteger(batchNumber) || batchNumber < 1 ||
      batchNumber > Math.ceil(VOCABULARY_IMPORT_CONFIG.MAX_ROWS / VOCABULARY_IMPORT_CONFIG.BATCH_SIZE)) {
    throw new Error('batch_number is invalid.');
  }

  const sheet = getSpreadsheet_().getSheetByName(VOCABULARY_IMPORT_CONFIG.BATCH_SHEET);
  if (!sheet) {
    return { import_id: importId, batch_number: batchNumber, batch_status: 'not_found' };
  }
  const row = findVocabularyImportBatchRow_(sheet, importId, batchNumber);
  const saved = readVocabularyImportBatchState_(sheet, row);
  const batchStatus = saved
    ? (saved.status === 'COMPLETE' ? 'complete' : 'prepared')
    : 'not_found';
  const response = {
    import_id: importId,
    batch_number: batchNumber,
    batch_status: batchStatus
  };
  if (batchStatus === 'complete') {
    if (!saved.state.result) throw new Error('Completed vocabulary import result is unavailable.');
    response.result = Object.assign({}, saved.state.result, { batch_status: 'complete' });
  }
  logPerformance_('[VOCABULARY-IMPORT]', {
    stage: 'status_checked',
    batch_number: batchNumber,
    batch_status: batchStatus,
    duration_ms: Date.now() - startedAt
  });
  return response;
}

function deleteVocabularyIfExists_(vocabularyId) {
  if (!vocabularyId) throw new Error('vocabulary_id is required.');
  return deleteVocabulary_(vocabularyId, true, true);
}

function deleteVocabulary_(vocabularyId, lockHeld, missingIsNoop) {
  const lock = lockHeld ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);
  try {
    const sheet = getSheet_('vocabularies');
    const row = findRecordRow_(sheet, 'vocabulary_id', vocabularyId);
    if (row < 0) {
      if (missingIsNoop) return { deleted: true, vocabulary_id: vocabularyId };
      throw new Error('Vocabulary not found.');
    }
    deleteVocabularySynonyms_(vocabularyId);
    sheet.deleteRow(row);
    return { deleted: true, vocabulary_id: vocabularyId };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/* =====================================================
   14. INITIAL SETUP CHECK
===================================================== */

function setupCheck() {
  const spreadsheet = getSpreadsheet_();

  const requiredSheets = Object.values(CONFIG.SHEETS);
  const sheetHeaders = {
    vocabularies: [
      'vocabulary_id', 'language', 'word', 'part_of_speech',
      'definition', 'example_sentence', 'created_at', 'updated_at'
    ],
    vocabulary_synonyms: [
      'synonym_id', 'vocabulary_id', 'synonym', 'sort_order', 'created_at'
    ]
  };
  const missing = [];
  const headerIssues = [];

  requiredSheets.forEach(name => {
    let sheet = spreadsheet.getSheetByName(name);
    if (!sheet) {
      missing.push(name);
      if (sheetHeaders[name]) {
        sheet = spreadsheet.insertSheet(name);
        sheet.getRange(1, 1).setValue(name === 'vocabularies'
          ? 'UTBK Study Journal - Personal Vocabularies'
          : 'UTBK Study Journal - Vocabulary Synonyms');
        sheet.getRange(2, 1).setValue('Personal vocabulary database');
        sheet.getRange(4, 1, 1, sheetHeaders[name].length).setValues([sheetHeaders[name]]);
        SpreadsheetApp.flush();
      }
      return;
    }

    const expected = sheetHeaders[name];
    if (!expected) return;
    const actual = sheet.getRange(CONFIG.HEADER_ROW, 1, 1, sheet.getLastColumn())
      .getValues()[0]
      .map(value => String(value).trim());
    if (actual.join('|') !== expected.join('|')) {
      headerIssues.push({
        sheet: name,
        expected: expected,
        actual: actual
      });
    }
  });

  return {
    success: true,
    spreadsheet: spreadsheet.getName(),
    sheets_checked: requiredSheets.length,
    sheets: requiredSheets,
    missing_sheets_created: missing.filter(name => sheetHeaders[name]),
    missing_sheets_not_created: missing.filter(name => !sheetHeaders[name]),
    header_issues: headerIssues,
    message: missing.length || headerIssues.length
      ? 'Setup check found database issues. Existing sheets and data were not modified.'
      : 'Database structure looks good.'
  };
}
