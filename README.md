# graph-mcp

An MCP server that draws charts (with [Chart.js](https://www.chartjs.org/) and its own 2D and 3D renderers) and returns them as a PNG, an SVG, or an interactive HTML page. It speaks Streamable HTTP on port 8555.

Charts are rendered in-process on a Skia canvas, so there is no headless browser to install and nothing to compile: `npm install` pulls a prebuilt binary for Windows, macOS and Linux.

## Install on Windows

Download `GraphMCP-Setup-<version>.exe` from the [latest release](https://github.com/artofscripting/GraphMCP/releases/latest) and run it. It installs the server as a Windows service on http://localhost:8555/mcp; see *Windows executable, service and installer* below. The installer is not code-signed, so Windows SmartScreen asks for confirmation.

## Run it from source

```sh
npm install
npm start
```

```
graph-mcp 1.2.0
  MCP endpoint  http://localhost:8555/mcp
  Gallery       http://localhost:8555/
```

Open the gallery URL in a browser to see the charts made so far. Requires Node 18.17 or newer.

## Connect a client

Claude Code:

```sh
claude mcp add --transport http graph http://localhost:8555/mcp
```

Any client that takes a JSON server list:

```json
{
  "mcpServers": {
    "graph": { "type": "http", "url": "http://localhost:8555/mcp" }
  }
}
```

A client that only launches stdio servers can reach it through a bridge such as `npx mcp-remote http://localhost:8555/mcp`.

## Tools

### Chart.js charts

| Tool | Draws |
| --- | --- |
| `create_area_chart` | Filled lines over ordered categories; optionally stacked |
| `create_bar_chart` | Vertical or horizontal bars; grouped or stacked |
| `create_bubble_chart` | x/y points with a third value as bubble area |
| `create_pie_chart` | Pie or doughnut (`variant`) |
| `create_line_chart` | One or more lines; smooth, stepped or dashed |
| `create_mixed_chart` | Bars, lines and areas on one shared axis |
| `create_polar_area_chart` | Equal-angle segments, radius by value |
| `create_radar_chart` | Items compared across several dimensions |
| `create_scatter_chart` | x/y points |
| `create_time_series_chart` | Timestamped samples on a real time axis, as lines, areas or bars |
| `create_histogram` | Raw values counted into bins (automatic or given); compare up to six groups |
| `render_chartjs_config` | Any Chart.js v4 config, passed through as JSON |

### Other charts

These are laid out on the server and drawn by the server's own 2D renderer ([src/render2d.js](src/render2d.js)), which also runs inside their HTML pages. Those pages load nothing from the network.

| Tool | Draws |
| --- | --- |
| `create_network_graph` | Nodes and edges. `layout`: `force` (force-directed; in HTML, drag nodes and the layout settles around them), `circular`, `arc`, `chord`, `matrix` (adjacency matrix) |
| `create_sankey_chart` | Flows between stages, as bands sized by amount |
| `create_hierarchy_chart` | Nested data. `layout`: `treemap`, `sunburst`, `icicle`, `pack` (circle packing), `tree`, `dendrogram`, `radial_tree`. Takes nested `data` or flat `items` with parent ids |
| `create_distribution_chart` | Spread of values per group. `style`: `box`, `violin`, `strip`, `box_points`, `density` |
| `create_heatmap` | A grid of values coloured on a sequential or diverging (blue / red) scale |
| `create_calendar_heatmap` | A value per day on a calendar, up to five years |
| `create_timeline_chart` | Intervals in lanes: status history (`status`: up / degraded / down...), Gantt plans (`group`), milestones, a "now" line |
| `create_candlestick_chart` | Open / high / low / close per period, with volume and moving averages |
| `create_streamgraph` | Series stacked as streams over time (`offset`: wiggle, silhouette, expand, zero) |
| `create_gauge_chart` | Readings against limits, as meter bars or dials, with warning / critical thresholds |
| `create_stat_tiles` | Headline numbers: value, change (coloured by whether up is good), status, sparkline |
| `create_map` | World or regional map: countries by value or category, markers at lat/lon, links as great circles |
| `create_vector_field` | An arrow per point, length and colour by magnitude |
| `create_point_cloud` | Up to 20,000 x/y/z points in a turnable 3D box (always 3D) |
| `create_surface_chart` | A 3D surface: a value for every column and row of a grid (always 3D) |
| `create_dashboard` | Several of the above combined into one image or page (see *Dashboards*) |

The `create_*` tools take plain data and apply a consistent style. For anything they do not cover, `render_chartjs_config` accepts a full Chart.js configuration, and every Chart.js-based `create_*` tool accepts a `chartjs_options` object that is merged over the generated options.

Colours follow fixed rules. Up to eight categories get distinct palette colours; past that the smallest share one grey "Other" (a ninth hue is never invented), and a note says so. Magnitudes use one blue ramp, changes around a midpoint use blue and red, and state uses the four status colours (good, warning, serious, critical), always with a label or badge.

### Parameters every tool shares

| Parameter | Default | |
| --- | --- | --- |
| `format` | `png` | `png`, `svg` or `html` |
| `width`, `height` | 800 x 500 | CSS pixels |
| `scale` | 2 | PNG pixel density |
| `theme` | `auto` | `auto`, `light` or `dark`. See *Dark mode* below |
| `transparent` | false | No background fill |
| `inline` | true | Return the chart itself, not just its link |
| `standalone` | false | HTML only: embed Chart.js so the page works offline |

The `create_*` tools also take `title`, `subtitle` and `legend`, and where it applies `value_prefix` / `value_suffix` (for example `"$"` or `"%"`), axis titles, and `show_values` to print values on the marks.

### Time

There are two ways to put data on a time axis:

- **`create_time_series_chart`** takes samples as `{ "time": ..., "value": ... }` per series. Intervals can be uneven, and series need not share timestamps. `max_gap` (e.g. `"15m"`) breaks a line where samples are further apart than that, so outages show as gaps. `start` and `end` fix the visible range.
- **`time_axis: true`** on the line, area, bar and mixed tools reads their `labels` as times and spaces them by real time instead of evenly.

Times can be ISO 8601 (`"2026-12-11"`, `"2026-12-11 14:30"`, `"2026-12-11T14:30:00Z"`, `"...+02:00"`) or Unix timestamps. Numbers below 100 billion are read as seconds, larger ones as milliseconds.

Times are shown in UTC unless `timezone` names an IANA zone (`"America/New_York"`). A time written without an offset is read in that zone too. Ticks are chosen to fit the range, with a new day, month or year marked in bold. Tooltips and the data table show times at the precision of the data. `time_unit` forces the tick spacing, and `time_format` sets the tick pattern (`"MMM d"`, `"HH:mm"`; tokens `yyyy MMMM MMM MM dd d EEE HH hh mm ss a q`, text in single quotes).

The date adapter is built in ([src/time.js](src/time.js)), so `render_chartjs_config` also accepts `"type": "time"` scales. Set `"adapters": {"date": {"timeZone": "..."}}` on the scale to use a zone other than UTC.

### Thresholds and markers

The bar, line, area, mixed, scatter, bubble and time series tools take `annotations`: lines (`value`) and shaded bands (`from` and `to`).

- `axis: "value"` (the default) draws a horizontal threshold.
- `axis: "category"` draws a vertical marker at a label or a time, for example a deploy.
- `axis: "x"` and `axis: "y"` are for scatter and bubble charts.

`status` (`"warning"`, `"critical"`...) colours a line or band by state, and `label` names it. The value axis widens to keep thresholds in view. In 3D, value-axis lines and bands are drawn on the back walls.

```json
"annotations": [
  { "value": 80, "label": "80% disk", "status": "warning" },
  { "from": 90, "to": 100, "label": "Critical", "status": "critical" },
  { "axis": "category", "value": "2026-12-10T14:00:00Z", "label": "Deploy" }
]
```

### Dashboards

`create_dashboard` lays out `panels` on a grid (`columns`, and each panel's `span` and `height`). Each panel names another tool and its usual arguments:

```json
{ "title": "Fleet report", "columns": 2, "format": "png", "panels": [
  { "tool": "create_stat_tiles", "span": 2, "height": 200, "args": { "tiles": [ { "label": "Servers", "value": 47 } ] } },
  { "tool": "create_gauge_chart", "args": { "title": "Disk", "value_suffix": "%", "items": [ { "label": "web-01", "value": 62, "warning": 80, "critical": 90 } ] } },
  { "tool": "create_time_series_chart", "args": { "title": "Load", "datasets": [ { "label": "web-01", "points": [ { "time": "2026-12-11T00:00:00Z", "value": 0.4 } ] } ] } }
] }
```

- **PNG and SVG** give one image for a report.
- **HTML** gives one page. Every panel stays interactive, and the page's theme switch sets every panel's theme.

The dashboard sets each panel's format, size and theme.

### Maps

`create_map` takes any of:

- `regions`: a country with a `value` or a `category`.
- `markers`: `lat`/`lon`, with an optional `value` (sets the size), `group` or `status`.
- `links`: from and to a marker's label, or `{lat, lon}`.

Countries match by English name, ISO alpha-2 code or ISO numeric code. A name that matches nothing is reported in the notes.

- **View:** fits the data unless `focus` is `"world"` or a list of countries.
- **Projection:** Equal Earth for the world, Mercator for regions.
- **Data:** outlines are Natural Earth via the [`world-atlas`](https://github.com/topojson/world-atlas) package (public domain data, ISC package), bundled, so no map tiles are fetched.

### 3D

Most `create_*` tools take `three_d: true` and draw the same data in 3D, in all three formats (not: the raw config, Sankey, distributions, timelines, candlesticks, streamgraphs, gauges and tiles). Chart.js has no 3D, so these charts use a small renderer of their own ([src/render3d.js](src/render3d.js)): shapes are projected, shaded and painted back to front on the same canvas, so PNG and SVG need no browser. The HTML page carries the renderer inline and loads nothing from the network; drag or use the arrow keys to turn the chart, double-click to reset it, hover for values and click legend entries to hide series.

| Chart | In 3D |
| --- | --- |
| Bar, line, area, mixed, time series | Each series stands in its own row in depth (one row when stacked). Rows are ordered by average value, largest at the back, so short series are not hidden. Lines become ribbons. |
| Pie, doughnut, polar area | A tilted disc with thickness. |
| Radar | One layered plate per series over the spoke grid. |
| Scatter, bubble | Spheres with drop lines. Give every point a `z` to plot three value axes; without it, each series gets its own row. |
| `create_surface_chart` | `values[row][column]` as a shaded mesh, coloured by height. |
| Histogram | Bars, one row per series. |
| Network (`force`, `matrix`) | The force layout computed in 3D, as shaded spheres and lines; the matrix as a grid of bars. |
| Hierarchy (`treemap`, `tree`) | Treemap blocks on plinths per level, height by `metric` (or value); a cone tree. |
| Heatmap, calendar | Bars on a grid, coloured on the same scale. A calendar shows one year. |
| Map | A globe: countries, markers, and links as arcs lifted off the surface. Drag to turn it. |
| Point cloud, vector field | Dots or arrows in a box with three value axes. |

View: `rotation` (degrees around the vertical, default -22; pies 0), `elevation` (degrees above, default about 20; pies 50), `perspective` (0 to 1, default 0.35) and `z_axis_label`.

Differences from 2D: horizontal bars are drawn upright; values are printed on bars only when the bars stand in one row; time series longer than 100 samples are thinned for drawing (each stretch keeps its lowest and highest sample; the data table keeps them all). The result's notes say when any of these applies. 3D makes values harder to read exactly than 2D, so it suits overviews more than comparisons.

### Dark mode

Every chart, 2D and 3D, has a light and a dark theme, each with its own colours stepped for its background.

- **HTML** pages carry both. With `theme: "auto"` (the default) a page follows the viewer's system setting, including when it changes while the page is open. With `light` or `dark` it opens in that theme. Either way, a button switches it; hidden series and the 3D view angle are kept.
- **PNG and SVG** have one fixed look: `dark` or `light` as asked, and `auto` is drawn light. Start the server with `CHART_THEME=dark` to make dark the default everywhere, images included.

### What comes back

Every result starts with a text block giving the chart's URL and the path of the saved file. With `inline` on, the chart follows:

- **png**: an image block, so the model sees the chart directly.
- **svg**: the SVG markup as text.
- **html**: the page markup as text. It is one self-contained file that loads Chart.js from jsDelivr (pinned by version and integrity hash) and has hover tooltips, a legend that toggles series, a data-table view and a PNG download. With `standalone: true` Chart.js is embedded instead (about 220 KB), and only the link is returned.

Set `inline: false` to get only the link, which keeps the response small.

## Windows executable, service and installer

`npm run build` packages the server for Windows x64 in five steps:

| Step | Tool | Output |
| --- | --- | --- |
| 1 | `tsc` ([tsconfig.build.json](tsconfig.build.json)) | `dist/`: the sources as emitted JavaScript |
| 2 | esbuild | `out/bundle/graph-mcp.cjs`: one CommonJS file. The files the server reads at run time (renderers, Chart.js, map outlines) are inlined; see [src/runtime.js](src/runtime.js) |
| 3 | Node single executable (`node --build-sea`) | `out/app/graph-mcp.exe` (about 100 MB, includes Node) plus `native/`, the Skia canvas library it loads |
| 4 | [WinSW](https://github.com/winsw/winsw) v2 | `out/app/graph-mcp-service.exe` + [graph-mcp-service.xml](build/service/graph-mcp-service.xml) |
| 5 | [Inno Setup](https://jrsoftware.org/isinfo.php) 6 | `out/setup/GraphMCP-Setup-<version>.exe` |

Steps 4 and 5 need two tools that are not npm packages: `build/tools/WinSW.exe` (or `WINSW_PATH`) and Inno Setup's `ISCC.exe` (default install folder, `PATH`, or `ISCC_PATH`). Without them the build stops after the executable and says what is missing. `npm run build:exe` always stops there.

`graph-mcp.exe` runs on its own: copy it with its `native` folder anywhere and start it (`graph-mcp.exe --port 8555`). `npm run test:exe` runs the smoke test against it; `GRAPH_MCP_BIN=<path> npm test` tests any copy.

The installer:

- installs to `C:\Program Files\Graph MCP` and asks for the port (default 8555; an upgrade keeps the previous one)
- registers and starts the **Graph MCP Server** service: automatic (delayed) start, restart on failure, running as the low-privilege `LocalService` account, listening on 127.0.0.1 only
- writes charts to `C:\ProgramData\GraphMCP\charts` and logs to `C:\ProgramData\GraphMCP\logs`
- offers to encrypt the saved charts (off by default; see [Encrypted storage](#encrypted-storage)). The key goes to `C:\ProgramData\GraphMCP\key`, a folder only the service, SYSTEM and Administrators can open. For an unattended install: `GraphMCP-Setup-<version>.exe /VERYSILENT /ENCRYPT=yes`
- offers HTTPS (off by default; see [HTTPS](#https)), with your own certificate or a self-signed one it makes for this computer, and can add the self-signed one to the computer's trusted roots. The certificate is saved as `C:\ProgramData\GraphMCP\server.crt` and its key in the locked `key` folder. Unattended: `/HTTPS=yes`, plus `/TRUSTCERT=no` to skip trusting it, or `/CERT=<file> /CERTKEY=<file>` for your own
- stops and removes the service on uninstall, and keeps the charts and logs folder

Manage the service with `services.msc`, or from the install folder: `graph-mcp-service.exe status | stop | start | restart`. To change the port later, edit `PORT` in `graph-mcp-service.xml` and restart the service.

## Configuration

| Setting | Default | |
| --- | --- | --- |
| `--port` / `PORT` | 8555 | Port to listen on |
| `--host` / `HOST` | 127.0.0.1 | Address to bind |
| `CHARTS_DIR` | `./charts` | Where charts are saved |
| `ENCRYPT_CHARTS` / `--encrypt` | off | Encrypt charts saved from now on (see [Encrypted storage](#encrypted-storage)) |
| `CHARTS_KEY` | | The 256-bit key as 64 hex characters. Takes precedence over the key file |
| `CHARTS_KEY_FILE` | `charts.key` next to `CHARTS_DIR` | The key file. Created on first start when encryption is on and no key exists |
| `TLS` / `--tls` | off | Serve HTTPS instead of HTTP (see [HTTPS](#https)) |
| `TLS_CERT_FILE` / `--cert` | `tls/server.crt` next to `CHARTS_DIR` | Certificate (PEM, may include the chain). Self-signed one made here if neither file exists |
| `TLS_KEY_FILE` / `--key` | `tls/server.key` next to `CHARTS_DIR` | Its private key (PEM, no passphrase) |
| `PUBLIC_URL` | from the request | Base URL used in returned links, e.g. behind a proxy |
| `ALLOWED_HOSTS` | | Extra hostnames to accept in the `Host` header, comma separated |
| `ALLOWED_ORIGINS` | | Extra browser origins allowed to call `/mcp`, comma separated. `https://artofscripting.github.io` (the AI-Cyber-Operator web app) is always allowed |
| `CHART_THEME` | `auto` | Default `theme` for every chart. `dark` also makes `auto` draw PNG and SVG dark |
| `CHART_FONT` | | Installed font family to use for PNG and SVG text |
| `CHART_FONT_PATH` | | A `.ttf` / `.otf` file to load and use instead |

## HTTPS

`TLS=true` (or `--tls`) serves everything, including `/mcp`, the gallery and chart links, over HTTPS on the same port. The server uses the PEM certificate and key at `TLS_CERT_FILE` / `TLS_KEY_FILE`. When neither file exists it makes a **self-signed** certificate for this computer and saves it there, so later starts reuse it. The certificate covers `localhost`, `127.0.0.1`, `::1`, the computer name and any `HOST`, `PUBLIC_URL` or `ALLOWED_HOSTS` name. It uses ECDSA P-256 and is valid for 825 days. It is marked "not a CA", so trusting it cannot vouch for any other site. A self-signed certificate within 30 days of expiry is replaced at start; one you supply is never touched.

```sh
graph-mcp make-cert [--cert server.crt] [--key server.key] [--force]   # make (or check) the pair now
```

Clients accept a self-signed certificate only once they trust it:

- **Browsers on Windows** (Edge, Chrome) use the computer's trusted roots. The installer can add the certificate there; by hand: `certutil -addstore Root C:\ProgramData\GraphMCP\server.crt` (as administrator).
- **Node-based MCP clients** (Claude Code, the MCP Inspector) ignore that store by default. Start them with `NODE_EXTRA_CA_CERTS=C:\ProgramData\GraphMCP\server.crt`, or `NODE_USE_SYSTEM_CA=1` once the certificate is in the trusted roots.
- **Other clients**: add the certificate to their trust store, or use a certificate from a CA they already trust.

If the server renews its self-signed certificate (after about two years), trust the new one the same way, or run setup again.

## Encrypted storage

Charts are saved as plain files by default. With `ENCRYPT_CHARTS=true` (or `--encrypt`) each chart is written as `<name>.<format>.enc`, sealed with AES-256-GCM under a fresh random IV, and is only decrypted in memory when its URL is requested. Links and the gallery work as before, and the gallery marks encrypted charts. A file that was changed on disk fails its authentication check and is refused instead of served.

The key is read from `CHARTS_KEY`, else from the key file, which the server creates the first time it starts with encryption on. **Back up the key: without it the encrypted charts cannot be recovered.** A key that is configured is always loaded, so charts encrypted earlier stay readable after encryption is turned off for new ones, and charts saved before it was turned on stay readable too.

```sh
graph-mcp keygen                          # print a new key (for CHARTS_KEY)
graph-mcp encrypt-existing                # encrypt the plain charts already in CHARTS_DIR
graph-mcp decrypt chart-1a2b3c4d.png.enc out.png   # decrypt one file (stdout without out)
```

From source, replace `graph-mcp` with `node src/server.js`. `encrypt-existing` deletes each plain file only after its encrypted copy decrypts back to the same bytes. Deleting a file does not wipe the disk blocks it used, so on a disk that held plain charts, old content may still be recoverable with forensic tools.

What it protects: chart files copied off the machine, backups, and other accounts that can read `CHARTS_DIR` but not the key. What it does not: anyone who can read the key file or run as the service account, and anyone who can reach the server, which serves every chart decrypted to any local caller (see [Access](#access)). Put the key file somewhere only the server's account can read; the Windows installer does that for you.

## Access

The server has no authentication. By default it listens only on 127.0.0.1 and rejects requests addressed to any other hostname, and browser requests to `/mcp` from origins other than local ones and `https://artofscripting.github.io` (the [AI-Cyber-Operator](https://artofscripting.github.io/AI-Cyber-Operator/standalone.html) web app), so other web pages cannot reach it. Browsers send only the site in the Origin header, so every page on that site is allowed; the list is `DEFAULT_ORIGINS` in [src/server.js](src/server.js).

`HOST=0.0.0.0` exposes it to the network. Do that only on a network you trust or behind a proxy that adds access control, and set `ALLOWED_HOSTS` to the names it should answer to.

## Things to know

- Saved charts are never deleted. Clear `CHARTS_DIR` when you want to.
- `render_chartjs_config` is JSON only, so callbacks and plugins cannot be passed.
- Large inputs make large pages: a world map or a big network can exceed the size returned inline (256 KB of text), and the result then carries only the link.
- PNG and SVG text uses a system sans-serif font. A minimal container may have none; install one or set `CHART_FONT_PATH`.
- The default palette has eight colours in a fixed order chosen to stay distinguishable under colour-vision deficiency. In the Chart.js charts a ninth series repeats the first colour (lines switch to a dashed stroke); in the other charts the smallest groups fold into a grey "Other". The result says so either way. The colours live in [src/theme.js](src/theme.js).

## Test

```sh
npm test
```

Starts the server on a spare port, connects a real MCP client, calls every tool in every format and checks the results. Add `--out <dir>` (`node test/smoke.mjs --out charts-test`) to keep the charts and look at them.
