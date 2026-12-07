"""
capture_how_to_images.py

Screenshots for docs/how_to_solve.md: for every example in docs/examples/examples.json, open the live app on the armory book, put the
board in the example's position (the marks a player has after pressing Hint and marking what it says, hint by hint), press Hint twice (the first press only says where to look), and save
the board together with the hint's panel to docs/images/<rule>.png.

Needs Playwright and the repo served over HTTP (npm run serve, port 8766). Once, a venv in the repo (gitignored):

    python3 -m venv .venv && .venv/bin/pip install -r tools/requirements.txt && .venv/bin/playwright install chromium

then

    .venv/bin/python tools/capture_how_to_images.py [base_url] [rule ...]

With rule names, only those images are redone.
"""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent

# the app's own look, light theme, and the hint panel moved from the bottom of the window to just under the board
PANEL_CSS = """
#toast.hint { position: static !important; transform: none !important; margin: 10px auto 0 !important; cursor: default; }
"""


def capture(page, base, ex, out_path):
    page.goto(f"{base}/index.html?book=armory&puzzle={ex['puzzle']}")
    page.wait_for_load_state("networkidle")
    # the save for this puzzle, in the app's own format (cells, segments, automatic dots), under the key the app computes
    key = page.evaluate(
        """async (n) => {
            const { parseCsv, compile, puzzleHash } = await import('./js/logic.js');
            const text = await (await fetch('data/armory.csv')).text();
            return 'yj_save_' + puzzleHash(compile(parseCsv(text)[n - 1]));
        }""",
        ex["puzzle"],
    )
    save = {"c": ex["cells"], "e": ex["edges"], "a": "0" * len(ex["cells"])}
    page.evaluate(
        """([key, save]) => {
            localStorage.setItem(key, JSON.stringify(save));
            localStorage.setItem('yj_dark', '0');
            localStorage.setItem('yj_autoRotate', '0');
            localStorage.setItem('yj_autoDots', '0');
            localStorage.setItem('yj_seenHelp', '1');
            localStorage.setItem('yj_labels', '1');
        }""",
        [key, save],
    )
    page.reload()
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(200)
    page.click("#hint-btn")
    # the step is worked out in a worker; the first press only says where to look, the second shows the step
    page.wait_for_selector("#toast.hint:not(.busy) .hint-meta", timeout=60000)
    page.click("#hint-btn")
    page.wait_for_function("!document.querySelector('#toast').textContent.includes('Press Hint again to see the step')", timeout=10000)
    # the panel's "Relies on" line is added when a second task is done: wait until it stops changing
    last, same = None, 0
    while same < 5:
        page.wait_for_timeout(200)
        now = page.inner_html("#toast")
        last, same = now, same + 1 if now == last else 0
    meta = page.inner_text("#toast .hint-meta")
    # the panel names the rule as a player knows it (js/explain.js ruleName), not by its id
    expected = page.evaluate(
        """async (e) => `${(await import('./js/explain.js')).ruleName(e.rule)} · ${e.tier}`""", ex
    )
    text = page.inner_text("#toast")
    box = page.evaluate(
        """() => {
            const b = document.getElementById('board').getBoundingClientRect(), t = document.getElementById('toast').getBoundingClientRect();
            return { x: Math.min(b.left, t.left) - 8, y: b.top - 8, w: Math.max(b.right, t.right) - Math.min(b.left, t.left) + 16, h: t.bottom - b.top + 16 };
        }"""
    )
    page.screenshot(path=str(out_path), clip={"x": max(box["x"], 0), "y": max(box["y"], 0), "width": box["w"], "height": box["h"]})
    # what is pictured must be the step the page quotes
    return meta, meta == expected and ex["text"] in text


def main():
    args = sys.argv[1:]
    base = args[0] if args and args[0].startswith("http") else "http://localhost:8766"
    only = [a for a in args if not a.startswith("http")]
    examples = json.loads((ROOT / "docs/examples/examples.json").read_text())
    out_dir = ROOT / "docs/images"
    out_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 640, "height": 1300}, device_scale_factor=2)
        page.add_init_script(
            "document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = "
            + json.dumps(PANEL_CSS)
            + "; document.head.appendChild(s); });"
        )
        wrong = []
        for ex in examples:
            if only and ex["rule"] not in only:
                continue
            page.goto(base + "/index.html")
            shown, ok = capture(page, base, ex, out_dir / f"{ex['rule']}.png")
            flag = "" if ok else "   <-- the hint shows something else"
            if not ok:
                wrong.append(ex["rule"])
            print(f"{ex['rule']}: {shown}{flag}", flush=True)
        browser.close()
    if wrong:
        sys.exit(f"the hint shows something else for: {' '.join(wrong)}")


if __name__ == "__main__":
    main()
