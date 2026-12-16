# Sentinel Map

**Live map: <https://marksteinburg1776-cloud.github.io/sentinel-map/>**

A full-screen live map for a car browser (built for a 2020 Tesla Model 3): police
reports, traffic incidents, and speed / red-light cameras. Alerts are fetched
**only on demand while the page is open**, within **5 miles** of the visitor's
position, and refreshed **every 30 seconds**. Nothing is scheduled or
prefetched for cities.

Sources: Waze RT (`wzTesla` / `wzSabre` — police + traffic), the built-in
`gMaps` Google Maps traffic layer (always on; paints slow/heavy roads red/orange,
traffic only), and the ExCam camera database.

![dark map with police and traffic pills](assets/preview.png)

## Screenshots (local test build, Miami)

| Main map — wzTesla | Main map — wzSabre | Settings — police sources |
| --- | --- | --- |
| ![main map with wzTesla source and colored gMaps traffic roads](docs/screenshots/main-map-wztesla.png) | ![main map with wzSabre source and colored gMaps traffic roads](docs/screenshots/main-map-wzsabre.png) | ![settings sheet showing the two police sources](docs/screenshots/settings-sources.png) |

More: [settings sources list](docs/screenshots/settings-sources-list.png).

The gMaps traffic layer is built in on both maps: red = heavy traffic, orange =
slow/moderate. It has no pins or pills and is not a selectable source or a
toggle. Road-source attribution in the map corner has been removed; the
bottom-right corner shows connection chips for the active police source, gMaps
and ExCam.

These captures are from the local test build (page on a local server, bundled
Worker running under Node, Miami coordinates `25.7617, -80.1918`). The live
GitHub Pages copy shows the same UI once `workerUrl` in `js/config.js` points at
a deployed Worker.

## What it does

- **Police source — one at a time** — pick `wzTesla` (Waze, Traffic.json recipe)
  or `wzSabre` (Waze, five viewports) under **Police sources** in Layers; never
  more than one. That single choice supplies both police and traffic pins.
  Switching sources drops the old alerts and immediately fetches the new one.
  - `wzTesla`: one wide `MapDisplayed` viewport around the position.
  - `wzSabre`: five shrinking viewports inside the same 5 miles, merged deltas.
- **Built-in gMaps traffic colors (always on)** — every refresh also fetches the
  Google Maps website's live traffic tiles for your 5 miles, decodes the PNGs in
  the Worker and paints the slow/heavy roads straight onto the map: **red =
  heavy traffic, orange = slow/moderate**. It is not under Police sources, not a
  button and not a toggle, and adds no pins or pills. Traffic only: no police,
  no speed traps, no street names, no report times or votes.
- **Connection-status pills** — bottom-right chips show each active source
  (`wzTesla` or `wzSabre`, built-in `gMaps`, and `ExCam` when cameras are on)
  with a coloured dot: green = live, amber = waiting/refreshing or retrying after
  an error, red = failed with no data yet or not configured. They sit above the
  error banner when one is shown, and on narrow screens stack top-left. The
  Leaflet map-data attribution control was removed.
- **On-demand 5-mile fetching** — when the page knows a position (GPS, saved
  position, `?lat=&lon=`, or Set location), it asks the bundled Worker for alerts
  within 5 straight-line miles and repeats every 30 seconds while open. No
  visitor, no request.
- **Police alerts** — pills inside a 3 or 5 mile radius show age, thumbs-up
  count, street, distance and an arrow pointing at the pin. A pill stays until
  you leave its radius. A police report chimes (and optionally speaks) once when
  it is or comes within **3 miles** of you, regardless of whether the selected
  pill radius is 3 or 5 miles. Spoken form, one sentence per new police report,
  nearest first, said once per report:
  > Police reported &lt;x&gt; miles ahead on &lt;road or UNKNOWN&gt;, &lt;x&gt;
  > minutes ago, &lt;x&gt; thumbs up (or UNCONFIRMED if 0 thumbs up).
- **Traffic incidents** — accidents, jams, hazards, closures, construction,
  de-duplicated and never stacked on top of each other. Police pills always
  sort above traffic/construction pills for both `wzTesla` and `wzSabre`, even
  when new ones arrive later. The built-in gMaps layer adds colored road
  highlights (no pins/pills) for heavy and slow stretches.
- **Cameras** — speed and red-light cameras from the free wzSabre ExCam database
  (about 12k US cameras), plus mobile-camera reports from Waze. Cameras are a
  static layer refreshed weekly; they are not part of the 30-second alert fetch.
- **Every item shows its source** — each Waze pill and popup carries the source
  it came from (`wzTesla` or `wzSabre`), and gMaps traffic is shown as colored
  roads plus its own `gMaps` status chip. Speed traps are **not** taken from
  Google Maps.
- **Tesla-friendly:** large touch targets, dark map by default, no hover-only
  controls, no scrolling page, geolocation with manual fallback, day/night,
  fullscreen, chime and optional spoken police alerts.

## Architecture

```
GitHub Pages (static)          js/app.js + js/config.js
  index.html, css, assets      every 30 s POSTs {lat, lon, src} for the selected
  data/cameras-us.json         Waze source and POSTs src=gmaps for the built-in
                               traffic layer (only while open, 5-mile circle)

Cloudflare Worker (free)       worker/worker.js
  receives lat/lon/src         for wzTesla/wzSabre: queries Waze RT for that
  returns JSON alerts          5-mile circle using only the selected source,
                               caches one anonymous Waze session for ~90 s,
                               filters to a true 5-mile radius and drops
                               stale/duplicate reports
                               for gmaps: fetches the Google traffic-layer PNG
                               tiles covering that 5-mile circle, decodes them
                               in the Worker and returns heavy (red) / slow
                               (orange) road segments (traffic only, no pins)

GitHub Action (.github/workflows/deploy.yml)
  refreshes only the weekly ExCam camera database (or uses cache), stages the
  static site and deploys to GitHub Pages. It never fetches alerts.
```

Waze's RT hosts send no CORS headers and its public live-map endpoint returns
403 at Google's edge, so the static page cannot call Waze directly. The Worker
is the small server-side piece that makes on-demand fetching possible.

The Worker keeps one warm Waze session per isolate for about 90 seconds. A
request on a cold session takes roughly 12–15 seconds because Waze's first
handshake long-polls; warm requests usually answer in about 2 seconds. The page
still schedules the next refresh 30 seconds after the previous one starts.

## Deploy

### 1. GitHub Pages

1. Push this repo to GitHub (public — free Pages).
2. Settings → Pages → Source: **GitHub Actions**.
3. The `deploy site` workflow runs on every push, so a first push deploys the
   static site and builds/caches `data/cameras-us.json`.

### 2. Cloudflare Worker (one time, free plan)

1. Create a free account at <https://dash.cloudflare.com/> and open
   **Workers & Pages → Create → Worker**.
2. Give it a name (e.g. `sentinel-map`), then **Edit code**, delete the starter,
   and paste the whole contents of [`worker/worker.js`](worker/worker.js).
3. **Deploy**. Copy the URL Cloudflare shows, like
   `https://sentinel-map.your-name.workers.dev`.
4. Put that URL (no trailing slash) into [`js/config.js`](js/config.js):

   ```js
   window.SENTINEL_CONFIG = {
     workerUrl: "https://sentinel-map.your-name.workers.dev",
   };
   ```

5. Commit and push. Pages deploys automatically.

No Worker Variables are required: it registers an anonymous Waze account on
first use and keeps it in Cloudflare's Cache API. If you prefer to supply your
own Waze account, add Worker Variables `WAZE_USER` and `WAZE_PASS`.

The same Worker can also be deployed from a shell with Wrangler:

```sh
cd worker
npx wrangler deploy
```

Test it directly:

```sh
curl "https://YOUR-WORKER.workers.dev/?lat=32.5093&lon=-92.1193&src=wzsabre"
curl "https://YOUR-WORKER.workers.dev/?lat=32.5093&lon=-92.1193&src=trafficjson"
curl "https://YOUR-WORKER.workers.dev/?lat=32.5093&lon=-92.1193&src=gmaps"
```

Until `workerUrl` is set, the map shows a setup banner and fetches nothing.

## Location

Tesla's browser often refuses `navigator.geolocation` without a secure context
or a permission prompt you cannot answer while driving. The app supports, in
order:

1. `?lat=32.5093&lon=-92.1193` in the URL (best for a saved Tesla bookmark),
2. the last known position saved in `localStorage`,
3. GPS, if the browser allows it,
4. **Set location** → tap the map, or drag the blue dot.

The map can be used anywhere in the US: the Worker queries around whatever
position the page reports, not a fixed list of cities.

Debug helpers: `?src=wzsabre` (or `trafficjson`) selects the Waze source; the
built-in gMaps layer always loads alongside it. `?demo=1` starts a slow 2-mile
demo loop; `?worker=http://127.0.0.1:8787` overrides the Worker URL for local
testing without editing `js/config.js`.

## Local development

```sh
python -m http.server 8123
# open http://127.0.0.1:8123/?lat=32.5093&lon=-92.1193&worker=http://127.0.0.1:8787
python scripts/fetch.py --force     # rebuild data/cameras-us.json from ExCam
```

For a local Worker, `npx wrangler dev worker/worker.js --port 8787` (or deploy a
test Worker) works with the `?worker=` URL override. The static site itself has
no build step; Leaflet 1.9.4 is vendored in `assets/leaflet/`. Python 3.11+ with
the standard library is enough for the camera script.

## Google Maps, Apple Maps and Waze — honestly

- **Google Maps (`gmaps`):** Google publishes no free public incidents or police
  API. The Google Maps website, however, draws its "Live traffic" layer as
  ordinary 256×256 raster PNG tiles with road speed colours baked into the
  roads and incident icons (for example the red closure symbol) baked into the
  tile. `gmaps` is an **unofficial built-in reader** that does what the browser
  tab would do for the roads on screen: the Worker asks google.com for those
  traffic tiles for the 5-mile circle, decodes the PNGs (pure JS +
  `DecompressionStream`) and fits short road segments through red and amber
  road pixels, masking out incident icons so they do not read as traffic. The
  page draws those segments straight onto the map: **red = heavy, orange =
  slow/moderate**. It is always on, not a selectable source and not a toggle,
  and produces no pins or pills. Limits: only the slow/heavy roads drawn at zoom
  12 are visible, segments are approximate, and there are **no police reports,
  no speed traps, no street names, no ages and no votes**. It is not an official
  API, can break the day Google changes its tile URLs, and Google may
  rate-limit or block datacenter IPs (Cloudflare Workers included). No HTML/JS
  scraping and no key are involved. **Speed traps are not taken from Google
  Maps.**
- **Apple Maps:** not included. Apple's web maps ship proprietary binary vector
  tiles through MapKit with no traffic-camera or incident layer request the
  Worker can read, MapKit JS requires a paid Apple Developer membership, and
  there is no free public incident or community speed-trap feed. Nothing is
  scraped from Apple Maps.
- **Waze (`wzTesla`, `wzSabre`):** the only free source used here that carries
  police reports, speed traps, hazard/incident types, thumbs-up votes and street
  names. It is an internal app protocol, not a public API.
- If you later have a paid key for a provider that exposes structured incident
  JSON, the Worker can grow another connector beside `gmaps`; the two Waze
  police sources and the built-in Google traffic layer are the live ones here.

## Data limits

- Crowd reports are hints. A pin can be minutes old, wrong, or already gone.
- Waze RT is an internal app protocol, not a public API. It can change without
  notice; the Worker response/error banner will say so.
- Waze rate-limits the RT command endpoint per account ("quota exceeded").
  `wzSabre` uses five queries per refresh; `Traffic.json` uses one. If quotas
  bite, switch to `Traffic.json` or space out refreshes.
- Cameras come from ExCam, a community database. Rural areas are thin; the US
  subset has ~12k cameras against hundreds of thousands of intersections.
- `wzTesla` and `wzSabre` see the same Waze reports but use different
  viewport strategies. Only one is active at a time; neither is "more correct".
- `gMaps` reads what Google draws on its traffic tiles at zoom 12 (nine tiles
  around the visitor). It is built in and traffic-only, has no ages or street
  names, and its road segments are approximate. Check the tile count and warnings
  in the Worker JSON (`tiles`, `warnings`) if Google throttles requests.
- On-demand requests are only made while the page is open. Closing the page or
  losing location stops fetching.

## Privacy

No analytics, no cookies, no tracking pixels, no personal accounts. Your
position stays in this browser's `localStorage` and is sent to your Worker only
to answer your own request; the Worker does not store visitor positions. The
client location sent with Waze login/register is jittered by up to 500 m, while
the 5-mile viewport is queried around the requested point. Cloudflare and Waze
still see the network requests needed to answer the query. No position data is
committed to the repo or put in the Pages feed (there is no alert feed file any
more).
