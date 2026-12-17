# BLACK MERIDIAN backend

Zero-dependency Node 22 service for profiles, cloud saves, leaderboards, telemetry and
mission stats. The game runs fully offline without it. The client finds it through
`?backend=http://host:port` or `localStorage['bm:backend']`.

```sh
cd game
node server/index.mjs --port 8787 --data server/data
#   --host 0.0.0.0                        listen on the LAN (default 127.0.0.1)
#   --cors http://192.168.1.20:5173,...   extra allowed origins ('*' = any)
#   --quiet                               no request log
# env equivalents: PORT, HOST, BM_DATA, BM_CORS
```

Programmatic use (tests):

```js
import { createServer } from './server/index.mjs';
const app = createServer({ dataDir: '/tmp/bm', log: false });
const port = await app.listen(0);   // 0 = ephemeral port
await app.close();                  // stops the server and flushes data
```

## Conventions

- Base path `/api`. Request and response bodies are JSON (`Content-Type: application/json`;
  `text/plain` bodies are parsed too, so `navigator.sendBeacon` works). Bodies are limited to 256 KB.
- Errors: `{"error": "<human message>", "code": "<machine_code>"}` with a 4xx/5xx status.
  Codes are listed per endpoint below. Common ones: `invalid_json`, `invalid_body`,
  `payload_too_large` (413), `not_found` (404), `method_not_allowed` (405),
  `auth_required` / `invalid_token` (401), `cors_forbidden` (403), `rate_limited` (429, with
  a `Retry-After` header and a `retryAfter` field), `internal_error` (500).
- Auth: `Authorization: Bearer <token>` from `POST /profile`.
- Timestamps (`updatedAt`, `date`, `time` in /health) are epoch milliseconds. Run `time` is seconds.
- CORS: any `http(s)://localhost`, `127.x.x.x` or `[::1]` origin (any port) is allowed, plus
  `--cors` origins. A request with any other `Origin` header gets a 403. Requests with no
  `Origin` (curl, Node) are always allowed.
- Difficulties: `recruit | regular | hardened | veteran`. Mission ids match `m\d\d_[a-z_]+`.

## Endpoints

### GET /api/health
```sh
curl -s localhost:8787/api/health
# {"ok":true,"version":"1.0.0","api":1,"uptime":42,"time":1797547665290}
```

### POST /api/profile — register or re-login a device
Body `{deviceId, callsign}`. `deviceId` is 8-128 chars of `[A-Za-z0-9._:-]`. Use a random
UUID kept in localStorage: it works as the device's password. The callsign is cleaned
(NFKC, letters, digits, space and `_ - . '` only, whitespace collapsed, cut to 20 chars) and
must keep at least 2 chars.

Calls with a known `deviceId` are idempotent. They return the same `profileId` and the
same `token`, and if a valid `callsign` is sent, it renames the profile. `callsign` is
optional in that case.
```sh
curl -s -X POST localhost:8787/api/profile -H 'Content-Type: application/json' \
  -d '{"deviceId":"3f6c1e9a-5d0b-4c0e-9a51-2b7f0c1d2e3f","callsign":"Rook"}'
# 201 {"profileId":"p_2JfvwVQ_1FU_","token":"dRR7…","callsign":"Rook","created":true}
# 200 (same device again) {…same profileId and token…,"created":false}
```
Errors: `invalid_device`, `invalid_callsign` (400); `rate_limited` (429; new profiles per IP,
default burst 20 then 1/min).

### GET /api/profile (auth)
```sh
curl -s localhost:8787/api/profile -H "Authorization: Bearer $TOKEN"
# {"profileId":"p_…","callsign":"Rook","createdAt":1797547665301}
```

### GET /api/save (auth)
Returns the cloud save. A profile with no save gets
`{"progress":null,"settings":null,"achievements":null,"version":0,"updatedAt":null}`.
```sh
curl -s localhost:8787/api/save -H "Authorization: Bearer $TOKEN"
```

### PUT /api/save (auth)
Body `{progress?, settings?, achievements?, version?, updatedAt?}`. Each data field is an
object, an array or `null`. A field you leave out keeps its stored value, and at least
one field must be present.
- `version` (optional): optimistic check. If it is not the stored version, the server
  answers **409 `version_conflict`** with `current` (the stored save) in the body.
- `updatedAt` (optional, ms or ISO): last write wins. If it is older than the stored
  `updatedAt`, the server answers **409 `stale_save`** with `current`. Future values are
  clamped to the server's clock.
- With neither field, the write always wins.
```sh
curl -s -X PUT localhost:8787/api/save -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"progress":{"completed":["m01_silent_tide"]},"settings":{"fov":90},"achievements":["first_blood"],"version":0}'
# {"ok":true,"version":1,"updatedAt":1797547665356}
```
Errors: `invalid_save`, `invalid_version`, `invalid_updated_at` (400); 409 as above.

### POST /api/runs (auth) — submit a completed mission
Body `{missionId, difficulty, time, kills, headshots, accuracy, deaths, hash}`. The rules:
- `time` is in seconds, from 60 to 14400 (4 h).
- `kills` and `headshots` are integers from 0 to 400, and `headshots ≤ kills`.
- `accuracy` is from 0 to 1.
- `deaths` is an integer from 0 to 999. It defaults to 0.
- `hash` is optional: 1-128 chars of `[A-Za-z0-9._:-]`, for example `hashState()`. A
  repeated (profile, mission, difficulty, hash, time) submission is not stored again. It
  returns `200` with `duplicate: true`.
```sh
curl -s -X POST localhost:8787/api/runs -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"missionId":"m01_silent_tide","difficulty":"regular","time":512.4,"kills":31,"headshots":9,"accuracy":0.41,"deaths":2,"hash":"9f2c01ab"}'
# 201 {"ok":true,"runId":"r_…","rank":3,"personalBest":true,
#      "best":{"time":512.4,"accuracy":0.41,"date":…,"rank":3},"total":17}
```
The response fields:
- `rank`: where this run places among the other players' bests on the
  (mission, difficulty) board.
- `personalBest`: **boolean**, true if this run beat the player's previous best.
- `best`: the player's current best and its rank.
- `total`: the number of players on the board.

Errors (400): `invalid_mission`, `invalid_difficulty`, `invalid_time`, `invalid_kills`,
`invalid_headshots`, `invalid_accuracy`, `invalid_deaths`, `invalid_hash`.

### GET /api/leaderboards/:missionId?difficulty=&limit=
Each player appears once, with their best run. The order is time ascending, then
accuracy descending, then earliest date. `limit` is 1-100 (default 100). Without
`difficulty`, the board merges all difficulties (each player's single fastest run, with
its `difficulty`). Entries carry callsigns only, never profile ids or tokens. With a
valid Bearer token the response also has `me`: the caller's own entry, or `null`.
```sh
curl -s 'localhost:8787/api/leaderboards/m01_silent_tide?difficulty=regular&limit=10'
# {"missionId":"m01_silent_tide","difficulty":"regular","total":17,"entries":[
#   {"rank":1,"callsign":"Rook","time":431.2,"accuracy":0.55,"kills":28,"headshots":12,
#    "deaths":0,"difficulty":"regular","date":1797547665332}, …]}
```
Errors (400): `invalid_mission`, `invalid_difficulty`. An unknown but well-formed mission
returns an empty board.

### POST /api/telemetry — batched events (auth optional)
Body `{events: [...], missionId?}` (a bare array also works). The limits:
- A batch holds at most 500 events. A larger batch gets 413 `batch_too_large`.
- Each event is an object with a `type` (also read from `name` or `event`) of 1-64 chars
  `[A-Za-z0-9_.:/-]`, and is at most 2 KB as JSON. Invalid events are dropped and counted
  in `rejected`.
- A token bucket limits each token, or each IP when there is no token: 2000 events burst,
  then 20 events/s. Over the limit the server answers 429 `rate_limited`, with `Retry-After`.

Some events feed `/stats`:
- `mission:start` and `mission:complete` drive the completion rate.
- `death` (also `player:died`) adds a death point.

The mission is read from `missionId` (on the event, its `data`/`payload`, or the batch).
Positions are read from `x`/`z`, `pos`, `position`, `data.pos` or `data.position`, as
`{x, z}` objects or `[x, y, z]` arrays. Accepted events are also appended raw to
`data/telemetry/YYYY-MM-DD.ndjson` for offline analysis.
```sh
curl -s -X POST localhost:8787/api/telemetry -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"missionId":"m01_silent_tide","events":[{"type":"mission:start"},{"type":"death","pos":{"x":12.3,"y":0,"z":-40.1}}]}'
# {"ok":true,"accepted":2,"rejected":0}
```

### GET /api/stats/:missionId?difficulty=
```sh
curl -s localhost:8787/api/stats/m01_silent_tide
# {"missionId":"m01_silent_tide","difficulty":null,"runs":17,"players":9,"starts":40,"completions":17,
#  "completionRate":0.425,"medianTime":688.1,"bestTime":431.2,"deaths":63,"bucketSize":5,
#  "deathPoints":[{"x":12.5,"z":-42.5,"count":9}, …]}
```
- `runs`, `players`, `medianTime` and `bestTime` come from submitted runs. `difficulty`
  filters these.
- `starts`, `completions`, `completionRate` (`null` with no starts) and the death figures
  come from telemetry.
- `deathPoints` are 5 m buckets. Each gives its bucket's centre, and the list is sorted
  by count and capped at 1000.

## Storage

The data directory holds one JSON file per collection: `profiles`, `saves`, `runs` and
`telemetry` (aggregates). Collections live in memory and are written after 250 ms of
quiet, as a temp file then an atomic rename. SIGINT/SIGTERM flush before exit. A corrupt
file is moved aside to `<name>.json.corrupt-<ts>` and the collection starts empty.

Tokens are kept only as a SHA-256 hash plus a copy sealed with AES-256-GCM under a key
derived from the deviceId. DeviceIds are kept only as hashes. Raw telemetry goes to
`telemetry/*.ndjson`. `data/` is git-ignored.

## Tests

`node --test tests/server.test.js` runs the server on an ephemeral port with a temp data dir.
