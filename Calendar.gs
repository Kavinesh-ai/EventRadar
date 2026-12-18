function syncCalendarForEvent_(spreadsheet, event) {
  const settings = readSettings_();
  if (String(settings.TestMode).toLowerCase() === 'true') return;
  if ((Number(event.confidence) || 0) < 0.65) return;

  const stages = [
    ['submissionDeadline', 'Submission deadline'],
    ['round1Schedule', 'Round 1'],
    ['round2Schedule', 'Round 2'],
    ['shortlistingDate', 'Shortlisting / results'],
    ['finalRoundDate', 'Final round'],
    ['presentationDate', 'Presentation']
  ];
  const calendar = CalendarApp.getDefaultCalendar();
  const mappingSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.calendar);
  const desiredKeys = stages.filter(function (stage) {
    return event[stage[0]] && /^\d{4}-\d{2}-\d{2}$/.test(String(event[stage[0]]));
  }).map(function (stage) { return event.eventId + ':' + stage[0]; });
  const obsolete = readObjects_(mappingSheet).filter(function (mapping) {
    return String(mapping.calendarKey).indexOf(event.eventId + ':') === 0 &&
      desiredKeys.indexOf(mapping.calendarKey) === -1;
  }).reverse();
  obsolete.forEach(function (mapping) {
    const oldEvent = calendar.getEventById(mapping.eventId);
    if (oldEvent && isEventRadarCalendarEvent_(oldEvent)) {
      oldEvent.deleteEvent();
    } else if (oldEvent) {
      log_('WARN', 'calendar', 'Skipped deleting a calendar entry without the EventRadar marker.');
    }
    mappingSheet.deleteRow(mapping.rowNumber);
  });
  const mappings = readObjects_(mappingSheet);

  stages.forEach(function (stage) {
    const dateText = event[stage[0]];
    if (!dateText || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateText))) return;
    const key = event.eventId + ':' + stage[0];
    const existing = mappings.find(function (item) { return item.calendarKey === key; });
    const date = new Date(String(dateText) + 'T12:00:00');
    let calendarEvent = existing ? calendar.getEventById(existing.eventId) : null;
    if (calendarEvent && !isEventRadarCalendarEvent_(calendarEvent)) {
      log_('WARN', 'calendar', 'Skipped updating a calendar entry without the EventRadar marker.');
      calendarEvent = null;
    }
    const title = event.name + ' - ' + stage[1];
    const sourceIds = String(event.sourceMessageIds || '').split(',').filter(Boolean);
    const gmailLink = sourceIds.length
      ? 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(sourceIds[sourceIds.length - 1])
      : '';
    const description = [
      'EventRadar timeline reminder',
      'Event: ' + event.name,
      'Stage: ' + stage[1],
      'Registration: ' + (event.registrationStatus || 'Unknown'),
      event.organizer ? 'Organizer: ' + event.organizer : '',
      event.website ? 'Website: ' + event.website : '',
      gmailLink ? 'Source email: ' + gmailLink : '',
      'Confidence: ' + Math.round((Number(event.confidence) || 0) * 100) + '%'
    ].filter(Boolean).join('\n');

    if (!calendarEvent) {
      calendarEvent = calendar.createAllDayEvent(title, date, { description: description });
      if (existing) {
        mappingSheet.getRange(existing.rowNumber, 2).setValue(calendarEvent.getId());
        mappingSheet.getRange(existing.rowNumber, 3).setValue(new Date());
      } else {
        mappingSheet.appendRow([key, calendarEvent.getId(), new Date()]);
      }
    } else {
      calendarEvent.setTitle(title);
      calendarEvent.setAllDayDate(date);
      calendarEvent.setDescription(description);
    }

    calendarEvent.removeAllReminders();
    parseReminderDays_(settings.ReminderDays).forEach(function (days) {
      calendarEvent.addPopupReminder(days * 24 * 60);
    });
    if (existing) {
      mappingSheet.getRange(existing.rowNumber, 3).setValue(new Date());
    }
  });
}

function removeCalendarEventsForEvent_(spreadsheet, eventId) {
  const mappingSheet = spreadsheet.getSheetByName(EVENT_RADAR.sheets.calendar);
  const mappings = readObjects_(mappingSheet).filter(function (item) {
    return String(item.calendarKey).indexOf(eventId + ':') === 0;
  });
  const calendar = CalendarApp.getDefaultCalendar();
  mappings.reverse().forEach(function (mapping) {
    const event = calendar.getEventById(mapping.eventId);
    if (event && isEventRadarCalendarEvent_(event)) {
      event.deleteEvent();
    } else if (event) {
      log_('WARN', 'calendar', 'Skipped deleting a calendar entry without the EventRadar marker.');
    }
    mappingSheet.deleteRow(mapping.rowNumber);
  });
}

function isEventRadarCalendarEvent_(event) {
  return String(event.getDescription() || '').indexOf('EventRadar timeline reminder') === 0;
}

function createMonitorAlert_(errorMessage) {
  try {
    const props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    if (props.getProperty('EVENT_RADAR_ALERT_DATE') === today) return;
    const calendar = CalendarApp.getDefaultCalendar();
    const previousId = props.getProperty('EVENT_RADAR_ALERT_EVENT_ID');
    const previous = previousId ? calendar.getEventById(previousId) : null;
    if (previous && String(previous.getDescription() || '').indexOf('EventRadar monitor alert') === 0) {
      previous.deleteEvent();
    }
    const alert = calendar.createAllDayEvent('EventRadar monitoring needs attention', new Date(), {
      description: 'EventRadar monitor alert\nA scheduled Gmail scan failed. Open the private dashboard or SyncLog tab for details.\n' +
        String(errorMessage).slice(0, 500)
    });
    alert.addPopupReminder(0);
    props.setProperty('EVENT_RADAR_ALERT_EVENT_ID', alert.getId());
    props.setProperty('EVENT_RADAR_ALERT_DATE', today);
  } catch (error) {
    log_('ERROR', 'monitor-alert', 'Could not create Calendar failure alert: ' + (error.message || error));
  }
}

function clearMonitorAlert_() {
  const props = PropertiesService.getScriptProperties();
  const alertId = props.getProperty('EVENT_RADAR_ALERT_EVENT_ID');
  if (!alertId) return;
  try {
    const calendar = CalendarApp.getDefaultCalendar();
    const alert = calendar.getEventById(alertId);
    if (alert && String(alert.getDescription() || '').indexOf('EventRadar monitor alert') === 0) {
      alert.deleteEvent();
    }
    props.deleteProperty('EVENT_RADAR_ALERT_EVENT_ID');
    props.deleteProperty('EVENT_RADAR_ALERT_DATE');
  } catch (error) {
    log_('ERROR', 'monitor-alert', 'Could not clear Calendar failure alert: ' + (error.message || error));
  }
}

function parseReminderDays_(value) {
  const valid = [7, 3, 1, 0];
  const requested = String(value || '7,3,1,0').split(',')
    .map(function (item) { return Number(item.trim()); })
    .filter(function (days, index, list) {
      return valid.indexOf(days) !== -1 && list.indexOf(days) === index;
    });
  return requested.length ? requested : valid;
}
