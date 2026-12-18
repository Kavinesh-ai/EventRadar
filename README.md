# EventRadar

EventRadar is a personal Gmail-to-Calendar event tracker built with Google Apps Script. Its scheduled jobs run in Google's cloud, so your PC does not need to be on. It uses Gmail search, deterministic rule-based extraction, a private Google Sheet for structured records, Google Calendar for reminders, and an Apps Script web app for the dashboard.

The initial version does not use an AI provider, third-party server, external API key, Gmail password, or paid cloud service. Email body text is examined temporarily in Apps Script for extraction; full message bodies are not saved. Only event details, source message IDs/timestamps, compact extracted-change records, processing IDs, and operational logs are retained.

## Project files

- `Main.gs` — initialization, scheduled Gmail search, extraction coordination, Sheets store, dashboard calls, edit/delete actions, and a sample extraction test.
- `Calendar.gs` — deduplicated all-day Calendar reminders and schedule updates.
- `Dashboard.html` — responsive event list, filters, event editor, sync status, and logs.
- `appsscript.json` — Asia/Kolkata timezone, web-app privacy defaults, runtime, and OAuth scopes.

## Windows setup

### 1. Install and sign in to clasp

1. Install a current Node.js LTS release from [nodejs.org](https://nodejs.org/).
2. Open **PowerShell** and install the Apps Script command-line tool:

   ```powershell
   npm install --global @google/clasp
   clasp login
   ```

3. In the Google account that owns your Gmail, open [Apps Script user settings](https://script.google.com/home/usersettings) and turn on **Google Apps Script API**. This is needed for `clasp` to upload source files.
4. In PowerShell, move to the project folder:

   ```powershell
   Set-Location "$HOME\Desktop\Event Tracker"
   ```

5. Create a standalone Apps Script project and upload these files:

   ```powershell
   clasp create --type standalone --title "EventRadar"
   clasp push
   clasp open
   ```

   `clasp create` adds a local `.clasp.json` containing the generated script ID. Keep that file private; it is an identifier, not a password. Do not share it publicly.

If `clasp create` reports that the manifest would be overwritten, choose to keep the local `appsscript.json`, then run `clasp push` again. If the editor does not show the manifest, enable **Show "appsscript.json" manifest file in editor** in Project Settings.

### 2. Initialize the private store and triggers

1. In the Apps Script editor, select `initializeEventRadar` in the function menu and click **Run**.
2. Review and approve the Google authorization prompt. EventRadar requests read-only Gmail access, spreadsheet access, Calendar event access, permission to install its own time triggers, and the account email for its owner check. It cannot send, modify, or delete Gmail messages.
3. If Google shows an unverified-app warning for your own script, inspect the requested scopes and continue only if they match the list above.
4. The script creates a private spreadsheet named **EventRadar - Private Event Tracker**, initializes its tabs, records your account as the owner, and installs:
   - a Gmail scan every 15 minutes;
   - a daily backup scan around 8 AM according to the script timezone.
5. Run `runExtractionTests` in the editor. It checks a sample registration email and date extraction without accessing Gmail or Calendar.
6. Run `scanForEventEmails` once to start the configurable initial scan and grant any remaining permissions. Check the `Events`, `Timeline`, `ProcessedMessages`, `Settings`, `SyncLog`, and `CalendarEvents` tabs in the generated spreadsheet.

No Google Cloud API key or third-party API setup is required. Apps Script uses the Google account authorization you approve.

### 3. Configure Gmail search and scan size

Open the generated spreadsheet's `Settings` tab. Edit values in column B; do not rename or reorder columns.

| Setting | Default | Meaning |
| --- | --- | --- |
| `InitialScanDays` | `90` | Historical lookback used on the first scan (1–365 days). |
| `BackupScanDays` | `30` | Lookback for the once-daily recovery scan (1–365 days). |
| `MaxMessagesPerScan` | `100` | Maximum new messages processed per execution (1–500). |
| `Allowlist` | blank | Optional comma-separated sender addresses. |
| `AllowlistOnly` | `false` | When `true` and an allowlist is configured, require a listed sender as well as an event keyword. Otherwise unknown senders are still searched. |
| `TestMode` | `false` | When `true`, extraction/storage continue but Calendar writes are skipped. |
| `ReminderDays` | `7,3,1,0` | Supported popup reminders: 7 days, 3 days, 1 day, and same day. Unsupported entries are ignored. |

The default Gmail query searches the configured date range for event-related terms, excludes Spam and Trash, and does not search unrelated messages without those terms. Sender allowlisting is optional and is not restrictive by default. Processed message IDs prevent duplicate work. The initial scan is capped by `MaxMessagesPerScan`; increase it before the first scan if you want to process more recent messages in one run. Gmail and Apps Script quotas still apply.

### 4. Deploy the private dashboard

1. In the Apps Script editor, choose **Deploy → New deployment**.
2. Select **Web app** as the deployment type.
3. Set **Execute as** to **Me** and **Who has access** to **Only myself**.
4. Click **Deploy**, authorize if asked, then open the web-app URL.
5. Do not change access to anyone or your whole domain. Redeploy a new version after changing server-side code: **Deploy → Manage deployments → Edit → New version → Deploy**.

The server also checks that the effective account matches the account that initialized the project. Treat the spreadsheet and web-app URL as private anyway.

### 5. Turn on phone Calendar notifications

EventRadar creates **all-day events** only for explicitly labeled, parseable timeline dates with adequate extraction confidence. Ambiguous numeric dates are left blank for review and are not added automatically. A later email with a changed date updates the corresponding EventRadar Calendar entry; the timeline records the change and flags a conflict for review.

On Android or iOS:

1. Install or open the Google Calendar app and sign in to the same Google account.
2. In Google Calendar settings, ensure the account's calendar sync is enabled and notifications are allowed by the phone's operating-system notification settings.
3. In Google Calendar web settings, check **Settings → Settings for my calendars → EventRadar's calendar** (normally your primary calendar) and verify that event notifications are enabled.
4. Keep Calendar popup notifications enabled in EventRadar's `ReminderDays` setting. Google Calendar may limit or apply all-day reminder times according to the account's notification configuration.

## Using the dashboard

- **Scan Gmail now** performs a manual scan.
- Search and status filters narrow the saved event list.
- **Review / edit** lets you correct extracted fields, review confidence/missing information, and set a tracker status.
- **Delete record** removes that event's spreadsheet record, saved update timeline, and EventRadar-created Calendar entries. It never changes Gmail.
- **Test mode** prevents new Calendar writes while leaving Gmail scanning and extraction active. Turn it off to resume Calendar synchronization.
- The sync banner shows the last scan or last error and warns when there has been no successful scan for over two hours. A scan-level failure also creates a same-day Calendar popup alert; the alert is removed after a successful scan. If triggers stop completely, the dashboard's stale-scan warning is shown the next time you open it. Check the `SyncLog` tab for errors and run a manual scan to recover.

Status values include `Registered`, `Submitted`, `Shortlisted`, `Round Upcoming`, `Awaiting Results`, `Completed`, `Cancelled`, and `Needs Review`. Extraction begins with `Registered` when a confirmation phrase is detected; update the status manually as your participation progresses.

## Sample message and expected extraction

For a safe end-to-end manual test, send yourself an email with a subject and body like:

```text
Subject: Registration confirmed for Green Future Hackathon 2027

Thanks for registering for Green Future Hackathon 2027.
Submission deadline: January 15, 2027.
Round 1: January 20, 2027.
```

Wait for the next scan or click **Scan Gmail now**. A clear confirmation phrase and a sender should produce an event record with a registration date, event name, category, submission deadline, and Round 1 date. A deadline reminder is created in Calendar when the extraction confidence is sufficient. The built-in `runExtractionTests` exercises the same sample shape without sending an email.

The parser is intentionally conservative and not a general language model: it recognizes common confirmation language, categories, labeled dates, links, location/team labels, and select instruction labels. It does not infer a missing date, organizer, or event from uncertain context. Unknown values are stored as blank cells (null values in dashboard data); ambiguous numeric dates are left blank and marked for review. Review the confidence, missing information, source email, and timeline in the dashboard and correct uncertain fields manually.

## Data, privacy, and cleanup

- The spreadsheet is created in and owned by the account that ran setup; do not share it with other users.
- Only messages matching the Gmail search rules are opened. Their plain text is used transiently; full bodies and attachments are not stored or forwarded.
- The store includes event data, a timeline of extracted values/conflicts, processed message IDs, configuration, and sync logs. Source message IDs can open the corresponding Gmail message while you are signed in.
- EventRadar does not send, modify, delete, or forward Gmail messages.
- To remove an individual event, use **Delete record** in the dashboard.
- To remove the entire installation, first delete its Apps Script triggers from **Apps Script → Triggers**, then delete the EventRadar spreadsheet and Apps Script project from Drive. Remove the app's account permission under [Google Account → Security → Third-party access](https://myaccount.google.com/permissions). Google may label the script as an app or project you authorized.
- To stop background execution without deleting data, remove the two EventRadar triggers from the Apps Script **Triggers** page.

This design limits stored content and access but cannot guarantee perfect security. Keep the Google account protected with a strong sign-in method and do not share the private spreadsheet or deployment.

## Testing checklist

- [ ] `initializeEventRadar` finishes and creates all six tabs.
- [ ] `runExtractionTests` returns `passed: true`.
- [ ] The `Settings` tab contains the defaults and can be edited.
- [ ] A test registration email is found by **Scan Gmail now**.
- [ ] The event appears with the correct name/status and only dates clearly labeled in the message.
- [ ] Re-running a scan does not add a duplicate event or duplicate processed-message row.
- [ ] A second email about the same event appends a timeline row; a changed date updates the Calendar entry and shows a conflict for review.
- [ ] A reliable deadline creates one all-day Calendar event with the configured popup reminders.
- [ ] Enabling Test mode prevents Calendar writes; disabling it permits them again.
- [ ] Editing an event changes the stored fields; deleting it removes only EventRadar records and associated EventRadar Calendar entries.
- [ ] The web app is deployed with **Only myself** access.
- [ ] The Apps Script **Triggers** page shows the 15-minute scan and daily maintenance trigger.
- [ ] Phone Google Calendar notifications are enabled and a test reminder is visible.

## Troubleshooting and maintenance

- **Authorization error:** In the Apps Script editor, run `initializeEventRadar` again and approve the listed Google scopes.
- **Gmail finds nothing:** Check the search terms, scan window, `AllowlistOnly`, and allowlist addresses. Use **Scan Gmail now** and inspect the logged query in the Apps Script execution log if needed.
- **No Calendar entry:** Check `TestMode`, extraction confidence, the labeled date format, Calendar permission, and `SyncLog`. Ambiguous numeric dates are deliberately withheld; correct them in the dashboard.
- **Duplicate-like events:** Names are merged only when normalized names match or token overlap is very high with a compatible organizer. Similar but different names may remain separate; use the dashboard to review and delete an accidental duplicate.
- **Monitoring looks stale:** Open Apps Script **Executions** and **Triggers**, inspect `SyncLog`, then run `scanForEventEmails`. Reauthorize or repair triggers by running `initializeEventRadar` if necessary. Reinitializing retains records/settings and replaces only EventRadar's two triggers.
- **Quota or timeout:** Lower `MaxMessagesPerScan`, reduce scan windows, and use the sender allowlist if appropriate. Scheduled executions retry on the next trigger; failed messages are not marked processed and can be retried.
- **Regular maintenance:** Review `Needs Review` events, verify Calendar notifications, check the `SyncLog` and Apps Script executions occasionally, and remove old records you no longer need.

## Implementation notes

- Search is rule-based and never sends content to an AI service. No API key is required.
- Dates are stored as date-only values and Calendar reminders are all-day entries because registration emails often omit a trustworthy time and timezone.
- Event records are merged by normalized event name, then by high token overlap and compatible organizer. Conflicting timeline dates are retained in the update history and flagged for review.
- Gmail scans are read-only. Calendar and spreadsheet writes are limited to EventRadar records and its own keyed reminder entries.
- Apps Script quotas, Google trigger timing, Gmail search indexing, and Calendar notification settings are controlled by Google and can affect delivery.
