# Sentinel Map

**Live map: <https://marksteinburg1776-cloud.github.io/sentinel-map/>**

A full-screen live map for a car browser (built for a 2020 Tesla Model 3): police
reports, traffic incidents, and speed / red-light cameras. Alerts are fetched
**only on demand while the page is open**, within **5 miles** of the visitor's
position, and refreshed **every 30 seconds**. Nothing is scheduled or
prefetched for cities.

![dark map with police and traffic pills](assets/preview.png)

## What it does

- **One source at a time** — pick `Traffic.json` **or** `wzSabre` in Layers;
  never both. That single choice supplies both police and traffic. Switching
  sources drops the old alerts and immediately fetches the new source.
  - `Traffic.json`: one wide `MapDisplayed` viewport around the position.
  - `wzSabre`: five shrinking viewports inside the same 5 miles, merged deltas.
- **On-demand 5-mile fetching** — when the page knows a position (GPS, saved
  position, `?lat=&lon=`, or Set location), it asks the bundled Worker for alerts
  within 5 straight-line miles and repeats every 30 seconds while open. No
  visitor, no request.
- **Police alerts** — pills inside a 3 or 5 mile radius show age, thumbs-up
  count, street, distance and an arrow pointing at the pin. A pill stays until
  you leave its radius. A police report chimes (and optionally speaks) once when
  it is or comes within **3 miles** of you, regardless of whether the selected
  pill radius is 3 or 5 miles.
- **Traffic incidents** — accidents, jams, hazards, closures, construction,
  de-duplicated and never stacked on top of each other.
- **Cameras** — speed and red-light cameras from the free wzSabre ExCam database
  (about 12k US cameras), plus mobile-camera reports from Waze. Cameras are a
  static layer refreshed weekly; they are not part of the 30-second alert fetch.
- **Every item shows its source.** Google Maps has no free public incidents API,
  and Apple Maps has no free public incident or community speed-trap API, so
  neither is scraped or included. Speed traps are **not** taken from Google Maps.
- **Tesla-friendly:** large touch targets, dark map by default, no hover-only
  controls, no scrolling page, geolocation with manual fallback, day/night,
  fullscreen, chime and optional spoken police alerts.

## Architecture

```
GitHub Pages (static)          js/app.js + js/config.js
  index.html, css, assets      every 30 s POSTs {lat, lon, src} to the Worker
  data/cameras-us.json         (only while open and only within 5 miles)

Cloudflare Worker (free)       worker/worker.js
  receives lat/lon/src         queries Waze RT for that 5-mile circle using
  returns JSON alerts          only the selected source, caches one anonymous
                               Waze session for ~90 s, filters to a true 5-mile
                               radius and drops stale/duplicate reports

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

Debug helpers: `?src=wzsabre` selects the source; `?demo=1` starts a slow 2-mile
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

## Google Maps and Apple Maps — honestly

- **Google Maps traffic / incidents:** there is no free public incidents API.
  The JavaScript API traffic layer requires a billed Google Maps key and draws
  coloured road speeds; it does not return a list of incidents to plot. Nothing
  here scrapes Google Maps, and **speed traps are not taken from Google Maps**.
- **Apple Maps traffic / speed traps:** Apple's community speed-check reports are
  not exposed by any public API. MapKit JS requires an Apple Developer Program
  membership and still does not return Waze-style speed-trap pins. Nothing here
  scrapes Apple Maps.
- If you later have a paid key for a provider that exposes incidents, the
  Worker could be extended with that connector; the current free build uses Waze
  RT via the selected `Traffic.json` or `wzSabre` recipe.

## Data limits

- Crowd reports are hints. A pin can be minutes old, wrong, or already gone.
- Waze RT is an internal app protocol, not a public API. It can change without
  notice; the Worker response/error banner will say so.
- Waze rate-limits the RT command endpoint per account ("quota exceeded").
  `wzSabre` uses five queries per refresh; `Traffic.json` uses one. If quotas
  bite, switch to `Traffic.json` or space out refreshes.
- Cameras come from ExCam, a community database. Rural areas are thin; the US
  subset has ~12k cameras against hundreds of thousands of intersections.
- `Traffic.json` and `wzSabre` see the same Waze reports but use different
  viewport strategies. Only one is active at a time; neither is "more correct".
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
