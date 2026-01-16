# IgnitionOS Marketplace Probe Extension

A production-grade Chrome extension that pairs with IgnitionOS to execute Facebook Marketplace posting attempts.

## Role: PROBE

This extension is a **probe** - it observes, attempts, and reports. It does NOT:
- Decide success or failure
- Set `sent`, `posted`, or any final success state
- Infer success from Facebook UI alone
- Retry jobs unless instructed by backend

## Installation

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (toggle in top-right)
3. Click **Load unpacked**
4. Select the `extension` folder
5. The IgnitionOS icon will appear in your toolbar

## Pairing

1. Open the extension popup
2. Enter your backend URL (default: `http://localhost:5000`)
3. Enter a pairing code (any string for demo, e.g., `demo123`)
4. Click **Pair Extension**

## How It Works

### Heartbeat (Every 30 seconds)
- Extension sends heartbeat to `/api/extension/heartbeat`
- Maintains connection state: `paired`, `degraded`, or `disconnected`
- Degraded state does NOT block job execution
- Only fully disconnected state halts job intake

### Job Polling
- Polls `/api/extension/outbox-poll` for jobs
- Claims jobs atomically to prevent duplicates
- Opens Facebook Marketplace when job received

### Form Filling
- Attempts to fill: Title, Price, Description, Location, Category
- Fills vehicle-specific fields: VIN, Mileage
- Observes image upload capability (manual intervention required)
- Records all DOM interactions as observations

### Reporting
- Reports to `/api/extension/report-outcome`
- `attempt_completed` = attempt finished, no blocking error observed
- `attempt_failed` = a clear error was observed
- Includes detailed observations (fields found, filled, errors)

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/extension/pair-extension` | POST | Pair extension with user account |
| `/api/extension/heartbeat` | POST | Send heartbeat (every 30s) |
| `/api/extension/outbox-poll` | GET | Poll for jobs |
| `/api/extension/report-outcome` | POST | Report job attempt result |

## Observations Schema

```json
{
  "pageLoaded": true,
  "fieldsFound": [
    {"field": "title", "found": true, "selector": "INPUT"},
    {"field": "price", "found": true, "selector": "INPUT"}
  ],
  "fieldsFilled": [
    {"field": "title", "success": true},
    {"field": "price", "success": true}
  ],
  "imagesUploaded": 0,
  "errorsObserved": [],
  "domChanges": [
    {"type": "page_ready", "timestamp": 1704672000000}
  ],
  "startTime": 1704672000000,
  "endTime": 1704672005000,
  "duration": 5000
}
```

## Defensive Design

- Graceful handling of Facebook UI changes
- Multiple selector fallbacks for each field
- Timeout protection (30s max wait)
- Error capture without crashing
- Idempotent job handling

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | Extension configuration |
| `background.js` | Service worker (heartbeat, polling) |
| `content.js` | Facebook DOM interaction |
| `popup.html/js/css` | Pairing and status UI |

## Version

v1.0.0 - Production-grade probe implementation