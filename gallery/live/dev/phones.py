"""Opens a game on phone-sized screens against dev/server.mjs, takes pictures and checks that nothing scrolls.

  node gallery/live/dev/server.mjs            (in another terminal)
  python gallery/live/dev/phones.py uno 4 --out <folder> [--options '{"stack":true}'] [--moves 12] [--dark] [--size 360x640]

Needs `pip install playwright`. Prints one line per check and ends with an error code when one fails.
"""
import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import Error, sync_playwright

SIZES = ["360x640", "390x844", "412x915"]
USERS = ["ua", "ub", "uc", "ud", "ue", "uf", "ug", "uh"]
FIT = """() => {
  const d = document.scrollingElement;
  const small = [...document.querySelectorAll('.games button, .games a')].filter((b) => {
    const r = b.getBoundingClientRect();
    return r.width && r.height && (r.width < 43.5 || r.height < 43.5) && getComputedStyle(b).visibility !== 'hidden';
  }).map((b) => `${b.className || b.tagName} ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`);
  const host = document.querySelector('.gm-play');
  return { tall: d.scrollHeight - innerHeight, wide: d.scrollWidth - innerWidth,
    board: host ? [host.scrollHeight - host.clientHeight, host.scrollWidth - host.clientWidth] : [0, 0], small: [...new Set(small)].slice(0, 8) };
}"""
# One automatic move for whoever is to move, through the page's own table socket.
MOVE = """async () => {
  const s = window.__state;
  if (!s || s.status !== 'playing' || s.you == null || !s.turn.includes(s.you)) return false;
  const legal = s.game === 'penfight' ? [{ angle: Math.random() * 6 - 3, power: 0.3, offset: 0 }] : s.legal;
  const best = s.game === 'uno' ? (legal.find((m) => m.play !== undefined) || legal[0]) : legal[Math.floor(Math.random() * legal.length)];
  window.__socket.send(JSON.stringify({ t: 'move', move: best }));
  return true;
}"""
SPY = """(() => {
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    constructor(url, p) {
      super(url, p);
      if (!url.includes('/table/')) return;
      window.__socket = this;
      const wrap = (fn) => (e) => { try { const m = JSON.parse(e.data); if (m.t === 'state') window.__state = m; } catch {} fn(e); };
      let inner = null;
      Object.defineProperty(this, 'onmessage', { get: () => inner, set: (fn) => { inner = fn && wrap(fn); } });
    }
  };
})();"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("game")
    ap.add_argument("players", type=int)
    ap.add_argument("--out", required=True)
    ap.add_argument("--options")
    ap.add_argument("--moves", type=int, default=8)
    ap.add_argument("--dark", action="store_true")
    ap.add_argument("--size", action="append")
    ap.add_argument("--port", type=int, default=8790)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    sizes = args.size or SIZES
    failed = []

    def check(page, name):
        fit = page.evaluate(FIT)
        bad = fit["tall"] > 1 or fit["wide"] > 1 or max(fit["board"]) > 1
        print(("FAIL" if bad else "ok  "), name, json.dumps(fit))
        if bad:
            failed.append(name)
        page.screenshot(path=str(out / f"{name}.png"))

    with sync_playwright() as p:
        try:
            browser = p.chromium.launch()
        except Error:  # Playwright's own browser is not downloaded: use the installed Chrome
            browser = p.chromium.launch(channel="chrome")
        pages = []
        for i, uid in enumerate(USERS[: args.players]):
            w, h = map(int, sizes[i % len(sizes)].split("x"))
            ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                      color_scheme="dark" if args.dark else "light")
            page = ctx.new_page()
            page.set_default_timeout(10000)
            page.on("pageerror", lambda e, uid=uid: (print("PAGE ERROR", uid, e), failed.append("pageerror")))
            page.goto(f"http://localhost:{args.port}/?as={uid}#/games")
            page.evaluate(SPY)
            page.evaluate("""async () => {
              const { hub } = await import('/js/live.js');
              for (let i = 0; i < 100 && !hub.state?.me; i++) await new Promise((done) => setTimeout(done, 100));
              if (!hub.state?.me) throw new Error('the hub did not answer');
            }""")
            pages.append(page)
        tag = args.game + ("-dark" if args.dark else "")
        check(pages[0], f"{tag}-lobby")
        table = pages[0].evaluate("""async ([game, seats, options]) => {
          const { hub } = await import('/js/live.js');
          return new Promise((done) => { hub.on('table.new', (m) => done(m.id)); hub.on('error', (m) => done('error ' + m.code));
            setTimeout(() => done('error no answer'), 5000);
            hub.send({ t: 'table.new', game, seats, private: false, ...(options ? { options } : {}) }); });
        }""", [args.game, args.players, json.loads(args.options) if args.options else None])
        if table.startswith("error"):
            sys.exit(f"table: {table}")
        for i, page in enumerate(pages):
            page.evaluate("(id) => { location.hash = '#/games/' + id; }", table)
            page.wait_for_function("() => window.__state")
            if i == 0:
                page.wait_for_timeout(300)
                check(page, f"{tag}-waiting")
            else:
                page.evaluate("() => window.__socket.send(JSON.stringify({ t: 'sit' }))")
                page.wait_for_timeout(100)
        pages[0].wait_for_function("() => window.__state?.status === 'playing'", timeout=5000)
        pages[0].wait_for_timeout(900)
        for i, page in enumerate(pages[: len(sizes)]):
            check(page, f"{tag}-start-{sizes[i % len(sizes)]}")
        for _ in range(args.moves):
            for page in pages:
                page.evaluate(MOVE)
            pages[0].wait_for_timeout(350)
        pages[0].wait_for_timeout(1500)
        for i, page in enumerate(pages[: len(sizes)]):
            check(page, f"{tag}-later-{sizes[i % len(sizes)]}")
        if pages[0].evaluate("() => window.__state.status") == "playing":
            for page in pages[1:]:
                page.evaluate("() => window.__socket.send(JSON.stringify({ t: 'resign' }))")
                page.wait_for_timeout(80)
        pages[0].wait_for_timeout(2500)
        for i, page in enumerate(pages[:2]):
            check(page, f"{tag}-end-{sizes[i % len(sizes)]}")
        browser.close()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
