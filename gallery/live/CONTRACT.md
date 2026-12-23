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

- **handcricket** (2, 30 s): `rng` picks who bats first. Each ball both seats secretly send `{pick:1..6}`. Same number: the batter is out and the innings ends. Otherwise the batter scores their pick. An innings is at most 30 balls. The second innings ends at once when the target is passed. Equal totals: draw. view: `{innings:1|2, batting:seat, scores:[a,b], target:number|null, balls, picked:[bool,bool], last:{picks:[a,b],out}|null}`. A pick is never visible before both are in. timeout: random pick.
- **chess** (2, 180 s): chess.js 1.x. `{from,to,promotion?}`. Seat 0 is white. Checkmate, stalemate, threefold repetition, fifty-move rule and insufficient material end the game. view: `{fen, history:[san], last:{from,to}|null, check:boolean}`. timeout: null.
- **ludo** (2-4, 30 s): `{roll:true}` then `{token:0..3}`. Token position: -1 yard, 0-50 steps along the seat's own path on the 52-square ring, 51-55 home column, 56 home. Seat start squares on the ring: 0, 13, 26, 39 (with 2 players: 0 and 26). A 6 leaves the yard to position 0 and gives another roll; a capture or reaching home also gives one; a third 6 in a row ends the turn with no move. Exact roll needed for 56. Landing on an opponent's token on a ring square sends it to the yard, except on the safe ring squares 0, 8, 13, 21, 26, 34, 39, 47. No legal token: the turn passes. First with four tokens home wins. view: `{seats, starts:[ring], tokens:[[4]...], die:number|null, phase:'roll'|'move', current, dropped:[seat], last}`. timeout: roll, or the first legal token.
- **uno** (2-6, 45 s): 108 cards, 7 each. Card: `{c:'r'|'g'|'b'|'y'|'w', v:'0'-'9'|'skip'|'rev'|'+2'|'wild'|'+4'}`. `{play:index, color?}` (color needed for c 'w'), `{draw:true}`, `{pass:true}` (only after drawing; the drawn card is the only one that may then be played). Match colour or value. `+4` only with no card of the current colour. +2 and +4: the next player draws and is skipped; no stacking. With 2 players reverse acts as skip. The first discard is a number card. Empty draw pile: reshuffle the discards except the top one; if still empty, drawing gives nothing. First empty hand wins. view: `{hand:[cards] or null for spectators, counts:[n], top, color, dir, current, drawn:boolean, deck:n, dropped:[seat], last}`. Nobody ever sees another hand or the deck. timeout: draw then pass. A dropped seat's hand goes under the draw pile.
- **penfight** (2, 45 s): table 100 x 60, a pen is a rod of length 14 (radius 1). `{angle: radians, power: 0.05..1, offset: -1..1}` flicks your own pen at that point along it. Server-side fixed-step rigid-body simulation with friction, spin and pen-pen collision; deterministic and always ends within 600 steps. A pen whose centre leaves the table is out: its owner loses; if both leave on one flick, the flicker loses. After 60 flicks: draw. `legal` returns `{angle:[-Math.PI,Math.PI], power:[0.05,1], offset:[-1,1]}`. view: `{pens:[{x,y,a}], current, flicks, out:[bool,bool], frames:[[x0,y0,a0,x1,y1,a1],...]}` where `frames` (at most 60, rounded to 2 decimals) replays the last flick. timeout: null.

## Browser
- `js/live.js`: `hub` with `connect()`, `send(obj)`, `on(type, fn) -> off`, `state` (`me, chat, tables, invites, status:'off'|'connecting'|'open'|'unavailable'`); `openTable(id, onMessage) -> {send, close}`. Ping every 50 s only while the tab is visible; close after 5 minutes hidden, reconnect when visible with backoff (2 s doubling to 60 s). Every (re)connect fetches a fresh token.
- Board renderers `js/games/<id>.js`: `export function mount(host, {send, nameOf}) -> {update(msg), destroy()}`; `msg` is the Table `state` message; `send(move)` sends a move. Spectators (`you === null`) get no controls.
