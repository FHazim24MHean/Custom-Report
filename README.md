# Custom Report Generator

Internal electrical reporting application designed to run beside a GridVis installation. A single Node.js service hosts the browser UI, proxies GridVis REST requests, and persists report configuration in JSON.

The production service always listens on TCP port `8081`.

## Included Features

- Substation and Main Intake report tables
- HT/LV device and transformer mappings
- Per-device compliance thresholds
- Historical value and power-quality event reports
- On-demand historical data export for multiple devices and a selected date range
- Group-filtered compliance and metric-health analytics
- In-memory energy and estimated-billing analytics
- Per-project tariff, AFA, and Time of Use configuration
- Configuration-only login; report generation and saved report links remain public
- Stable `/r/{slug}` dashboard links
- PDF, Excel, and CSV exports
- Local PDF and Excel libraries; no browser internet access required
- Windows service package with automatic startup and restart

## Architecture

```text
Browser -> Custom Report Service :8081 -> GridVis REST API :8080
                  |
                  +-> versioned JSON configuration
```

Historical measurements remain in GridVis. The JSON store contains configuration only: groups, assignments, labels, transformer mappings, thresholds, report links, tariff rates, AFA, and Time of Use rules.

Generating a historical-values report creates one temporary browser report session with three result tabs: **Data Report**, **Analytics**, and **Billing Analytics**. Closing or reloading the browser discards the generated measurements and calculations; saved project billing configuration remains available.

PDF and Excel exports for historical-value reports are rendered by the service from the report data already generated in the browser. Each selected device has separate report and analytics pages in PDF and separate worksheets in Excel. Analytics exports currently contain metric-health tables, not interactive charts. The service limits render request size, device count, row count and concurrent rendering. This does not yet provide unattended GridVis data collection or scheduled delivery.

The Configuration page also supports scheduled-report drafts with device or group scope, a project recipient address book, PDF/Excel selections, and email subject/body placeholders. Drafts are always disabled and the scheduler is not started by the service. A next-run preview uses Malaysia time and previous-day, previous-seven-day or previous-calendar-month report periods. Placeholder rendering, background report generation, and email delivery are not implemented; saving a draft does not send email. Draft recipients and templates are available only to an authenticated configuration session and are stored in the local metadata JSON file. Drafts retain their selected addresses when the address book changes.

An in-memory, bounded single-worker report job queue and an opt-in scheduler with persistent occurrence claims are provided for future scheduled-report integration. They are not started for drafts or manual reports and do not currently regulate GridVis traffic. Queued and running jobs are not automatically recovered after a restart; recovery, delivery reconciliation, and an approved mail transport are required before enabling automated reports.

The scheduled-report editor includes a manual **Test Collection** action for saved drafts. It resolves selected devices and mapped supporting LV meters, then uses the service's GridVis origin and upstream credentials to request JSON value descriptions, hourly historical measurements, and power-quality events. It aggregates hourly measurements into Malaysian calendar days and reports failed requests, unavailable measurements, and incomplete hourly coverage. Tests are limited to 31 days and 100 devices, run through the single-worker queue, and do not persist measurements or create/send a report. The JSON response shape, hourly aggregation, mapping, and results must be verified against the target GridVis installation before scheduled use.

The collection test also runs shared voltage/current unbalance, transformer ratio, and metric-compliance calculations for selected device-day records. Browser and server call the same ratio and metric-classification functions. The full browser report-row and voltage-context assembly is not yet shared, and the server cannot yet produce a complete unattended report. Transformer ratios currently preserve the browser's channel-average behaviour; compare voltage basis and units before interpreting ratios from meters with differing configurations.

## Repository Layout

- `server.js` - production entry point
- `lib/server-app.js` - HTTP, proxy, and application routes
- `lib/metadata-store.js` - versioned JSON persistence and recovery
- `app.mjs` - browser application coordinator
- `js/domain/` - tested report calculations
- `js/api/` - bounded GridVis request execution
- `js/config/` - report and metric definitions
- `vendor/` - locally packaged export libraries
- `service/` - Windows service build, installation, update, and support scripts
- `test/` - calculation, persistence, and HTTP smoke tests

## Local Development

Requirements:

- Node.js 20 or newer
- npm
- Network access to the target GridVis REST API

Install build dependencies and run tests:

```powershell
npm ci
npm test
```

Set the environment and start the service:

```powershell
$env:API_ORIGIN = "http://192.228.0.135:8080"
$env:CONFIG_USERNAME = "configadmin"
$env:CONFIG_PASSWORD_HASH = "your-password" | node .\service\hash-password.js
npm start
```

Open `http://127.0.0.1:8081`.

Tariff rates, AFA, and Time of Use rules are configured per project in the app. Measurement data continues to come from GridVis and is not copied into the JSON configuration store.

Optional upstream authentication variables:

- `API_AUTH_HEADER`
- `API_BEARER_TOKEN`
- `API_USERNAME` and `API_PASSWORD`
- `API_COOKIE`

## Configuration Storage

The default development location is:

```text
%USERPROFILE%\.custom-report-generator\app-metadata.json
```

Set `APP_METADATA_PATH` to use another location. The Windows installer uses:

```text
C:\ProgramData\CustomReportGenerator\data\app-metadata.json
```

Writes are serialized and recoverable. Before replacing the current file, the service keeps the previous valid file as `app-metadata.json.bak`. Existing browser-local thresholds and transformer mappings are migrated when a project is first loaded.

## GridVis Requests

The browser first discovers available value types from:

```text
/rest/1/projects/{project}/devices/{device}/hist/values
```

It then requests actual historical aggregates from:

```text
/rest/1/projects/{project}/devices/{device}/histvalues
```

GridVis requests are concurrency-limited and transient GET failures are retried. Starting a new report cancels the previous in-progress report.

## Power Quality Events

Normal historical-value reports also request events from `/hist/events` for each selected device. The Power Quality table and analytics include voltage over/under/outage/fast-change, current over, and power failure/recovery events. Operational events such as digital-input, comparator, and tariff changes remain available in the direct **Historical Events** report but are excluded from Power Quality results.

When GridVis does not supply a retained-voltage percentage, the report calculates it as `minimum voltage / configured nominal voltage x 100`. Nominal voltage is resolved from the device voltage class: 33 kV, 11 kV, or 400 V.

## Analytics

Generate a historical values report, then open the **Analytics** result tab. The analytics view uses the current in-memory report and can be filtered to any Substation or Main Intake included in that report. It summarizes device count, compliant and failed reading rows, yellow threshold warnings, power-quality events, and per-parameter health.

Device Parameter Trends can use the generated report or a separate Date Range, including custom start and end dates. **Load Trends** requests the selected range from GridVis and displays hourly, daily, weekly, monthly, or yearly aggregates according to its length. The period comparison can compare any two days, months, or years for the selected device and parameter. **Load Comparison** requests only those selected periods from GridVis; day comparisons use hourly aggregates, while month and year comparisons use daily aggregates. These responses are cached only for the current browser report session and are not written to the JSON configuration store.

Under **Configuration > Transformer Mapping > Temperature And Pressure Sources**, select an HVT and explicitly map its temperature and pressure source devices. The same device may supply both values. Mappings are saved per project; names do not create mappings automatically. For generated reports, the application fetches mapped sensors as supporting devices and matches their readings to the HVT by Malaysian report date. The current sensor discovery recognises GridVis `UserDefined` values named `TEMP` and `PRESSURE`; recognised bar readings are displayed in mbar. The source device must expose the corresponding historical value. Historical analytics requests outside the generated report range still query the selected device directly and do not yet resolve mapped sensor sources.

## Historical Data Export

Choose **Historical Data Export** as the report type, select one or more devices and a date range, then load the export data. The app discovers the value types exposed by each device and requests their historical minimum, average, and maximum values from GridVis. Results use one combined table with device name and ID on every row, one row per timestamp and value type, and can be downloaded through the existing CSV, Excel, or PDF export controls. If some device metadata or parameter requests fail, the status message reports the incomplete results.

Resolution can be selected explicitly as 15 minutes, hourly, or daily. **Automatic** uses 15-minute data for up to 2 days, hourly data for up to 45 days, and daily data for longer ranges. Historical export data remains in browser memory only.

## Billing Analytics

The **Billing Analytics** result tab uses GridVis `ActiveEnergyConsumed`, `ActiveEnergySupplied`, `PowerActive`, and power-factor values when the selected meter exposes them. GridVis units are normalized before calculating imported/exported kWh, maximum demand, average power factor, data coverage, AFA adjustments, and estimated charges.

For ranges up to 45 days, billing requests use 15-minute aggregates so Time of Use and interval-average demand can be calculated. Longer ranges use hourly aggregates up to 370 days and daily aggregates beyond that; ToU charges are withheld unless 15-minute data is available. If the interval request fails, flat-rate billing falls back to the normal report aggregates and displays a warning.

Under **Configuration > Billing Configuration**, users set tariff rates, AFA, Time of Use rules, fixed charges, minimum charges, and tax per project. These settings are stored in the Custom Report JSON configuration. No separate billing application or billing database is queried.

Users can still adjust import rate, export credit, demand rate, fixed charge, tax, currency, and AFA for the current generated report. These session edits are not saved. PDF and Excel exports include the effective rate source, tariff assumptions, billing summary, AFA charge, and meter detail.

Billing output is an estimate and is not an invoice. A meter without consumed active-energy data remains visible as unavailable instead of receiving an inferred charge.

## Report Links

Create links under **Configuration > Report Links**. A saved link resolves current group membership each time it is opened:

```text
http://REPORT-SERVER:8081/r/perodua-ss12-ht
```

Direct query links remain supported:

```text
http://REPORT-SERVER:8081/?project=PROJECT&group=SS12&groupType=substation&side=HT&range=today&autorun=1
```

Report pages and saved links open directly. Opening Configuration or changing saved metadata requires the configuration login. GridVis authentication does not authenticate the separate report service.

## Health Checks

Basic process health:

```powershell
Invoke-RestMethod http://127.0.0.1:8081/health
```

Configuration and GridVis connectivity:

```powershell
Invoke-RestMethod http://127.0.0.1:8081/health/deep
```

The deep endpoint returns HTTP `503` when configuration cannot be read or GridVis cannot be reached.

## Windows Service Package

Build on 64-bit Windows with Node.js and npm installed:

```powershell
node .\service\build-service-package.js --version 1.3.13 --winsw-version 2.12.0 --winsw-asset WinSW.NET461.exe --winsw-sha256 B5066B7BBDFBA1293E5D15CDA3CAAEA88FBEAB35BD5B38C41C913D492AADFC4F
```

The generated package contains Node.js, the application, export libraries, WinSW, and installer scripts. The target host does not need Node.js, npm, SQL, or internet access.

See [service/README.md](service/README.md) for installation, updating, backup, firewall, and troubleshooting instructions.
