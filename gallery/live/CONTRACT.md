# Live service: chat, coins and games

One Worker (`smriti-live`) with two SQLite Durable Object classes: `Hub` (one instance, `idFromName('hub')`) and `Table` (one per game, `idFromName(<table id>)`).
Everything must fit Cloudflare's free tier: WebSocket Hibernation API only (`ctx.acceptWebSocket`), no `setInterval`/`setTimeout`, alarms only while a game is being played, no polling.
The Worker has no public address. Only Pages Functions reach it, through bindings, after the login check.

## Identity
Pages Functions send trusted headers to the objects: `x-uid`, `x-pid` (`S<regno>` or empty for guests/admins), `x-label` (part of the email before @, only when pid is empty), `x-admin` (`1` or empty).
Names are never stored or sent: browsers turn `pid` into a name with `store.peopleById`, and fall back to `label`.
Player object everywhere: `{uid, pid, label}`.

## Pages Functions
- `GET /api/live/hub` and `GET /api/live/table/<id>` (`id` = `[a-z0-9]{10}`): WebSocket upgrade. The Firebase token travels as the second subprotocol: `new WebSocket(url, ['smriti', token])`; the response selects `smriti`. Not an upgrade: 426. No binding: 501 `not_configured`. Not approved: 401/403.
- `_shared/live.js`: `award(env, uid, key, kind)` calls Hub `/award`; does nothing without a binding and never throws. Returns the coins paid (0 when none).

## Hub, internal HTTP (from Functions and Tables, never browsers)
- `POST /award {uid, key, kind}` (or `keys`, at most 100, in place of `key`) -> `{ok, paid, coins}`. Pays once per `(uid, key)`. `REWARD = {review: 5, upload: 20, win: 25, draw: 10}`. Daily paid limits per uid and kind (UTC day): `CAP = {review: 100, upload: 50, win: 10, draw: 10}`. Over the cap pays 0 and does not record the key.
- `POST /table-update {id, status, players}` keeps the lobby list current; status `finished` removes it.
- `POST /result {id, game, players, winners:[uid], draw, ranked}`: idempotent per table id. When `ranked`, updates stats (win/loss/draw per game) and pays winners `win` or everyone `draw` with key `game:<id>`. When not ranked: records nothing.

## Hub WebSocket (JSON, field `t`)
Client -> server: `{t:'chat',text}` (trimmed, 1-500 chars) · `{t:'chat.report',id}` · `{t:'chat.del',id}` admin · `{t:'mute',uid,minutes}` admin, 0 unmutes · `{t:'table.new',game,seats,private}` · `{t:'invite',table,pid}` (only someone seated at that table, or its host) · `{t:'invite.clear',table}` · `{t:'board',game}` (game or null for overall; sort by wins, then coins) · `{t:'coins.board'}`
Server -> client: `{t:'hello',me:{uid,pid,label,admin,coins},chat:[last 50, oldest first],tables,invites}` (admins also get `reports`) · `{t:'chat',msg}` · `{t:'chat.del',id}` · `{t:'coins',coins}` · `{t:'tables',tables}` · `{t:'table.new',id}` to the creator · `{t:'invite',table}` · `{t:'board',game,rows:[{uid,pid,label,wins,losses,draws,coins}]}` top 50 · `{t:'reports',rows}` admin · `{t:'error',code,re}`
- msg: `{id, uid, pid, label, text, at}`. Keep the newest 500 messages. Rate limit: 5 messages per 10 s per uid -> `error rate_limited`. Muted -> `error muted`.
- table entry: `{id, game, seats, private, host, players, status:'waiting'|'playing', at}`. Private tables are listed only to the host, seated players and invited pids. One open waiting table per host (`error table_limit`). Waiting tables older than 1 hour are dropped whenever the list is read.
- invite entry: the table entry plus `from` (player).
- `"ping"` is answered `"pong"` with `setWebSocketAutoResponse`, so it never wakes the object.

## Table
- `POST /init {id, game, seats, private, host}` from Hub; `POST /invite {pid}` from Hub.
- Client -> server: `{t:'sit'}` · `{t:'leave'}` (waiting only) · `{t:'start'}` (host, at least `min` seated) · `{t:'move',move}` · `{t:'resign'}`
- Server -> client: `{t:'state', id, game, seats, status, private, host, players:[{uid,pid,label,online}], you:<seat|null>, view, turn:[seat], legal, deadline:<ms|null>, result:{winners:[seat],draw,reason}|null, spectators, events}`. `view` is `engine.view(state, you)`, `legal` is sent only to a seated player whose turn it is, `events` are the last move's.
- Errors: `{t:'error',code}`: `not_seated`, `not_your_turn`, `illegal`, `full`, `private`, `not_host`, `bad_message`.
- The host is seated on connect. The game starts by itself when all seats are taken. Anyone else approved is a spectator until they sit; private tables send `{t:'error', code:'private'}` and close with code 4003 unless host, seated or invited.
- Turn timer: `alarm()` at `deadline` (now + `engine.turnMs`). For each seat in `turn`: `engine.timeout(state, seat, rng)`; `null` means that seat forfeits. Three timeouts in a row by one seat also forfeit.
- Forfeit/resign: with 2 active players the other wins. With more, `engine.drop(state, seat)` removes the seat and play goes on.
- `ranked` = the game did not end by forfeit/resign/timeout before 4 accepted moves in total.
- State is saved after every accepted move (one storage write), so hibernation or a restart loses nothing. A finished table deletes its alarm, and its storage is deleted by one alarm 10 minutes later.

## Game engines: `src/games/<id>.js` (pure JS: no Date, no Math.random, no imports except chess.js)
```js
export default {
  id, name, min, max, turnMs,
  create(seats, rng) -> state,          // seats = number of players; state is plain JSON
  view(state, seat) -> object,          // what that seat may see; seat null = spectator. Never leaks hidden information
  turn(state) -> [seat, ...],           // seats that may act now; [] when finished
  legal(state, seat) -> any,            // hints for the UI: a list of accepted `move` objects unless stated below
  move(state, seat, move, rng) -> {state, events},   // throws Error('illegal') for anything not allowed, incl. junk input. Never mutates its input
  result(state) -> null | {winners:[seat], draw:boolean},
  timeout(state, seat, rng) -> state | null,         // an automatic action, or null = forfeit
  drop(state, seat) -> state,           // only needed when max > 2
}
```
`rng()` returns a float in [0,1). `src/games/index.js` exports `GAMES = {handcricket, chess, ludo, uno, penfight}`.

- **chess** (2, 180 s): chess.js 1.x. `{from,to,promotion?}`. Seat 0 is white. Checkmate, stalemate, threefold repetition, fifty-move rule and insufficient material end the game. view: `{fen, history:[san], last:{from,to}|null, check:boolean}`. timeout: null.
- **ludo** (2-4, 30 s): `{roll:true}` then `{token:0..3}`. Token position: -1 yard, 0-50 steps along the seat's own path on the 52-square ring, 51-55 home column, 56 home. Seat start squares on the ring: 0, 13, 26, 39 (with 2 players: 0 and 26). A 6 leaves the yard to position 0 and gives another roll; a capture or reaching home also gives one; a third 6 in a row ends the turn with no move. Exact roll needed for 56. Landing on an opponent's token on a ring square sends it to the yard, except on the safe ring squares 0, 8, 13, 21, 26, 34, 39, 47. No legal token: the turn passes. First with four tokens home wins. view: `{seats, starts:[ring], tokens:[[4]...], die:number|null, phase:'roll'|'move', current, dropped:[seat], last}`. timeout: roll, or the first legal token.
- **uno** (2-6, 45 s): 108 cards, 7 each. Card: `{c:'r'|'g'|'b'|'y'|'w', v:'0'-'9'|'skip'|'rev'|'+2'|'wild'|'+4'}`. `{play:index, color?}` (color needed for c 'w'), `{draw:true}`, `{pass:true}` (only after drawing; the drawn card is the only one that may then be played). Match colour or value. `+4` only with no card of the current colour. +2 and +4: the next player draws and is skipped; no stacking. With 2 players reverse acts as skip. The first discard is a number card. Empty draw pile: reshuffle the discards except the top one; if still empty, drawing gives nothing. First empty hand wins. view: `{hand:[cards] or null for spectators, counts:[n], top, color, dir, current, drawn:boolean, deck:n, dropped:[seat], last}`. Nobody ever sees another hand or the deck. timeout: draw then pass. A dropped seat's hand goes under the draw pile.
- **penfight** (2, 45 s): table 100 x 60, a pen is a rod of length 14 (radius 1). `{angle: radians, power: 0.05..1, offset: -1..1}` flicks your own pen at that point along it. Server-side fixed-step rigid-body simulation with friction, spin and pen-pen collision; deterministic and always ends within 600 steps. A pen whose centre leaves the table is out: its owner loses; if both leave on one flick, the flicker loses. After 60 flicks: draw. `legal` returns `{angle:[-Math.PI,Math.PI], power:[0.05,1], offset:[-1,1]}`. view: `{pens:[{x,y,a}], current, flicks, out:[bool,bool], frames:[[x0,y0,a0,x1,y1,a1],...]}` where `frames` (at most 60, rounded to 2 decimals) replays the last flick. timeout: null.

## Browser
- `js/live.js`: `hub` with `connect()`, `send(obj)`, `on(type, fn) -> off`, `state` (`me, chat, tables, invites, status:'off'|'connecting'|'open'|'unavailable'`); `openTable(id, onMessage) -> {send, close}`. Ping every 50 s only while the tab is visible; close after 5 minutes hidden, reconnect when visible with backoff (2 s doubling to 60 s). Every (re)connect fetches a fresh token.
- Board renderers `js/games/<id>.js`: `export function mount(host, {send, nameOf}) -> {update(msg), destroy()}`; `msg` is the Table `state` message; `send(move)` sends a move. Spectators (`you === null`) get no controls.

# Games v2: teams, toss, scorebook, history, reactions (overrides anything above that differs)

## Table setup
- Hub `{t:'table.new',game,seats,private,options?}`. `options` only for handcricket: `{overs:1|2|5}` (default 2); anything else -> `bad_message`. Hub passes `options` to Table `/init` and puts it on the lobby entry. `GAMES.handcricket` is `min 2, max 8`.
- `engine.teams === true` (handcricket only): every player object has `team: 0|1` (in `state.players`, lobby entries, `/result`). A side holds at most `min(4, seats - 1)` players.
- Table `{t:'sit',team?}` (default: the smaller side, ties -> 0) and `{t:'team',team}` (seated, waiting only). Full side -> `error team_full`. `start`, and the auto-start of a full table, need both sides non-empty (`error team_empty`). The host sits on team 0.
- `state` messages also carry `options` (object, `{}` when none).
- Stored table data has `v: 2`. A stored table without it is deleted on load (alarm removed): open tables reset on this deploy.

## Engine additions
- `create(seats, rng, options)`: handcricket gets `{overs, teams:[team of seat 0, team of seat 1, ...]}`; others ignore it.
- `move()` may return `setup: true` (toss moves): Table does not count it in `data.moves` (ranking and history use real moves).
- Optional `turnMsFor(state) -> ms`: used instead of `turnMs` when present (toss and choose: 30 s).
- Optional `record(state) -> {summary: string, details: object}`: what History keeps.
- Team `drop(state, seat)`: Table calls it only while the seat's side still has another active player; otherwise the game ends and every active seat of the other side wins.

## Toss (handcricket and chess)
`view.phase`: `'toss' -> 'choose' -> 'play' -> 'done'`. `view.toss = {caller:seat, call:'heads'|'tails'|null, coin:'heads'|'tails'|null, winner:seat|null, choice:string|null}`.
- toss: `turn = [caller]`, move `{call:'heads'|'tails'}`; `rng` flips the coin; a right call wins, else the other side's captain wins. Events `[{t:'toss',call,coin,winner}]`.
- choose: `turn = [winner]`, move `{choose:...}`: handcricket `'bat'|'bowl'`, chess `'white'|'black'`. Events `[{t:'choose',seat,choose}]`.
- `legal` returns the accepted moves. `timeout` picks one at random in these phases (never forfeits there).
- Caller: chess seat 1; handcricket the captain (lowest active seat) of team 1.

## handcricket (2-8 seats in two teams, 30 s)
- `overs` of 6 balls per innings. `wickets = max(size of team 0, size of team 1)` fixed at the start. Batting order: the side's seats ascending, one at a time, going round again when the side is smaller than `wickets`. The bowler changes every over, cycling the bowling side's seats ascending. Dropped seats are skipped.
- Each ball only the striker and the bowler act: `{pick:1..6}`, secret until both are in. Same number: the striker is out. Otherwise the striker's side scores the striker's pick.
- An innings ends after `wickets` wickets or `overs*6` balls; the second also as soon as the target is passed. Equal totals: draw. Winners are all seats of the winning side.
- view: `{phase, toss, overs, teams:[[seat],[seat]], wickets, innings:1|2, battingTeam:0|1|null, striker:seat|null, bowler:seat|null, scores:[t0,t1], wkts:[t0,t1], balls, target:number|null, picked:[seat,...], last:{striker,bowler,bat,bowl,out}|null, log:[{innings,striker,bowler,bat,bowl,out}], card, dropped:[seat]}` (`scores`/`wkts` by team, `balls` in this innings).
- `card = {innings:[{team, runs, wickets, balls, batting:[{seat,runs,balls,fours,sixes,out}], bowling:[{seat,balls,runs,wickets}], fow:[{wicket,score,balls,seat}]}], mvp:seat|null}`. `batting`/`bowling` list only seats that have faced or bowled, in order. `mvp` only when done: most `runs + 10 * wickets` over both innings.
- record: summary like `42/2 (2.0 ov) v 38/3 (1.4 ov)` (first innings first); details `{kind:'handcricket', overs, teams, wickets, toss, card, log}`.

## chess changes
view adds `phase, toss, white: seat|null` (null until chosen). `white` moves first. record: summary `N moves`; details `{kind:'chess', white, moves:[san], toss}`.

## History (Hub)
- `/result` body adds `reason`, `private`, `played` (real moves), `details`, `summary` (the last two from `record`). Sent for every finished game. When `played > 0` the Hub stores it once per id in `history`, keeping the newest 500. Stats and pay still only when `ranked`.
- `{t:'history', game: id|null, mine: boolean, before: number|null}` -> `{t:'history', game, mine, before, rows, more}`: newest first, 30 a page, `before` = the `at` of the last row. Row: `{id, game, at, players:[{uid,pid,label,team?}], winners:[seat], draw, reason, ranked, summary}`.
- `{t:'history.get', id}` -> `{t:'history.row', row: {...row, details}}` or `error not_found`.
- A private table's history is visible only to its players.

## Reactions
Table `{t:'react', r}` with `r` in `gg bro clutch duck rip fire lol sus`, from anyone connected (spectators too), any status -> all sockets get `{t:'react', r, seat: seat|null, by: player}`. No storage write. At most one per 2 s per uid (extra ones are dropped silently). An unknown `r` -> `bad_message`.

## Browser v2
- Renderers keep `mount(host, {send, nameOf}) -> {update(msg), destroy()}`. `send(move)`; `nameOf(seatNumberOrPlayer)`.
- `js/games/fx.js` exports: `reduced() -> bool`; `muted()`, `setMuted(bool)`; `sound(name)` with name in `pick coin run four six out win lose move capture dice card hit` (WebAudio, silent when muted, never throws); `confetti(host)`; `stamp(host, text, tone)` big short-lived slap-on word, tone `good|bad|gold`; `REACTIONS: [{id, label, face}]` for the eight ids; `sticker(id) -> Node` (original inline SVG/CSS art with caption); `avatar(player, size) -> Node` (the person's portrait if the app has one, else coloured initials); `flyReaction(host, id, name)`.
- `js/games/toss.js` exports `mountToss(host, {send, nameOf, choices:[{id,label}]}) -> {update(msg), destroy()}`: shows the coin, heads/tails for the caller, the two choices for the winner, waiting text for the rest, a flip animation; hides itself (`hidden`) when `msg.view.phase` is `play` or `done`, after letting a just-finished flip end.
- CSS: `css/arcade.css` (shared game look: `.games` scoped colour variables `--g-pink --g-sun --g-sky --g-lime --g-grape --g-ink --g-card`, buttons `.g-btn`, cards `.g-card`, fx), `css/arcade-lobby.css`, `css/game-cricket.css`, `css/game-chess.css`, `css/game-board.css` (ludo, uno, penfight). Light and dark, phone first, 44px targets, motion off under `prefers-reduced-motion`.
- Routes: `#/games` lobby, `#/games/history`, `#/games/history/<id>`, `#/games/<tableId>`.

# Online list, voice, move logs, photo info (overrides anything above that differs)

## Online list (Hub)
- `hello` adds `online: [pid]`: distinct non-empty pids with an open hub socket, the viewer's included.
- `{t:'online', pids:[pid]}` is broadcast when that set changes (first socket of a pid opens, last one closes). No storage write.
- Browser: `hub.state.online` is an array of pids; `hub.on('online', fn)`; cleared on disconnect.
- `POST /award` with `backfill:true` (kind `upload`, admin catch-up) skips the daily limit and fills an empty `players` name from `pid`/`label`.

## Voice (Table)
Peer-to-peer WebRTC audio; the Table only passes signalling. Anyone allowed at the table may join, at most 8. One voice socket per uid (a newer join replaces the older). Voice membership lives in the socket attachment (survives hibernation); no storage write.
- Client -> server: `{t:'voice.join'}` · `{t:'voice.leave'}` · `{t:'voice.mute', muted:boolean}` · `{t:'voice.signal', to:uid, data:{description}|{candidate}}`
- Server -> client: `{t:'voice', peers:[{uid,pid,label,muted}]}` to every socket on each change (join, leave, mute, close) and to a newly connected socket when someone is in voice · `{t:'voice.signal', from:uid, data}` to the target's voice socket only · `{t:'error', code:'voice_full'}`
- `voice.signal` may be up to 32768 characters (SDP is large); every other message keeps the 4096 limit. Signals from or to someone not in voice are dropped silently.
- The one who joins later sends the offers, to every peer already listed, so two sides never offer at once.
- Browser `js/voice.js`: `createVoice({send, uid, onChange}) -> {join() (async), leave(), setMuted(bool), handle(msg), reconnected(), destroy(), get joined, get muted, get peers, get speaking (Set of uids, self included), get failed (Set of uids), get error (null|'mic'|'unsupported'|'full')}`. `send` sends a table message. `uid` is a function returning the own uid. STUN only: `stun:stun.cloudflare.com:3478`. The microphone is requested only inside `join()` and released in `leave()`/`destroy()`. No text or DOM besides hidden audio elements.

## Move logs (`record`, stored by History)
Engines keep `state.log` (tolerate a stored state without it), add every action including timeout ones, never expose it in `view`, and export `record(state) -> {summary, details}`.
- ludo: summary `N rolls`; details `{kind:'ludo', log:[{s:seat, d:die, t:token|null, to:position|null, c:[captured seats]}]}`: one entry per roll, `t`/`to` filled when a token moves.
- uno: summary `N turns`; details `{kind:'uno', log:[{s:seat, a:'play'|'draw'|'pass', card?:{c,v}, color?, n?:cards drawn}]}`: `draw` for any cards taken, forced ones (+2/+4) included. Only played cards are named.
- penfight: summary `N flicks`; details `{kind:'penfight', log:[{s:seat, power, out:[seats]}]}`.
- Keep at most the newest 2000 entries. Singular summary for 1 (`1 roll`).

## Photo info (Pages Function `functions/api/photo/[id].js`, approved users)
`id` = `p[0-9a-f]{8}`, looked up in `state/catalog.json`; missing or `pending` -> 404.
- `GET /api/photo/<id>` -> `{ok:true, source:'upload'|'facebook'|'archive', uploader:{pid,label}|null, original:boolean}`. `facebook` = name starts `fb-`. The uploader uid is the catalog's `uploader`, else the `status/uploads/<uid>.json` that lists the photo as live; `pid`/`label` come from Firestore `users/<uid>`, read with the service account (`_shared/uploads.js`). `POST /api/admin/upload-coins` pays every approved upload not yet paid. `original` = `originals/<file>` exists in storage. The uid is never returned.
- `GET /api/photo/<id>?download=1` -> that file as an attachment, camera metadata (EXIF, XMP, GPS) removed, orientation kept. Never serves `originals/uploads/raw/`.
