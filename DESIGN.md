# Games look and feel

The games (hand cricket, UNO, ludo, pen fight, chess) share one look. The rules below are what the code does now. The protocol and the game rules are in [`gallery/live/CONTRACT.md`](gallery/live/CONTRACT.md).

## Colour

- The games use their own palette, scoped under `.games` in `gallery/css/arcade.css`: `--g-pink`, `--g-sun`, `--g-sky`, `--g-lime`, `--g-grape`, `--g-ink` and `--g-card`.
- The palette follows the system theme unless the page sets `data-theme`. Dark values lift the pink and grape and darken the ink.
- The ludo board and the UNO cards keep the same bright colours in both themes (`game-ludo.css`, `game-uno.css`).
- The lobby and table use the `--lb-*` tokens in `arcade-lobby.css`, which take their colours from the `--g-*` palette.

## Colour is never the only sign

- Each ludo token has a shape, a number and a text outcome. Its button has an `aria-label` with the number and what it will do.
- UNO cards and buttons have accessible names such as "Play ..." or "cannot be played now". The colour picker has a labelled group.
- Cricket and pen fight name the sides in text as well as colour (team 0 pink and team 1 sky; seat 0 red and seat 1 blue, with the player's name on the plate).

## Moments

A moment is a short word on the board (`moment()` in `fx.js`). Only one shows at a time, and at most one waiting moment is kept per level.

| Level | Size | When it is used |
|---|---|---|
| `small` | chip | A small point, such as a single run, a check, a pen on the edge or a ludo turn with no move. |
| `medium` | stamp | A notable event: a four or six, a wicket or a duck, a draw penalty, UNO!, checkmate, a token sent home. |
| `huge` | full takeover | The biggest event of a game: a hundred, a hat-trick or the finale in cricket, a winner, a knock-off or a double drop in pen fight, eight or more cards taken in UNO. |

- A huge moment replaces a chip on the screen. A chip never replaces a huge one.
- A moment is removed when its board leaves the page, so nothing waits behind a gone board.
- With reduced motion the moment keeps its timing and fades in and out, with no scaling, rotation, confetti, shake or burst.

## Board size

- The board sits in `.gm-play`, which is a size container (`container: play / size`).
- A board sizes itself with `cqw`, `cqh` and `cqmin` and must not scroll. The contract asks for this at 320x420 CSS px and up.
- The default phone checks in `gallery/live/dev/phones.py` use 360x640, 390x844 and 412x915, so 320x420 is not in the default run. Pass `--size 320x420` to check it.
- Each game's CSS file adds `@container play (max-height ...)` steps for short screens.

## Sheets, full screen and screen on

- The lobby and table run full screen where the browser allows it. Entering full screen only happens inside a tap, and a browser that refuses is ignored.
- The screen stays awake while a game at the table is running (`keepAwake`).
- Secondary panels (custom match settings, and each table's own panels such as the chess moves) open in a bottom sheet (`openSheet` in `shell.js`). A sheet closes with its close button, with Escape, with a tap on the backdrop, or by dragging the handle down more than 60 px. Focus returns to what opened it.
- The game CSS uses 44 px as the touch target size.

## Motion

- Confetti, bursts, screen shake and moment motion check `reduced()` (`prefers-reduced-motion: reduce`) and are skipped. Each game CSS file has a reduced-motion block.

## Sound

- Sound is on by default and off with the mute button, which is stored as `games-muted` on the device.
- Mute stops every sound, including the crowd and heartbeat beds.
- The crowd and heartbeat beds also stop when the page is hidden, and `quiet()` stops them at once.
- While someone talks in voice, the game sound drops to a quarter (`duck`).

## Vibration

- Patterns: a tap is 12 ms, a turn is 40, 60, 40 ms, a good result is 25, 40, 60 ms, a bad result is 120 ms, and a huge moment is 60, 40, 60, 40, 200 ms. Pen fight vibrates for the strength of its flick.
- No vibration when muted, with reduced motion, or before the first tap (browsers refuse it then).

## Per game

- **Hand cricket:** a school corridor with a chalk scoreboard and a tiled floor. Both hands face each other, a 1-2-3 reveal, six numbers under the thumb. Overs and wickets are chosen in the lobby.
- **UNO:** a felt table. The others sit round the top, the piles are in the middle, your hand is at the bottom in overlapping cards. Card art is CSS only.
- **Ludo:** a board with the players at the corners, a die that tumbles over the board, and tokens that hop. Each seat has its own colour, token shape and token number.
- **Pen fight:** two pens on a school desk. The server simulates each flick, and the page draws and replays it.
- **Chess:** wood, paper and soft shadows. Drag a piece or tap it and then a marked square.
- **Toss:** the coin toss shown before hand cricket and chess (call, flip, choose).

## Result picture

- A finished match can be shared as a 1080x1350 PNG (`share-card.js`). It holds only text and drawn shapes. No site photos or avatars are loaded.

## Lobby cards and captions

- Only the chosen game card moves (`lobby-art.css`): once when it is chosen, then very gently. With reduced motion it stays still.
- The result panel has one funny line (`captions.js`). It is picked from the table id, so it never changes on a redraw. After a resignation or a timeout it is always neutral.

## Voice in the games

- Voice is on the table and in the common room. The common room has a card, its controls and a small bar that stays on screen while you are in.
- Voice was tried between two desktop browsers through the real Cloudflare service, but not yet on real phones. The automated tests use a fake Cloudflare.
