---
name: coupang-wing-dom-crawler
description: Log in to Coupang Wing and collect Rocket Growth 입고관리 rows/details from rendered DOM only. Use when the user asks to test Coupang Wing login, crawl 로켓그로스 to 입고관리, collect inbound IDs/details, preserve access paths for a reusable skill, or avoid Coupang internal data APIs while reading visible page data.
---

# Coupang Wing DOM Crawler

## Core Rules

- Never use the user's default Chrome profile. Launch a temporary Chrome profile for this workflow.
- Never store credentials in files, logs, scripts, or browser password managers. Use credentials only in the live login form when explicitly provided or ask the user to log in manually.
- Do not submit a password change. If Coupang shows the password-change guide after login, navigate the same tab to `https://wing.coupang.com/`.
- Read rendered DOM text and visible links only. Do not call `/tenants/rfm-inbound/data/...` or other hidden Coupang data endpoints directly.
- Record route, page transitions, list rows, detail URLs, and detail text in output files.
- If CAPTCHA, bot challenge, or Access Denied appears, read `references/captcha-and-bot-detection.md` before continuing.

## Launch Browser

Resolve script paths relative to this `SKILL.md` directory. Start the temporary Chrome profile:

```bash
SKILL_DIR=/absolute/path/to/skills/coupang-wing-dom-crawler
RESET_PROFILE=1 CDP_PORT=9333 "$SKILL_DIR/scripts/launch_temp_chrome.sh" https://wing.coupang.com/
```

Verify the local debugging target is the temporary Coupang tab:

```bash
curl -s http://127.0.0.1:9333/json/list
```

The target should show `xauth.coupang.com` login or `wing.coupang.com`. If a tool attaches to a Chrome window titled with the user's normal profile, stop using that tool for this workflow.

## Login Flow

1. Open `https://wing.coupang.com/` in the temporary Chrome profile.
2. Log in with the user's explicitly provided credentials, or ask the user to complete login in that temporary Chrome window.
3. If the page becomes `configuration/account/change-password/guide`, navigate the same tab to `https://wing.coupang.com/`.
4. Confirm the Wing home page is loaded and the account is logged in.
5. Navigate to `https://wing.coupang.com/tenants/rfm-inbound/inbound/list`.

Known UI path:

- `로켓그로스` -> `입고관리`
- List URL: `https://wing.coupang.com/tenants/rfm-inbound/inbound/list`
- Detail links visible on rows: `https://wing.coupang.com/tenants/rfm-inbound/lightning/summary?id={inboundId}`

## Crawl

Run the bundled crawler after login. It connects only to the local temporary Chrome page and reads rendered DOM text plus visible `상세보기` links.

Preferred fast mode: switch the rendered list to `50개씩보기`, collect 50 visible detail links, and read details in 5 temporary tabs at a time:

```bash
SKILL_DIR=/absolute/path/to/skills/coupang-wing-dom-crawler
OUT_DIR=/absolute/output/coupang_dom_crawl PAGES=1 PAGE_SIZE=50 DETAIL_CONCURRENCY=5 CDP_PORT=9333 node "$SKILL_DIR/scripts/coupang_dom_crawl_cdp.js"
```

Conservative mode: keep the default `10개씩보기` and read one detail page at a time:

```bash
SKILL_DIR=/absolute/path/to/skills/coupang-wing-dom-crawler
OUT_DIR=/absolute/output/coupang_dom_crawl PAGES=1-5 CDP_PORT=9333 node "$SKILL_DIR/scripts/coupang_dom_crawl_cdp.js"
```

If `node` is not on PATH, use the bundled Node path from `codex_app.load_workspace_dependencies`.

Environment options:

- `PAGES`: list-page numbers to collect, such as `1`, `1-3`, or `1,3`.
- `PAGE_SIZE`: rendered page size. Use `50` for the fast mode.
- `DETAIL_CONCURRENCY`: number of detail tabs to read in parallel. Use `5` by default; avoid higher values unless the user asks.
- `OUT_DIR`: output folder.
- `CDP_PORT`: local temporary Chrome debugging port.

Outputs:

- `list_rows.jsonl`: one JSON object per visible list row.
- `detail_pages.jsonl`: one JSON object per visible detail page.
- `navigation_log.jsonl`: route and page transition log.
- `crawl_state.json`: captured page counts and next action.

The crawler is resumable: existing inbound IDs in the output directory are skipped.

## Validate

Validate before reporting completion:

```bash
python3 - <<'PY'
import json, pathlib, collections
base = pathlib.Path("/absolute/output/coupang_dom_crawl")
for name in ["list_rows.jsonl", "detail_pages.jsonl", "navigation_log.jsonl"]:
    rows = [json.loads(line) for line in (base / name).read_text().splitlines() if line.strip()]
    print(name, len(rows), "valid")
for name in ["list_rows.jsonl", "detail_pages.jsonl"]:
    rows = [json.loads(line) for line in (base / name).read_text().splitlines() if line.strip()]
    ids = [row.get("inboundId") for row in rows]
    dups = [key for key, count in collections.Counter(ids).items() if count > 1]
    print(name, "duplicates", len(dups), "page_counts", dict(sorted(collections.Counter(row.get("page") for row in rows).items())))
PY
```

Report the file paths, row/detail counts, duplicate status, and whether all requested pages were captured.

## Shutdown

After collection, close only the temporary Coupang Chrome profile and clear any clipboard content used during login:

```bash
for pid in $(pgrep -f 'Google Chrome.*--user-data-dir=/tmp/coupang-wing-cdp-profile' || true); do kill "$pid" || true; done
printf '' | pbcopy
```
