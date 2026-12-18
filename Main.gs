const EVENT_RADAR = {
  sheets: {
    events: 'Events',
    timeline: 'Timeline',
    processed: 'ProcessedMessages',
    settings: 'Settings',
    logs: 'SyncLog',
    calendar: 'CalendarEvents'
  },
  headers: {
    Events: [
      'eventId', 'name', 'organizer', 'registrationStatus', 'website',
      'registrationDate', 'category', 'mode', 'location', 'teamName',
      'submissionDeadline', 'round1Schedule', 'round2Schedule',
      'shortlistingDate', 'finalRoundDate', 'presentationDate', 'meetingLink',
      'requiredDocuments', 'instructions', 'sourceMessageIds',
      'sourceTimestamps', 'confidence', 'missingInformation', 'status',
      'needsReview', 'createdAt', 'updatedAt'
    ],
    Timeline: [
      'eventId', 'timestamp', 'messageId', 'stageSummary', 'changesJson',
      'conflictsJson', 'confidence'
    ],
    ProcessedMessages: ['messageId', 'processedAt', 'outcome'],
    Settings: ['key', 'value'],
    SyncLog: ['timestamp', 'level', 'context', 'message'],
    CalendarEvents: ['calendarKey', 'eventId', 'updatedAt']
  },
  defaults: {
    InitialScanDays: '90',
    BackupScanDays: '30',
    MaxMessagesPerScan: '100',
    Allowlist: '',
    AllowlistOnly: 'false',
    TestMode: 'false',
    ReminderDays: '7,3,1,0'
  }
};

function doGet() {
  assertOwner_();
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('EventRadar')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function initializeEventRadar() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('EVENT_RADAR_OWNER')) assertOwner_();
  let spreadsheetId = props.getProperty('EVENT_RADAR_SPREADSHEET_ID');
  let spreadsheet = spreadsheetId ? SpreadsheetApp.openById(spreadsheetId) : null;
  if (!spreadsheet) {
    spreadsheet = SpreadsheetApp.create('EventRadar - Private Event Tracker');
    spreadsheetId = spreadsheet.getId();
    props.setProperty('EVENT_RADAR_SPREADSHEET_ID', spreadsheetId);
  }

  Object.keys(EVENT_RADAR.headers).forEach(function (name) {
    let sheet = spreadsheet.getSheetByName(name);
    if (!sheet) {
      sheet = spreadsheet.insertSheet(name);
    }
    ensureHeaders_(sheet, EVENT_RADAR.headers[name]);
  });
  const firstSheet = spreadsheet.getSheets()[0];
  if (firstSheet.getName() === 'Sheet1' && spreadsheet.getSheets().length > 1) {
    spreadsheet.deleteSheet(firstSheet);
  }

  const settingsSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.settings);
  const existing = readSettings_();
  Object.keys(EVENT_RADAR.defaults).forEach(function (key) {
    if (!(key in existing)) {
      settingsSheet.appendRow([key, EVENT_RADAR.defaults[key]]);
    }
  });
  props.setProperty('EVENT_RADAR_OWNER', Session.getEffectiveUser().getEmail());

  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'scanForEventEmails' ||
        trigger.getHandlerFunction() === 'dailyMaintenance') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger('scanForEventEmails').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(8).create();

  log_('INFO', 'setup', 'EventRadar initialized. Spreadsheet: ' + spreadsheet.getUrl());
  return {
    spreadsheetUrl: spreadsheet.getUrl(),
    message: 'Setup complete. Gmail scans run every 15 minutes; daily maintenance runs at about 8 AM.'
  };
}

function scanForEventEmails() {
  assertOwner_();
  return runEmailScan_(false);
}

function runEmailScan_(backupScan) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    log_('INFO', 'scan', 'Skipped because another scan is running.');
    return { processed: 0, message: 'A scan is already running.' };
  }
  const started = new Date();
  let processed = 0;
  try {
    const spreadsheet = getStore_();
    const settings = readSettings_();
    const isInitial = PropertiesService.getScriptProperties()
      .getProperty('EVENT_RADAR_INITIAL_SCAN_COMPLETE') !== 'true';
    const scanDays = isInitial
      ? boundedNumber_(settings.InitialScanDays, 90, 1, 365)
      : (backupScan ? boundedNumber_(settings.BackupScanDays, 30, 1, 365) : 2);
    const cutoff = new Date(Date.now() - scanDays * 24 * 60 * 60 * 1000);
    const maxMessages = boundedNumber_(settings.MaxMessagesPerScan, 100, 1, 500);
    const query = buildSearchQuery_(scanDays, settings);
    const processedIds = loadProcessedIds_(spreadsheet);
    const messageSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.processed);
    const cursorKey = 'EVENT_RADAR_BACKUP_PAGE';
    let start = backupScan ? Number(PropertiesService.getScriptProperties().getProperty(cursorKey) || 0) : 0;
    if (!Number.isFinite(start) || start < 0) start = 0;
    let examined = 0;
    const pageSize = 100;
    let reachedEnd = false;
    while (processed < maxMessages && examined < 1000) {
      const threads = GmailApp.search(query, start, pageSize);
      if (!threads.length) {
        reachedEnd = true;
        break;
      }
      examined += threads.length;
      start += threads.length;
      for (let i = 0; i < threads.length && processed < maxMessages; i++) {
        const messages = threads[i].getMessages();
        for (let j = 0; j < messages.length && processed < maxMessages; j++) {
          const message = messages[j];
          const messageId = message.getId();
          if (message.getDate() < cutoff) continue;
          if (processedIds.has(messageId)) continue;
          try {
            const outcome = processMessage_(spreadsheet, message);
            messageSheet.appendRow([messageId, new Date(), outcome]);
            processedIds.add(messageId);
            processed++;
          } catch (error) {
            log_('ERROR', 'message:' + messageId, error.message || String(error));
          }
        }
        if (backupScan) {
          PropertiesService.getScriptProperties().setProperty(cursorKey, reachedEnd ? '0' : String(start));
        }
      }
    }
    PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_INITIAL_SCAN_COMPLETE', 'true');
    PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_LAST_SCAN', new Date().toISOString());
    PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_LAST_SCAN_ERROR', '');
    clearMonitorAlert_();
    log_('INFO', 'scan', 'Scan finished. ' + processed + ' new message(s) processed.');
    return { processed: processed, query: query };
  } catch (error) {
    PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_LAST_SCAN_ERROR', error.message || String(error));
    log_('ERROR', 'scan', error.message || String(error));
    createMonitorAlert_(error.message || String(error));
    throw error;
  } finally {
    lock.releaseLock();
    PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_LAST_SCAN_ATTEMPT', started.toISOString());
  }
}

function dailyMaintenance() {
  assertOwner_();
  try {
    runEmailScan_(true);
  } catch (error) {
    log_('ERROR', 'dailyMaintenance', error.message || String(error));
  }
  PropertiesService.getScriptProperties().setProperty('EVENT_RADAR_LAST_DAILY_RUN', new Date().toISOString());
}

function buildSearchQuery_(days, settings) {
  const terms = [
    'hackathon', 'competition', 'internship', 'conference', 'workshop',
    'registration', 'registered', 'selection', 'submission', 'round',
    'deadline', 'schedule', 'meeting', 'shortlisted', 'finalist'
  ];
  const allowlist = String(settings.Allowlist || '')
    .split(',')
    .map(function (address) { return address.trim(); })
    .filter(function (address) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address); });
  const onlyAllowlist = String(settings.AllowlistOnly).toLowerCase() === 'true';
  const keywordQuery = '{' + terms.join(' ') + '}';
  let query = 'newer_than:' + days + 'd -in:spam -in:trash ';
  if (onlyAllowlist && allowlist.length) {
    query += '(' + keywordQuery + ') {' +
      allowlist.map(function (address) { return 'from:' + address; }).join(' ') + '}';
  } else {
    const allowlistQueries = allowlist.map(function (address) { return 'from:' + address; });
    query += '{' + terms.concat(allowlistQueries).join(' ') + '}';
  }
  return query;
}

function processMessage_(spreadsheet, message) {
  const extracted = extractEventData_(message);
  if (!extracted.name) {
    return 'ignored-no-event-name';
  }

  const eventSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.events);
  const rows = readObjects_(eventSheet);
  const match = findMatchingEvent_(rows, extracted);
  const now = new Date();
  const conflicts = [];
  let event;
  let rowNumber;
  if (match) {
    event = match.object;
    rowNumber = match.rowNumber;
    Object.keys(extracted).forEach(function (key) {
      if (['needsReview', 'missingInformation', 'status', 'confidence',
           'sourceMessageIds', 'sourceTimestamps'].indexOf(key) !== -1 ||
          extracted[key] === '' || extracted[key] === null || extracted[key] === undefined) {
        return;
      }
      if (isTimelineField_(key) && event[key] && event[key] !== extracted[key]) {
        conflicts.push({ field: key, previous: event[key], incoming: extracted[key] });
      }
      event[key] = extracted[key];
    });
    event.sourceMessageIds = appendUnique_(event.sourceMessageIds, message.getId());
    event.sourceTimestamps = appendUnique_(event.sourceTimestamps, message.getDate().toISOString());
    event.confidence = Math.max(Number(event.confidence) || 0, extracted.confidence);
    event.updatedAt = now.toISOString();
    if (extracted.status && !event.needsReview && statusCanAdvance_(event.status, extracted.status)) {
      event.status = extracted.status;
    }
    if (conflicts.length) {
      event.needsReview = true;
      event.status = 'Needs Review';
    }
  } else {
    event = Object.assign({}, extracted, {
      eventId: Utilities.getUuid(),
      sourceMessageIds: message.getId(),
      sourceTimestamps: message.getDate().toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      needsReview: extracted.needsReview,
      status: extracted.status || 'Needs Review'
    });
    rowNumber = eventSheet.getLastRow() + 1;
  }
  event.missingInformation = missingInformation_(event).join(', ');
  if (event.missingInformation && !conflicts.length && !match) {
    event.needsReview = true;
    event.status = 'Needs Review';
  }
  writeObject_(eventSheet, rowNumber, EVENT_RADAR.headers.Events, event);

  const timelineSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.timeline);
  const changes = {};
  Object.keys(extracted).forEach(function (key) {
    if (extracted[key] !== '' && extracted[key] !== null && extracted[key] !== undefined) {
      changes[key] = extracted[key];
    }
  });
  timelineSheet.appendRow([
    event.eventId, message.getDate(), message.getId(),
    Object.keys(changes).filter(isTimelineField_).join(', '),
    JSON.stringify(changes), JSON.stringify(conflicts), extracted.confidence
  ]);
  syncCalendarForEvent_(spreadsheet, event);
  return match ? 'updated-event:' + event.eventId : 'new-event:' + event.eventId;
}

function findMatchingEvent_(events, extracted) {
  const candidate = normalizeName_(extracted.name);
  const candidateTokens = candidate.split(' ').filter(function (token) { return token.length > 2; });
  let best = null;
  let bestScore = 0;
  events.forEach(function (event) {
    const existing = normalizeName_(event.name);
    if (!existing || !candidate) {
      return;
    }
    if (existing === candidate) {
      best = event;
      bestScore = 1;
      return;
    }
    const existingTokens = existing.split(' ').filter(function (token) { return token.length > 2; });
    const overlap = candidateTokens.filter(function (token) {
      return existingTokens.indexOf(token) !== -1;
    }).length;
    const score = overlap / Math.max(candidateTokens.length, existingTokens.length, 1);
    const organizersMatch = !event.organizer || !extracted.organizer ||
      normalizeName_(event.organizer) === normalizeName_(extracted.organizer);
    if (score >= 0.8 && organizersMatch && score > bestScore) {
      best = event;
      bestScore = score;
    }
  });
  return best;
}

function extractEventData_(message) {
  const subject = message.getSubject() || '';
  const body = message.getPlainBody().slice(0, 30000);
  const combined = subject + '\n' + body;
  const sender = message.getFrom() || '';
  const name = extractEventName_(subject, body);
  if (!name || isGenericEventName_(name)) {
    return { name: '' };
  }

  const lower = combined.toLowerCase();
  const confirmed = /\b(registered successfully|registration (?:is )?confirmed|successfully registered|thanks for registering|registration successful)\b/i.test(combined);
  const dates = extractLabeledDates_(combined);
  const category = findCategory_(lower);
  const organizer = sender.replace(/\s*<[^>]+>\s*/, '').trim() || (sender.match(/<([^>]+)>/) || [])[1] || '';
  const urls = combined.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  const meetingLink = urls.find(function (url) {
    return /zoom\.us|meet\.google\.com|teams\.microsoft\.com|webex\.com|discord\.gg/i.test(url);
  }) || '';
  const website = urls.find(function (url) { return url !== meetingLink; }) || '';
  const mode = /\bhybrid\b/i.test(combined) ? 'Hybrid' :
    (/\bonline|virtual\b/i.test(combined) ? 'Online' :
      (/\boffline|in[- ]person|on[- ]site\b/i.test(combined) ? 'Offline' : ''));
  const locationMatch = combined.match(/(?:venue|location|address)\s*[:\-]\s*([^\r\n,]{3,100})/i);
  const teamMatch = combined.match(/(?:team name|team)\s*[:\-]\s*([^\r\n]{2,80})/i);
  const documentsMatch = combined.match(/(?:required documents|documents required|bring|upload)\s*[:\-]?\s*([^\r\n]{3,300})/i);
  const instructionsMatch = combined.match(/(?:important instructions|instructions|please note)\s*[:\-]\s*([^\r\n]{3,500})/i);
  const registrationDate = confirmed
    ? Utilities.formatDate(message.getDate(), Session.getScriptTimeZone(), 'yyyy-MM-dd') : '';
  const hasTimelineDate = Object.keys(dates.fields).length > 0;
  let confidence = 0.4;
  if (organizer) confidence += 0.15;
  if (confirmed) confidence += 0.2;
  if (category) confidence += 0.1;
  if (hasTimelineDate) confidence += 0.15;
  if (dates.ambiguous) confidence -= 0.15;
  confidence = Math.max(0, Math.min(1, confidence));
  const missing = [];
  if (!organizer) missing.push('organizer');
  if (!category) missing.push('category');
  if (!dates.fields.submissionDeadline) missing.push('submission deadline');

  const fields = Object.assign({
    name: name,
    organizer: organizer,
    registrationStatus: confirmed ? 'Registered' : null,
    website: website,
    registrationDate: registrationDate,
    category: category,
    mode: mode,
    location: locationMatch ? locationMatch[1].trim() : '',
    teamName: teamMatch ? teamMatch[1].trim() : '',
    submissionDeadline: '',
    round1Schedule: '',
    round2Schedule: '',
    shortlistingDate: '',
    finalRoundDate: '',
    presentationDate: '',
    meetingLink: meetingLink,
    requiredDocuments: documentsMatch ? documentsMatch[1].trim().slice(0, 300) : '',
    instructions: instructionsMatch ? instructionsMatch[1].trim().slice(0, 500) : '',
    confidence: confidence,
    missingInformation: missing.join(', '),
    needsReview: confidence < 0.65 || missing.length > 0 || dates.ambiguous,
    status: extractProgressStatus_(combined)
  }, dates.fields);
  if (!fields.status && fields.needsReview) {
    fields.status = 'Needs Review';
  }
  return fields;
}

function extractProgressStatus_(text) {
  if (/\b(cancelled|canceled)\b/i.test(text)) return 'Cancelled';
  if (/\b(shortlisted|shortlist confirmation)\b/i.test(text)) return 'Shortlisted';
  if (/\b(submission received|successfully submitted|project submitted)\b/i.test(text)) return 'Submitted';
  if (/\b(registered successfully|registration (?:is )?confirmed|successfully registered|thanks for registering|registration successful)\b/i.test(text)) {
    return 'Registered';
  }
  return null;
}

function extractEventName_(subject, body) {
  const patterns = [
    /(?:registration (?:confirmed|successful|confirmation)|you(?:'re| are) registered|successfully registered|application received)\s*(?:for|to|:|-)\s*(.+?)(?:[.!|]|$)/i,
    /(?:welcome to|thank you for registering for|thanks for registering for|your registration for)\s+(.+?)(?:[.!|]|$)/i,
    /(?:hackathon|competition|conference|workshop|internship)\s*[:\-]\s*(.+?)(?:[.!|]|$)/i
  ];
  for (let i = 0; i < patterns.length; i++) {
    const match = subject.match(patterns[i]) || body.slice(0, 1500).match(patterns[i]);
    if (match && match[1]) {
      return cleanEventName_(match[1]);
    }
  }
  const cleanedSubject = cleanEventName_(subject
    .replace(/^(re|fwd?):\s*/i, '')
    .replace(/\b(registration|confirmation|confirmed|reminder|update|schedule|deadline|selection|shortlist|round \d)\b/ig, '')
    .replace(/[|:()[\]]/g, ' '));
  return cleanedSubject;
}

function cleanEventName_(value) {
  return String(value || '').replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ').replace(/^[\s\-:|]+|[\s\-:|]+$/g, '')
    .slice(0, 120).trim();
}

function isGenericEventName_(value) {
  return normalizeName_(value).split(' ').filter(Boolean).length < 2;
}

function findCategory_(text) {
  const categories = [
    ['Hackathon', /\bhackathon\b/],
    ['Competition', /\b(competition|contest|challenge|olympiad)\b/],
    ['Internship', /\binternship\b/],
    ['Conference', /\b(conference|summit|conclave)\b/],
    ['Workshop', /\b(workshop|bootcamp|webinar)\b/],
    ['Technical Event', /\b(technical event|meetup|tech talk)\b/]
  ];
  for (let i = 0; i < categories.length; i++) {
    if (categories[i][1].test(text)) return categories[i][0];
  }
  return '';
}

function extractLabeledDates_(text) {
  const fields = {};
  let ambiguous = false;
  const labels = [
    { field: 'submissionDeadline', pattern: /(?:submission|application|registration|project)\s+(?:deadline|closes|closing date|due date)|last date to submit|submit by/i },
    { field: 'round1Schedule', pattern: /(?:round\s*1|first round|preliminary round)(?:\s+(?:schedule|date|starts?))?/i },
    { field: 'round2Schedule', pattern: /(?:round\s*2|second round|semifinal)(?:\s+(?:schedule|date|starts?))?/i },
    { field: 'shortlistingDate', pattern: /(?:shortlist(?:ing)?|results?|selection)\s+(?:announcement|date|on)|result announcement/i },
    { field: 'finalRoundDate', pattern: /(?:final round|grand finale|finals?)(?:\s+(?:date|on|starts?))?/i },
    { field: 'presentationDate', pattern: /(?:presentation|demo day|pitch)(?:\s+(?:date|on|schedule))?/i }
  ];
  const dateRegex = /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{4})\b/ig;
  let dateMatch;
  while ((dateMatch = dateRegex.exec(text)) !== null) {
    const start = Math.max(0, dateMatch.index - 100);
    const context = text.slice(start, dateMatch.index + dateMatch[0].length);
    let selected = null;
    let selectedIndex = -1;
    labels.forEach(function (label) {
      const match = label.pattern.exec(context);
      if (match && match.index > selectedIndex) {
        selected = label.field;
        selectedIndex = match.index;
      }
    });
    if (selected && !fields[selected]) {
      const parsed = parseDate_(dateMatch[0]);
      if (parsed) {
        ambiguous = ambiguous || parsed.ambiguous;
        if (!parsed.ambiguous) fields[selected] = parsed.date;
      }
    }
  }
  return { fields: fields, ambiguous: ambiguous };
}

function parseDate_(value) {
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return dateParts_(Number(iso[1]), Number(iso[2]), Number(iso[3]), false);
  const numeric = value.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    return dateParts_(Number(numeric[3]), second, first, first <= 12 && second <= 12);
  }
  const monthNames = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };
  const monthFirst = value.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})$/i);
  const dayFirst = value.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\s+(\d{4})$/i);
  const match = monthFirst || dayFirst;
  if (!match) return null;
  const monthName = monthFirst ? match[1] : match[2];
  const month = monthNames[monthName.slice(0, 3).toLowerCase()];
  return month ? dateParts_(Number(match[3]), month,
    Number(monthFirst ? match[2] : match[1]), false) : null;
}

function dateParts_(year, month, day, ambiguous) {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return {
    date: Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    ambiguous: ambiguous
  };
}

function isTimelineField_(key) {
  return [
    'submissionDeadline', 'round1Schedule', 'round2Schedule', 'shortlistingDate',
    'finalRoundDate', 'presentationDate', 'meetingLink', 'website'
  ].indexOf(key) !== -1;
}

function statusCanAdvance_(current, incoming) {
  if (incoming === 'Cancelled') return true;
  const rank = {
    'Registered': 0,
    'Round Upcoming': 1,
    'Awaiting Results': 1,
    'Submitted': 2,
    'Shortlisted': 3,
    'Completed': 4,
    'Cancelled': 5
  };
  if (current === 'Needs Review' || !current) return true;
  return Object.prototype.hasOwnProperty.call(rank, incoming) &&
    rank[incoming] >= (rank[current] === undefined ? 0 : rank[current]);
}

function missingInformation_(event) {
  const fields = [
    ['name', 'event name'], ['organizer', 'organizer'], ['category', 'category'],
    ['submissionDeadline', 'submission deadline']
  ];
  return fields.filter(function (pair) { return !event[pair[0]]; })
    .map(function (pair) { return pair[1]; });
}

function getDashboardData() {
  assertOwner_();
  const spreadsheet = getStore_();
  const events = readObjects_(spreadsheet.getSheetByName(EVENT_RADAR.sheets.events));
  const timeline = readObjects_(spreadsheet.getSheetByName(EVENT_RADAR.sheets.timeline))
    .slice(-20).reverse();
  const logs = readObjects_(spreadsheet.getSheetByName(EVENT_RADAR.sheets.logs))
    .slice(-30).reverse();
  const props = PropertiesService.getScriptProperties();
  return {
    events: events,
    timeline: timeline,
    logs: logs,
    settings: readSettings_(),
    sync: {
      lastScan: props.getProperty('EVENT_RADAR_LAST_SCAN') || '',
      lastAttempt: props.getProperty('EVENT_RADAR_LAST_SCAN_ATTEMPT') || '',
      lastError: props.getProperty('EVENT_RADAR_LAST_SCAN_ERROR') || '',
      lastDailyRun: props.getProperty('EVENT_RADAR_LAST_DAILY_RUN') || ''
    },
    spreadsheetUrl: spreadsheet.getUrl(),
    timezone: Session.getScriptTimeZone()
  };
}

function updateEvent(eventId, updates) {
  assertOwner_();
  if (!eventId || !updates || typeof updates !== 'object') {
    throw new Error('An event ID and valid updates are required.');
  }
  const allowed = [
    'name', 'organizer', 'registrationStatus', 'website', 'registrationDate',
    'category', 'mode', 'location', 'teamName', 'submissionDeadline',
    'round1Schedule', 'round2Schedule', 'shortlistingDate', 'finalRoundDate',
    'presentationDate', 'meetingLink', 'requiredDocuments', 'instructions', 'status'
  ];
  const sheet = getStore_().getSheetByName(EVENT_RADAR.sheets.events);
  const match = readObjects_(sheet).find(function (event) { return event.eventId === eventId; });
  if (!match) throw new Error('Event was not found.');
  const validStatuses = [
    'Registered', 'Submitted', 'Shortlisted', 'Round Upcoming',
    'Awaiting Results', 'Completed', 'Cancelled', 'Needs Review'
  ];
  if (updates.status && validStatuses.indexOf(String(updates.status)) === -1) {
    throw new Error('The requested tracker status is not supported.');
  }
  const dateFields = [
    'registrationDate', 'submissionDeadline', 'round1Schedule', 'round2Schedule',
    'shortlistingDate', 'finalRoundDate', 'presentationDate'
  ];
  dateFields.forEach(function (key) {
    if (Object.prototype.hasOwnProperty.call(updates, key) && updates[key] &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(String(updates[key])) || !parseDate_(String(updates[key])))) {
      throw new Error('Invalid date for ' + key + '. Use a valid YYYY-MM-DD date.');
    }
  });
  if (Object.prototype.hasOwnProperty.call(updates, 'name') && !String(updates.name || '').trim()) {
    throw new Error('Event name cannot be blank.');
  }
  allowed.forEach(function (key) {
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      match[key] = String(updates[key] || '').trim().slice(0, 1000);
    }
  });
  match.missingInformation = missingInformation_(match).join(', ');
  match.needsReview = false;
  match.updatedAt = new Date().toISOString();
  writeObject_(sheet, match.rowNumber, EVENT_RADAR.headers.Events, match);
  syncCalendarForEvent_(getStore_(), match);
  return { ok: true };
}

function deleteEventRecord(eventId) {
  assertOwner_();
  if (!eventId) throw new Error('An event ID is required.');
  const spreadsheet = getStore_();
  const eventSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.events);
  const event = readObjects_(eventSheet).find(function (item) { return item.eventId === eventId; });
  if (!event) throw new Error('Event was not found.');
  removeCalendarEventsForEvent_(spreadsheet, eventId);
  deleteRowsByValue_(spreadsheet.getSheetByName(EVENT_RADAR.sheets.timeline), 1, eventId);
  eventSheet.deleteRow(event.rowNumber);
  log_('INFO', 'deleteEventRecord', 'Deleted stored event ' + eventId + ' and its timeline/calendar records.');
  return { ok: true };
}

function setTestMode(enabled) {
  assertOwner_();
  setSetting_('TestMode', enabled ? 'true' : 'false');
  return { testMode: !!enabled };
}

function runExtractionTests() {
  const sample = {
    subject: 'Registration confirmed for Green Future Hackathon 2027',
    body: 'Thanks for registering. Submission deadline: January 15, 2027. Round 1: January 20, 2027.',
    sender: 'Events Team <events@example.org>',
    date: new Date('2026-12-01T10:00:00Z')
  };
  const extracted = extractEventData_({
    getSubject: function () { return sample.subject; },
    getPlainBody: function () { return sample.body; },
    getFrom: function () { return sample.sender; },
    getDate: function () { return sample.date; }
  });
  const passed = extracted.name === 'Green Future Hackathon 2027' &&
    extracted.registrationStatus === 'Registered' &&
    extracted.submissionDeadline === '2027-01-15' &&
    extracted.round1Schedule === '2027-01-20';
  if (!passed) throw new Error('Extraction test failed: ' + JSON.stringify(extracted));
  return { passed: true, sample: extracted };
}

function getStore_() {
  const id = PropertiesService.getScriptProperties().getProperty('EVENT_RADAR_SPREADSHEET_ID');
  if (!id) throw new Error('Run initializeEventRadar() first.');
  return SpreadsheetApp.openById(id);
}

function assertOwner_() {
  const owner = PropertiesService.getScriptProperties().getProperty('EVENT_RADAR_OWNER');
  const active = Session.getEffectiveUser().getEmail();
  if (!owner || !active || owner.toLowerCase() !== active.toLowerCase()) {
    throw new Error('Access denied. EventRadar is restricted to its initializing Google account.');
  }
}

function ensureHeaders_(sheet, headers) {
  if (!sheet.getLastRow()) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return;
  }
  const current = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), headers.length)).getValues()[0];
  if (headers.some(function (header, index) { return current[index] !== header; })) {
    throw new Error('Unexpected header row in ' + sheet.getName() + '. Do not rename or reorder EventRadar columns.');
  }
}

function readObjects_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
  const headers = values[0];
  const dateOnlyFields = [
    'registrationDate', 'submissionDeadline', 'round1Schedule', 'round2Schedule',
    'shortlistingDate', 'finalRoundDate', 'presentationDate'
  ];
  return values.slice(1).map(function (row, index) {
    const object = { rowNumber: index + 2 };
    headers.forEach(function (header, column) {
      if (row[column] instanceof Date && dateOnlyFields.indexOf(header) !== -1) {
        object[header] = Utilities.formatDate(row[column], Session.getScriptTimeZone(), 'yyyy-MM-dd');
      } else if (row[column] instanceof Date) {
        object[header] = row[column].toISOString();
      } else {
        object[header] = row[column] === '' ? null : row[column];
      }
    });
    return object;
  });
}

function writeObject_(sheet, rowNumber, headers, object) {
  const values = headers.map(function (header) {
    const value = object[header];
    if (value === undefined || value === null) return '';
    return typeof value === 'string' && /^[=+\-@]/.test(value) ? "'" + value : value;
  });
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([values]);
}

function readSettings_() {
  const spreadsheet = getStore_();
  const sheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.settings);
  const settings = {};
  if (sheet.getLastRow() >= 2) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (row) {
      if (row[0]) settings[String(row[0])] = String(row[1]);
    });
  }
  return settings;
}

function setSetting_(key, value) {
  const sheet = getStore_().getSheetByName(EVENT_RADAR.sheets.settings);
  const rows = sheet.getLastRow() >= 2
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues() : [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i][0] === key) {
      sheet.getRange(i + 2, 2).setValue(value);
      return;
    }
  }
  sheet.appendRow([key, value]);
}

function loadProcessedIds_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.processed);
  const ids = new Set();
  if (sheet.getLastRow() >= 2) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().forEach(function (row) {
      ids.add(String(row[0]));
    });
  }
  return ids;
}

function deleteRowsByValue_(sheet, column, value) {
  const rows = readObjects_(sheet).filter(function (row) { return row.rowNumber > 0; });
  rows.reverse().forEach(function (row) {
    if (String(sheet.getRange(row.rowNumber, column).getValue()) === String(value)) {
      sheet.deleteRow(row.rowNumber);
    }
  });
}

function appendUnique_(existing, value) {
  const values = String(existing || '').split(',').filter(Boolean);
  if (values.indexOf(value) === -1) values.push(value);
  return values.join(',');
}

function normalizeName_(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function boundedNumber_(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback;
}

function log_(level, context, message) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('EVENT_RADAR_SPREADSHEET_ID');
    if (!id) return;
    const sheet = SpreadsheetApp.openById(id).getSheetByName(EVENT_RADAR.sheets.logs);
    if (sheet) {
      const text = String(message).slice(0, 1000);
      sheet.appendRow([new Date(), level, context, /^[=+\-@]/.test(text) ? "'" + text : text]);
    }
  } catch (error) {
    console.error('EventRadar log write failed: ' + (error.message || error));
  }
}
