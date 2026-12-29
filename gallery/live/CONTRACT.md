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
- **uno** (2-6, 45 s): 108 cards, 7 each. Card: `{c:'r'|'g'|'b'|'y'|'w', v:'0'-'9'|'skip'|'rev'|'+2'|'wild'|'+4'}`. `{play:index, color?}` (color needed for c 'w'), `{draw:true}`, `{pass:true}` (only after drawing; after a draw any playable card in hand may be played, not just the drawn one). A player holding exactly one card that is not a number (0-9) may not play it and draws instead (under a stacked penalty, takes the penalty). Match colour or value. `+4` only with no card of the current colour. +2 and +4: the next player draws and is skipped; no stacking. With 2 players reverse acts as skip. The first discard is a number card. Empty draw pile: reshuffle the discards except the top one; if still empty, drawing gives nothing. First empty hand wins, and the final card must be a number. view: `{hand:[cards] or null for spectators, counts:[n], top, color, dir, current, drawn:boolean, deck:n, dropped:[seat], last}`. Nobody ever sees another hand or the deck. timeout: draw then pass. A dropped seat's hand goes under the draw pile.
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

## Head to head (Hub)
- `{t:'h2h', game, uids:[uid]}` (1..8 uids, own uid ignored) -> `{t:'h2h', game, rows:[{uid, here:[wins, losses, draws], all:[wins, losses, draws]}]}`: the asker's own record against each of those people, in this game and in all games. Nobody can read a record they are not part of.
- Counted for ranked results only, private tables included, once per id. Only people on opposite sides count: team mates never, and two losers of a free-for-all never.
- The first start after this change counts the ranked games already kept in history, once.
- After a result is counted, `{t:'h2h.changed'}` goes to the hub sockets of its players.

## Reactions
Table `{t:'react', r}` with `r` in `gg bro clutch duck rip fire lol sus`, from anyone connected (spectators too), any status -> all sockets get `{t:'react', r, seat: seat|null, by: player}`. No storage write. At most one per 2 s per uid (extra ones are dropped silently). An unknown `r` -> `bad_message`.

## Browser v2
- Renderers keep `mount(host, {send, nameOf}) -> {update(msg), destroy()}`. `send(move)`; `nameOf(seatNumberOrPlayer)`.
- `js/games/fx.js` exports: `reduced() -> bool`; `muted()`, `setMuted(bool)`; `sound(name)` with name in `pick coin run four six out win lose move capture dice card hit` (WebAudio, silent when muted, never throws); `confetti(host)`; `stamp(host, text, tone)` big short-lived slap-on word, tone `good|bad|gold`; `REACTIONS: [{id, label, face}]` for the eight ids; `sticker(id) -> Node` (original inline SVG/CSS art with caption); `avatar(player, size) -> Node` (the person's portrait if the app has one, else coloured initials); `flyReaction(host, id, name)`.
- `js/games/toss.js` exports `mountToss(host, {send, nameOf, choices:[{id,label}]}) -> {update(msg), destroy()}`: shows the coin, heads/tails for the caller, the two choices for the winner, waiting text for the rest, a flip animation; hides itself (`hidden`) when `msg.view.phase` is `play` or `done`, after letting a just-finished flip end.
- CSS: `css/arcade.css` (shared game look: `.games` scoped colour variables `--g-pink --g-sun --g-sky --g-lime --g-grape --g-ink --g-card`, buttons `.g-btn`, cards `.g-card`, fx), `css/arcade-lobby.css`, `css/game-cricket.css`, `css/game-chess.css`, `css/game-ludo.css`, `css/game-uno.css`, `css/game-pen.css`. Light and dark, phone first, 44px targets, motion off under `prefers-reduced-motion`.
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

# Games v3: wickets, UNO call and rounds, rematch, voice server, common voice room (overrides anything above that differs)

Stored tables from before v3 keep working: every new stored field is read with a default, and the data version stays 2.

## Options (Hub `table.new`)
- handcricket `{overs?: 1|2|5|10, wickets?: 1..10}`; defaults `{overs: 2, wickets: 3}`. uno `{stack?: boolean, rounds?: 1|2|3}`; defaults `{stack: false, rounds: 1}`. The other games take no options. An unknown key or value -> `bad_message`. The complete object, defaults filled in, goes to the lobby entry, `/init` and `state.options`.

## handcricket
- `create` takes `wickets`. When it is missing, the old rule holds: the size of the bigger side.
- The batting order goes round again as often as needed. A batter who comes back after being out gets a **new** row in `card.innings[].batting`, so one seat may have several rows, in batting order; a row with `out: true` never changes again. `mvp` counts all rows of a seat.

## Moves out of turn: `anytime`
- Optional engine function `anytime(state, seat, move) -> boolean`: true when `engine.move` would accept this move from this seat although it may not be its turn. It never throws. Table asks it first; such a move is applied, saved and broadcast with its events, but leaves the deadline, the alarm, `misses` and the ranked move count alone. Dropped seats are refused.

## uno
- State view adds: `options: {stack, rounds}`, `called: seat|null`, `exposed: seat|null`, `pending: number`, `round: number` (from 1), `roundWins: [n per seat]`, `lastRound: {winner, round}|null`.
- **Call.** `{say: true}` is an `anytime` move for a seat that is to move and holds exactly 2 cards (sets `called`), or that is `exposed` (clears `exposed`). A seat whose play leaves it with 1 card becomes `exposed` unless it is `called`. `called` is cleared when that play is made, or when the turn passes on.
- **Catch.** `{catch: true}` is an `anytime` move for any other seat still in the game while someone is `exposed`: that seat draws 2, `exposed` becomes null. Events `[{type:'catch', seat: catcher, target, n}]`, and `last` is that event. Log: `{s: target, a: 'draw', n}`.
- `exposed` also ends as soon as anyone makes a normal move (play, draw, pass, timeout). `say` gives `[{type:'say', seat}]`, does not change `last`, and is not logged.
- **Stacking** (`stack: true`): a +2 or +4 adds to `pending` and the turn goes to the next seat, who may play a +2 on a +2, a +4 on either (the "no card of the current colour" rule does not apply then), or `{draw: true}`, which takes all `pending` cards and ends the turn (`last: {type:'draw', seat, n}`). `legal` lists exactly these. A timeout takes the cards. With `stack: false` nothing changes.
- **Rounds.** Emptying the hand wins the round: `roundWins[seat] += 1`. At `rounds` wins the game is over. Otherwise a new round is dealt at once to all seats still in the game: new shuffled deck, 7 cards each, `dir` 1, `pending` 0, the round's winner starts, `round += 1`, `lastRound = {winner, round: <the round just won>}`. Events get `{type:'round', seat, round}` after the play; log `{s, a: 'round'}`. `last` stays the winning play. No `round` event, log entry or `lastRound` for the win that ends the game. A round cannot end on a non-number card, so a final +2 or +4 never happens.
- Record: details add `options` and, with more than one round, `roundWins`; the summary then ends with `, rounds 2-1-0`.
- When the seat facing `pending` leaves the game, the penalty is cancelled.

## Rematch (Table)
- `{t:'rematch'}` from a seat that is still in the finished game (not dropped) toggles nothing: it adds that seat's vote. Anyone else: `not_seated`; not finished: `illegal`. `state.rematch` is the list of seats that voted (`[]` when none).
- It is complete when every remaining seat with an open socket has voted, at least `min` of those votes are from people with an open socket, and team games have both sides. Only those people play. This is also checked when a socket opens or closes. Then the Table asks Hub `POST /rematch {game, private, host, players, options, invited}` (players = the voters in seat order, `team` kept; host = the old host if voting, else the first voter) -> `{ok, id}`. The Hub lists the table as `playing` and calls Table `/init` with `start: true` and `players`, which begins the game at once. `/init` keeps `invited`, to which all players of the old table are added.
- Everyone connected then gets `{t:'rematch', id}`. It happens once only: the id is kept in `data.rematchId`, later votes, and a voter who connects again, only get the same message.

## Voice server: `src/voice-room.js` (used by Table and Hub)
Each person sends one audio track to Cloudflare Realtime SFU and pulls the others from it. The Worker makes every SFU call. Secrets `SFU_APP_ID`, `SFU_APP_SECRET`, `TURN_KEY_ID`, `TURN_KEY_TOKEN` never reach a browser, a log or an error message.

`createVoiceRoom({env, max, sockets, send, maySpeak, startMuted})` -> `{peers(closing), broadcast(closing), handle(ws, user, input), left(ws), kick(uid), silence(uid), owns(t)}`
- `sockets(closing) -> [{ws, user}]` are the open sockets allowed here; `maySpeak(user) -> boolean`, default always true. `env.fetch ?? fetch` makes the HTTP calls. `handle` returns an error code or undefined (maybe a promise).
- All membership is in the socket attachment, so it survives hibernation: `user.voice = {muted, at, live?, pub?: {session, n}, sub?: session}`. After every `await` the attachment is read again before it is written. SFU calls for one session run one after another.
- `{t:'voice', peers:[{uid, pid, label, muted, live?}]}`: `live` is a number that is present only once the person's audio is flowing and changes with every new publication, so listeners know to pull again. Session ids are never sent.

Client -> server (each with a client-made number `rid`, echoed in the answer; failures `{t:'voice.error', rid, code}`):
- `voice.join`, `voice.leave`, `voice.mute {muted}` as before, no rid. Joining with `startMuted` begins muted. Unmuting when `maySpeak` is false -> `error voice_muted`.
- `voice.ice {rid}` -> `{t:'voice.ice', rid, sfu: boolean, iceServers}`. Without the SFU secrets: `sfu: false` and only Cloudflare STUN. With SFU but no TURN key, or TURN failing: STUN only. TTL 6 hours.
- `voice.publish {rid, sdp, mid}` -> new session, `tracks/new` local track `mic` -> `{t:'voice.published', rid, sdp}`. Refused with `voice_muted` when `maySpeak` is false.
- `voice.ready {rid}` after the publisher's connection is up -> sets `live` and broadcasts -> `{t:'voice.done', rid}`.
- `voice.pull {rid, uids:[1..30], fresh: boolean}` -> tracks of people in **this** room who are `live`, into the caller's own receiving session (`fresh` makes a new one) -> `{t:'voice.offer', rid, sdp, tracks:[{uid, live, mid}|{uid, code}]}`. `sdp` is null when no track could be pulled.
- `voice.answer {rid, sdp}` -> `renegotiate` -> `{t:'voice.done', rid}`.
- `voice.close {rid, mids:[string]}` -> force-closes tracks in the caller's own receiving session -> `voice.done`.
- `voice.signal` still works when the SFU is not configured (direct calls, `js/voice.js`).
- Codes: `not_in_voice`, `voice_muted`, `voice_off` (no SFU), `gone` (session dead: start over), `busy` (temporary: retry), `bad_message`.
- `voice.publish`, `voice.answer` and `voice.signal` messages may be up to 65536 characters; everything else keeps 4096.
- When a person leaves, closes, is kicked or is silenced, their published track is force-closed on the SFU (best effort).

SFU API: base `https://rtc.live.cloudflare.com/v1/apps/<SFU_APP_ID>`, `Authorization: Bearer <SFU_APP_SECRET>`. `POST /sessions/new` (no body) -> `{sessionId}`. `POST /sessions/<id>/tracks/new` with `{sessionDescription:{type:'offer',sdp}, tracks:[{location:'local', mid, trackName:'mic'}]}` or `{tracks:[{location:'remote', sessionId, trackName:'mic'}]}` -> `{sessionDescription, tracks:[{mid, trackName, sessionId, errorCode?}], requiresImmediateRenegotiation}`. `PUT .../renegotiate {sessionDescription:{type:'answer',sdp}}`. `PUT .../tracks/close {tracks:[{mid}], force:true}`. HTTP 200 may hold failed tracks. HTTP 410, or 4xx `session_error`, means `gone`; 425, 429 and 5xx mean `busy`. TURN: `POST https://rtc.live.cloudflare.com/v1/turn/keys/<TURN_KEY_ID>/credentials/generate-ice-servers` with `{ttl}` -> `{iceServers:[...]}`.

## Common voice room (Hub)
- The same module with `max` 30, `startMuted`, and `maySpeak` false while the person has a chat mute. `hello` adds `voice: {on: boolean, peers}`; `on` is false without the SFU secrets, and then `voice.join` -> `error voice_off`.
- Admin only: `{t:'voice.kick', uid}` removes someone (they get `{t:'voice.kicked'}`), `{t:'voice.silence', uid}` mutes them and drops their track (they get `{t:'voice.silenced'}`). An admin's chat `mute` with minutes > 0 also silences. Others get `error not_admin`.
- Nothing about voice is written to storage.

## Browser v3
- `js/voice-sfu.js`: `createVoiceSfu({send, uid, onChange, ice, startMuted})` with the interface of `createVoice` plus `setVolume(uid, 0..1)`, `canSetVolume`, `devices()` -> `[{id, label}]`, `setDevice(id)`, `device`, `setHold(bool)`, `hold`, `press(bool)`, `quality` (`'good'|'weak'|'lost'|null`). `ice` is the answer to `voice.ice`. With `startMuted` the microphone is asked for only at the first unmute.
- `js/voice.js` also exports `openVoice(options)`: the same interface, which asks `voice.ice` on join and then uses the SFU version or the direct one.
- `js/games/shell.js`: `enterFullscreen()`, `leaveFullscreen()`, `toggleFullscreen()`, `canFullscreen`, `onFullscreen(fn) -> off`, `keepAwake(bool)`, `openSheet({title, content, onClose}) -> {close, node}`, `closeSheets()`.
- Board renderers: `mount(host, {send, nameOf, ui})`. `ui = {sheet(name, {icon, label, content}) , badge(name, text)}`: `sheet` adds (or updates) a button in the table's top bar that opens `content` in a bottom sheet; `content` is a node the renderer keeps updating. The history replay calls renderers without `ui`, so every use is optional.
- The board host `.gm-play` is a size container (`container: play / size`) with a definite height. A board must fit it with `cqw`/`cqh`/`cqmin` at 320x420 CSS px and up, without scrolling.
- `js/games/fx.js` adds: `moment(host, text, {level: 'small'|'medium'|'huge', tone})`, `buzz(pattern)`, `duck(bool)`, `crowd(level 0..1)` and `heartbeat(bool)` (both stop on mute, on hidden pages and with `quiet()`), `quiet()`, `versus(host, sides, line)`, `podium({title, places, awards})`, `shake(host, strength)`, `burst(host, {x, y, kind, count})`. `stamp`, `confetti` and `sound` keep working.

# Rooms, presence, watchers, voice invites (overrides anything above that differs)

## Closing idle waiting tables (Table)
- A `waiting` table closes after 2 minutes with no seated player connected (zero seated counts), or after 10 minutes with fewer than 2 seated players, connected or not. Each clock restarts when its condition stops being true. Watchers do not count. Playing and finished tables are unchanged.
- Uses the object's one alarm; new stored fields are read with a default.
- Closing: every socket gets `{t:'error', code:'closed'}` and is closed, the Hub gets `/table-update` with `status: 'finished'` (forgets it, no result), storage is deleted.

## Watchers (Table)
- State adds `watchers: [{pid,label}]`: connected, not seated, one per uid. `spectators` stays as the count.

## Voice invites (Hub WebSocket)
- `{t:'voice.invite', pid, table?}`. Without `table`: an invite to the common voice room; the sender must be in it (`not_in_voice`). With `table`: an invite to that game's voice; the sender must be seated or its host (`not_seated`), and the guest is let into a private table exactly as by `invite`, but gets no game-invite message.
- `{t:'voice.bring', table}`: the table invite for every person now in the common voice room except the sender; the sender must be seated or host.
- The target's sockets get `{t:'voice.invite', from:{uid,pid,label}, table: <lobby entry>|null}`. Nothing is stored for the toast, so only people online get it.
- The sender gets `{t:'voice.invited', n}` (people the invite reached).
- One invite per sender and target per 30 s, one `voice.bring` per sender per 60 s -> `slow_down`. Unknown table, bad pid or own pid -> `bad_message`.

# Listen together (YouTube)

Server: `src/music.js`, used by Hub. Browser: `js/music.js`, `css/music.css`. Secret: `YOUTUBE_API_KEY`.
Everyone plays the video in YouTube's own visible player; the Hub only keeps the position. No audio is fetched or relayed.

State, sent to every listener whenever it changes (and to a socket right after `music.join`):
`{t:'music', listeners:number, current:Track|null, at:number, pos:number, playing:boolean, queue:[Item]}`
- `Track` = `{id, title, channel, duration (seconds), thumb, by}` with `id` the 11-character video id and `by` the pid (or label) who added it. `Item` = `Track` plus `key` (integer, unique in the queue).
- `pos` is the position in seconds at server time `at` (ms). While `playing`, position now = `pos + (serverNow - at) / 1000`.
- `hello` carries `music: {on: boolean, listeners}`; `on` is false without the secret, and every music message then gets `error music_off`.

From the browser:
- `{t:'music.time', t0}` -> `{t:'music.time', t0, at}` (clock offset; no join needed)
- `{t:'music.join'}`, `{t:'music.leave'}`
- `{t:'music.search', q}` (1-100 characters) -> `{t:'music.results', q, results:[Track without by]}`
- `{t:'music.add', id}` or `{t:'music.add', url}` (youtube.com/watch, youtu.be, music.youtube.com, /shorts/). Starts at once when nothing is playing.
- `{t:'music.play'}`, `{t:'music.pause'}`, `{t:'music.seek', pos}`, `{t:'music.skip', id}` (`id` = the current video, so two taps skip once), `{t:'music.remove', key}`
- `{t:'music.ended', id}` (accepted only when the server position is within 5 s of the end)
- `{t:'music.blocked', id}`: the player refused this video. Skipped for all once at least half the listeners report it.
- `{t:'music.clear'}` (admin): stop and empty the queue.

Rules: everything except `music.time/join/leave` needs a joined socket (`not_listening`). Chat-muted people may listen but not search, add or control (`muted`). Queue holds 30 (`queue_full`). A person may search 6 times and add 40 times a minute (`rate_limited`). Errors: `{t:'error', code, re}` with codes `music_off, not_listening, muted, not_admin, queue_full, rate_limited, not_playable, no_quota, busy, bad_message`.
`not_playable`: not embeddable, not public, blocked in India, live, or a bad link. `no_quota`: today's searches are used up (pasting a link still works).

Search: `search.list` with `part=snippet&type=video&videoEmbeddable=true&videoSyndicated=true&videoCategoryId=10&safeSearch=none&regionCode=IN&maxResults=15`, then `videos.list` `part=snippet,contentDetails,status` to drop anything `not_playable`. YouTube allows about 100 searches a day, so results are cached 7 days by lower-cased query. `add` checks with `videos.list` only, without the category limit.
State and cache live in Hub SQLite so they survive hibernation. The queue advances by duration whenever it is next touched.

# Near You (emergency contacts)

Someone whose phone is dead signs in on a borrowed phone with their school email and a separate help password, and gets people to call. One batch only. Numbers are personal data of minors: they never appear in logs, errors or fixtures.

Server: `src/near.js` (class `Near`, one object named `near`, binding `NEAR`) and `src/near-rank.js`. Secrets on the Worker: `NEAR_KEY` (base64, at least 32 bytes), optional `NEAR_MAIL_URL` and `NEAR_MAIL_KEY`. Without a valid `NEAR_KEY` every call answers 501 `not_configured`, except `/roster`, `/forget`, `/block` and `/end`. Never change `NEAR_KEY`: saved profiles become unreadable, and everyone has to set up again. Nothing here reads photo storage.

## Object calls (`POST https://near/<path>`, JSON in, JSON out)
Success is `{ok:true, ...}`; failure is `{ok:false, error}` with the status shown. `regno` is always a string of 4-6 digits.
- `/roster {people:[{regno, pid, name, close:{<regno>: weight}}]}` replaces the member list -> `{people: n}`. Empty or malformed list -> 400 `bad_roster` and nothing changes. Someone missing from a later list keeps their saved profile, but cannot save, log in or appear until listed again.
- `/me {regno}` -> `{member, blocked, profile: Profile|null, people:[{regno, name, weight}]}`. `people` is every other member, closest first then by name; empty for a non-member. `Profile` = `{phone, parentPhone, parentOk, instagram, places, trusted, lastUsed: ms|null}`; never the password.
- `/save {regno, email, profile}` with `{phone, parentPhone, parentOk, instagram, places:[{label, pin, area, lat, lon}], trusted:[regno], password?}` -> `{}`. Without `password` the old one stays.
  Errors: 403 `not_member`, 403 `blocked`; 400 `bad_phone`, `phone_needed` (own or parent), `parent_ok_needed` (parent number without `parentOk:true`), `bad_instagram`, `place_needed`, `bad_place`, `bad_trusted`, `password_needed` (first save), `weak_password` with `why: short|common|personal`.
- `/forget {regno}` deletes the profile, its password and open sessions -> `{}`.
- `/block {regno, blocked}`: `true` does what `/forget` does and refuses later saves; `false` allows them again -> `{}`.
- `/login {who, password, ip}` -> `{token, until: ms, name, parentPhone, usesLeft}`. `who` is `rkmv<regno>@gmail.com` or the bare reg number, any case, spaces trimmed.
  401 `wrong_login` (same for unknown people, people with no profile, unlisted, blocked), 429 `wait` with `retry` (seconds), 429 `daily_limit` (only after a correct password).
- `/near {token, lat, lon}` -> `{people: [Contact], looksLeft}`. 401 `session_over`, 400 `bad_location`, 429 `no_looks_left`.
  `Contact` = `{name, area, distance, trusted, phone, parentPhone, instagram}`; missing values are `''`. No reg number, PIN code or coordinates.
- `/end {token}` -> `{}` always.

## Rules
- Phones: Indian mobiles. Spaces, dashes, `+91` and a leading `0` are accepted; stored and returned as `91XXXXXXXXXX` (first digit after 91 is 6-9).
- Instagram: optional `@`, then 1-30 of `A-Za-z0-9._`; returned without `@`.
- Places: 1 or 2. `label` is `Home`, `Hostel` or `Other`; `pin` 6 digits not starting with 0; `area` 1-60 characters of letters, marks, digits, space and `.,'()&/-`; coordinates inside India (lat 6-38, lon 68-98), rounded to 2 decimals before storing.
- Trusted: at most 5 different members, not oneself.
- Password: 10-100 characters after trimming. `personal` when it holds the reg number, a part of the name with 4+ letters (any case), or the digits of the own or parent's number. `common` for one repeated character, runs like 1234567890 or abcdefghij, or a well-known base (password, qwerty, iloveyou, welcome, admin, narendrapur, ramakrishna, smriti, mission) followed only by digits or symbols.
- Stored: PBKDF2-SHA256, 100,000 rounds, 16 random bytes of salt, over HMAC(pepper, password). The rest of the profile, with the email, is one AES-256-GCM blob with a fresh IV and the reg number as additional data. The encryption key, pepper and address key come from `NEAR_KEY` by HKDF with different labels.
- Unknown people cost the same hash work as known ones.
- Wrong tries per `who`: after the 5th, wait 60 s, then double for each further wrong try up to 900 s. A try made while waiting is refused unchecked and does not lengthen the wait. A correct login clears the count; so does a day without wrong tries. Tries are counted before the hash is awaited, so parallel requests cannot get extra guesses. Saving a new password while signed in also clears the count.
- Wrong tries per address: 20 in an hour, then `wait`. One address gets 8 a day for the same `who`; after that it is refused without adding to that person's count, so it cannot keep them locked out. IPv6 counts by /64. Only a keyed hash of the address is stored.
- A login lasts 10 minutes. 3 logins in any 24 hours. 2 `/near` calls per login. Only a hash of the token is stored.
- `/near` returns at most 10 people: trusted ones first (by distance), then the rest by distance step, closeness, name. A person with two places counts by the nearer one, and `area` is that place.
- One person's logins show at most 20 new people in 24 hours and 40 in 7 days, trusted ones not counted. After that `/near` picks from trusted and already seen people. Deleting and saving again does not reset this.
- Distance text by kilometres: under 2 `under 2 km`, under 4 `about 3 km`, under 7.5 `about 5 km`, under 15 `about 10 km`, under 27 `about 20 km`, under 50 `about 35 km`, otherwise `50+ km`. The caller's position is rounded to 2 decimals and never stored.
- After each correct login the owner gets a mail: `POST NEAR_MAIL_URL {key, to, when}` through `ctx.waitUntil`. Failure or missing settings never affect the login. A correct password over the daily limit also sends one, at most once a day, and counts for `lastUsed`.
- Expired sessions, old counts and old uses are deleted as calls come in.

## Pages routes
Body limit 8 KB (admin 1 MB); all answers `no-store`; object errors pass through with their status. Without the `NEAR` binding: 501 `not_configured`. Broken JSON: 400 `bad_request`. An unexpected failure: 502 `unavailable`, with no detail.
- `GET|PUT|DELETE /api/near/me`: `requireApproved`; the reg number and email come only from the verified token. No reg number -> 403 `not_member`. PUT's body is the profile.
- `POST /api/near/help {step:'login', who, password}`, `{step:'near', token, lat, lon}`, `{step:'end', token}`: public. `ip` comes only from `CF-Connecting-IP`.
- `POST /api/admin/near {action:'roster', people}` or `{action:'block', regno, blocked}`: `requireAdmin`.

## Browser
- `js/near-text.js` (pure): `callLink(phone)` -> `tel:+91...`; `mapLink(lat, lon)` -> `https://www.google.com/maps/search/?api=1&query=<lat>%2C<lon>`; `helpMessage(name, spot|null)`; `whatsappLink(phone, text)` -> `https://wa.me/<phone>?text=<encoded>`; `roundSpot({lat, lon})` -> 2 decimals; `localPhone(phone)` -> `98765 43210` style.
- `js/areas.js`: `areasForPin(pin)` -> `[{area, district, pin, lat, lon}]`; `findAreas(text)` -> up to 8 of the same, West Bengal only, names starting with the text first. Data: `js/areas/<first two PIN digits>.json` = `{pin: [[area, district, lat, lon], ...]}`. Unknown PIN -> `[]`; a failed download rejects.
- `js/near-roster.js` (pure): `nearRoster(people, edges, batch)` -> the `/roster` list: students of that batch with a reg number; `close` holds each one's 40 strongest edges inside the list.
- Exact coordinates stay in the page, only for the WhatsApp message. The help page writes nothing to storage.
