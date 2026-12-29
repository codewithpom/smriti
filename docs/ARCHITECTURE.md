# Architecture and decisions

![Map of the phone, Cloudflare, Google and GitHub parts, and the scan flowchart](img/architecture.png)

The interactive version, with a path for each job and the loading times, is [`architecture.html`](architecture.html). GitHub shows its source, so download it and open it in a browser.

## Constraint that shaped everything
Zero paid services, student data of minors, and a few hundred users who show up all at once. Every choice below follows from those three.

## Why Firebase *and* Cloudflare
| Need | Choice | Why |
|---|---|---|
| Login | Firebase Auth (Google) | Hardened, free to 50k users, no password handling |
| Votes and approvals | Firestore + security rules | Access control is declarative and testable; no server code to get wrong |
| Private data files, uploads | Cloudflare Pages Functions + Workers KV | Firebase Storage and Cloud Functions need a paid plan, and R2 asks for a card; KV is free with no card (25 MiB per value, ~1k writes a day). `functions/_shared/store.js` also accepts an R2 bucket |
| Static site | Cloudflare Pages | Free bandwidth |

The only custom auth code is one small token check in `functions/_shared/auth.js`. Everything else is rules.

## Request flow
1. Browser signs in with Google and gets a Firebase ID token.
2. `GET /api/data/<name>` sends the token. The Function verifies it (RS256, audience, issuer, expiry, verified email) and then asks Firestore whether the user is `approved`, **using the user's own token** so the security rules apply and no service account lives in the Function.
3. Votes go straight from the browser to Firestore. The rules decide who can write what.
4. After each vote the browser calls `POST /api/review/settle`. The Function counts the votes with the service account, and once a question is decided it updates `meta/progress`, queues a file under `review/corrections/` and requests a scan. `tally.py` still does the same for everything at once.
   Open tabs listen to `meta/progress`, `people_extra` and `staff_extra`, so nobody has to reload or press a button.
5. The pipeline re-matches faces and rebuilds the data files. Settled questions disappear from the queue.

## Firestore model
`roster/{regno}` (seeded, read-only to users) | `users/{uid}` (created `approved` on first sign-in, or `pending` in admin approval mode; an admin can block) | `votes/{qid}__{uid}` (one per student per question) | `meta/progress` (single doc on purpose, to protect the read quota) | `meta/config` (`{approval: 'auto'|'admin'}`, admin-writable; a missing doc means `auto`) | `people_extra/{pid}` (`live` at once for a roster student, `approved` after three matching votes or by an admin) | `overrides/{qid}` (admin only)

## Decisions worth knowing
- **One progress document, not a collection.** 350 students reading 1,200 settled-question docs would blow the 50k-reads-a-day free limit. One doc is one read.
- **Approval mode is a switch.** `meta/config.approval` is `auto` (the default, and what a missing doc means), where a roster student is approved on first sign-in, or `admin`, where new users wait as `pending`. Auto suits a roster the school built; admin mode suits one that may hold addresses nobody claimed.
- **Extra people go live without an admin.** A registration number must be in the roster, so an entry can only name a real student. It is `live` at once, others are asked to confirm it, and three matching votes make it `approved`. An admin can remove or correct it at any time. The cost: a wrong name or batch on a real number is visible until someone fixes it.
- **Rules cannot rate-limit**, so the design bounds damage instead: id format and length limits, per-student upload quota, admin Stats. The vote update throttle (10 seconds after the stored `ts`) caps update loops but not delete-then-create loops.
- **Images are not token-gated.** A Function per image would exceed 100k requests a day on a single grid load. Trade-off documented in the README; unguessable filenames are the planned mitigation.
- **Photos are cached for good, portraits are not.** A photo's name never changes, so `_headers` marks `/img/*` immutable (`private`, one year). Portraits can be replaced under the same name, so the publish step also copies them to `/avatars/`, which the app uses. `404.html` keeps a not-yet-deployed image from being answered with `index.html` and cached.
- **Face matching proposes, humans decide.** Low-confidence matches never auto-confirm. A cluster answer settles many faces at once, which is why clusters are asked first.
- **Local pipeline, optional CI.** The heavy steps use environment variables for paths (`RKMV_SOURCE`, `RKMV_PEOPLE`) so the same scripts run on a laptop or a runner.

## Testing
- Firestore rules: 37 tests in the emulator (pattern bypass, unverified email, self-approval, vote id forgery, admin needs verified email, id format, vote payload shape, the update throttle, the sign-in provider check, approval modes, the `people_extra` roster gate and pending-until-approved, the vote extra-key and 65-character answer cases).
- Functions: 6 tests with a fabricated RSA key and stubbed Firestore and R2 (token forgery, upload magic bytes, size cap, per-student quota, admin routes).
- Tally: 3 tests with fabricated votes.

The emulator is a Java program, which is the only reason a JDK appears in the setup. firebase-tools 13.x runs on Java 17; newer versions need Java 21.

## Chat and games
`gallery/live` is a separate Worker, `smriti-live`, with two Durable Object classes: one `Hub` (chat, coins, lobby, invites, leaderboard) and one `Table` per game. A Pages project cannot host Durable Objects itself, so Pages Functions check the login and forward the WebSocket through a binding; the Worker has no public address. The full protocol is in [`gallery/live/CONTRACT.md`](../gallery/live/CONTRACT.md).

- **The server owns the game.** Browsers send moves; rules, dice, cards and turn timers run in the `Table`. Spectators and opponents are never sent a hidden hand.
- **Idle rooms cost nothing.** Sockets hibernate, pings are answered without waking the object, and nothing polls.
- **Coins cannot be sent by a browser.** Only the Functions (a stored vote, a published photo) and finished tables can award them, once per item and with a daily cap.
- **It is optional.** Without the repository variable `LIVE_WORKER` the site deploys as before and hides the Chat and Games links.

### Which file does what

| File | Role |
|---|---|
| `gallery/js/views/games.js` | Lobby (`#/games`) and one table (`#/games/<id>`), with presets, the custom match sheet and the result picture. |
| `gallery/js/views/game-history.js` | Match history. |
| `gallery/js/live.js` | Browser client: one hub socket, one socket per table, unread count. |
| `gallery/js/games/shell.js` | Full screen, screen kept on, bottom sheets. |
| `gallery/js/games/fx.js` | Sounds, moments, vibration, crowd and heartbeat beds. |
| `gallery/js/games/toss.js` | The coin toss before hand cricket and chess. |
| `gallery/js/games/{handcricket,uno,ludo,penfight,chess}.js` | Board drawing for each game. Each exports `mount(host, {send, nameOf, ui})`. |
| `gallery/js/games/share-card.js` | Result picture, a 1080x1350 PNG drawn on a canvas. |
| `gallery/css/arcade.css`, `arcade-lobby.css` | Shared look and the lobby and table layout. |
| `gallery/css/game-*.css` | One file per game. |
| `gallery/js/voice.js` | Picks the voice server or direct calls on join (`openVoice`), and runs direct calls. |
| `gallery/js/voice-sfu.js` | Voice through the voice server. |
| `gallery/js/voice-lounge.js`, `gallery/css/voice.css` | The common voice room: its card, controls and the bar that stays on screen. |
| `gallery/live/src/index.js` | Worker entry. Exports the `Hub` and `Table` classes. |
| `gallery/live/src/hub.js` | Chat, coins, lobby, invites, leaderboard and the common voice room. |
| `gallery/live/src/table.js` | One table: seats, moves, turn timer, result, and its voice room. |
| `gallery/live/src/games/*.js` | Game rules on the server. `index.js` lists them. |
| `gallery/live/src/voice-room.js` | Voice logic shared by the Hub and the tables. |
| `gallery/functions/api/live/*`, `gallery/functions/_shared/live.js` | Pages side: checks the login and approval, then forwards the WebSocket to a binding. |
| `gallery/manifest.webmanifest`, `gallery/icons/` | Web app manifest and icons, linked from `index.html`. |
| `gallery/live/dev/server.mjs`, `gallery/live/dev/phones.py` | Local try-out server and the phone checker. |

### How a table and the hub talk to the browser

- A browser opens one socket to the hub (`/api/live/hub`) and one to each table it sits at (`/api/live/table/<id>`). The Pages Function checks the login and approval, sets the identity headers itself, and hands the socket to the Durable Object. Nothing the browser sent, including the token, reaches the object.
- Browsers send moves. The table applies the rules, the dice, the cards and the timers, and it never sends a hidden hand to anyone else.
- A rematch goes from the table to the hub, which lists the new table and starts it. The message formats are in [`gallery/live/CONTRACT.md`](../gallery/live/CONTRACT.md).
- The hub keeps a head-to-head record for each pair of players who faced each other in a ranked game, and shows a player only their own.

### Voice

- Each person sends one microphone track to Cloudflare Realtime (the voice server, or SFU) and pulls the others' tracks from it. The Worker makes every call to the SFU, so its keys are never sent to a browser.
- On join, the browser asks the server whether the voice server is set up. If it is, the browser uses the voice server. Otherwise a table uses direct calls between the browsers, signalled through the server. If the server does not answer within 5 seconds, direct calls are used. The common room never uses direct calls: without the voice server it reports that voice is off.
- With the TURN keys, the answer includes TURN relay servers (credentials last 6 hours). Without them only STUN is used.
- Room sizes: a table holds 8 people and the common room holds 30. The common room joins muted, and a person with a chat mute cannot speak there.
- Admins can remove someone from voice (they are told they were removed) or silence them (their track is dropped and they are told). An admin's chat mute with minutes above zero also silences. Admin status comes from the `ADMIN_EMAILS` Pages secret, the same list as the rest of the site. Others get `not_admin`.
- Nothing about voice is written to storage, and audio is not recorded. Game results and move logs are kept for match history, as before.
- Voice was tried between two desktop browsers through the real Cloudflare service, but not yet on real phones. The automated tests use a fake Cloudflare.

### Worker secrets

Set these from `gallery/live` with `wrangler secret put <NAME>`, once for each name. Never put them in `wrangler.toml`.

| Name | What it is | Without it |
|---|---|---|
| `SFU_APP_ID` | Realtime app id | No voice server: direct calls at tables, no common room. |
| `SFU_APP_SECRET` | Realtime app secret | Same as above. |
| `TURN_KEY_ID` | TURN key id | Voice uses STUN only. |
| `TURN_KEY_TOKEN` | TURN key token | Voice uses STUN only. |
| `YOUTUBE_API_KEY` | YouTube Data API v3 key | Listen together is off. |

Cost: the voice server has a shared free allowance of 1,000 GB a month, then $0.05 per GB.

### Running the tests

From `gallery/live`:

- Voice only: `node --test tests/v3-voice.test.mjs tests/v3-voice-sfu.test.mjs`.
- One area: `node --test tests/<file>`.
- Everything: `npm test`. It runs every `tests/*.test.mjs` file and is slow.

### Local try-out

- Server: `node gallery/live/dev/server.mjs [port]` (default 8790), then open `http://localhost:8790/?as=ua#/games`. `?as=` takes `ua` to `uh` for students or `adm` for an admin. It runs the real hub and tables with fabricated demo data and pretend logins, and serves the site from the repository. Reload the page after a browser edit, and restart the server after a server edit. `FAKE_SFU=1` turns on a pretend voice server, which handles signalling only, with no sound.
- Phones: `python gallery/live/dev/phones.py <game> <players> --out <folder>`, with optional `--options '{"overs":5}'`, `--moves 8`, `--dark`, `--size 360x640` and `--port`. It needs `pip install playwright`. It saves pictures and checks that nothing scrolls. Without `--size` it uses 360x640, 390x844 and 412x915.

## Near You (emergency contacts)
For a batchmate whose phone is dead. They sign in on a borrowed phone with their school email and a separate help password, and see the numbers to call. One batch only (`NEAR_BATCH`).

### Parts
| File | Role |
|---|---|
| `gallery/live/src/near.js` | The `Near` class (Durable Object with SQLite, binding `NEAR`): roster, profiles, login, lookups, limits. |
| `gallery/live/src/near-rank.js` | Ordering of the nearest people and the distance text. |
| `gallery/functions/api/near/help.js` | Public help steps: login, nearby list, end. |
| `gallery/functions/api/near/me.js` | Signed-in profile: read, save, remove. |
| `gallery/functions/api/admin/near.js` | Admin: roster update and block. |
| `gallery/js/views/near.js`, `gallery/js/views/help.js` | Profile page (signed in) and help page (`#/help`). |
| `gallery/live/near-mail.gs` | Optional Apps Script that mails the owner when the help password is used. |

### Where the data lives
Each profile is one AES-256-GCM blob (phones, places, trusted list, email), in the `Near` object's SQLite storage on the live Worker. The key comes from `NEAR_KEY`. The help password is stored only as a PBKDF2-SHA256 hash. Numbers never appear in logs or errors.

It is not in photo storage (KV, R2 or Firebase). Photo storage is copied by migrations and recovery backups, and its objects are reached by unguessable links. Contact details need encryption, login limits and deletion on request, which the Worker's object provides and photo storage does not.

### Limits
- A login lasts 10 minutes, with 2 looks at the nearby list each. At most 3 logins in 24 hours.
- A look returns at most 10 people.
- Wrong passwords: after 5 in a row for one person, the wait is 60 s and doubles up to 900 s. At most 20 wrong tries per hour from one address, and 8 a day from one address for the same person, so one attacker cannot keep a student locked out.
- At most 5 trusted people. 1 or 2 places per profile.
- The login mail goes to the owner at most 5 times a day per address.
- Consumer Gmail allows about 100 recipients a day, which caps the alert mails for the whole batch.

### What one stolen help password exposes
The thief needs the school email and the help password. With both, they see the owner's parent's number at login. Each look then shows up to 10 batchmates with their numbers, parent numbers, Instagram, area and distance, and whether the owner trusts them. One login name is shown at most 20 new people a day and 40 a week, trusted ones not counted. The owner's own number and places are not shown. The owner gets a mail at each login if the alert is set up, and can change the password or remove the profile only after signing in with Google.

