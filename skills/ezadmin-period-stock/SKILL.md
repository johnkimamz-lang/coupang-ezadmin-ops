---
name: ezadmin-period-stock
description: Download and parse Ezadmin 기간별 재고조회 data through the rendered Ezadmin UI. Use when the user asks to run Ezadmin inventory/period-stock collection, "이지어드민 재고", "기간별 재고조회", "전날 재고", "재고 다운로드", or to refresh the Ezadmin stock file. Automates login, numeric verification prompt, the inventory period-stock menu, previous-day KST date selection, download-manager XLS retrieval, and CSV/JSON/JSONL parsing.
---

# Ezadmin Period Stock

## Workflow

Use the bundled script instead of rebuilding browser automation:

```bash
SKILL_DIR=/absolute/path/to/skills/ezadmin-period-stock
EZADMIN_DOMAIN='your-domain' EZADMIN_ID='your-id' EZADMIN_PW='your-password' node "$SKILL_DIR/scripts/run_period_stock.js"
```

Run it from the user's active project directory. By default it writes to `output/ezadmin_period_stock` under the current working directory.

## Inputs

Require credentials through environment variables only:

- `EZADMIN_DOMAIN`
- `EZADMIN_ID`
- `EZADMIN_PW`

Do not hardcode credentials into skill files, project files, or final answers.

Optional overrides:

- `EZADMIN_TARGET_DATE=YYYY-MM-DD` to force a date.
- `EZADMIN_OUTPUT_DIR=/absolute/path` to change the output folder.
- `EZADMIN_WORK_DIR=/absolute/path` to control the base working folder.
- `EZADMIN_PYTHON=/absolute/path/to/python3` to override parser Python.
- `CODEX_NODE_MODULES=/absolute/path/to/node_modules` to override the Playwright module lookup.

If `EZADMIN_TARGET_DATE` is absent, the script uses **yesterday in Asia/Seoul time**. For example, when run on `2026-07-05 KST`, it searches `2026-07-04`.

## What The Script Does

The script:

1. Opens temporary-profile Chrome, not the user's main Chrome profile.
2. Logs in at `https://login3.ezadmin.co.kr/login.htm`.
3. Handles the numeric verification prompt by reading the displayed number and clicking matching digit buttons.
4. Opens `재고관리 > 재고조회 > 기간별 재고조회` directly at `template=IC00`.
5. Sets `start_date` and `end_date` to the target date.
6. Clicks `검색(F2)` and waits for the grid to populate.
7. Saves a visible-grid backup to `screen_rows.json` and `screen_rows.jsonl`.
8. Clicks `다운로드`, then the image-style `다운로드 신청` button.
9. Opens the download manager, waits for the newest generated `.xls`, and saves it.
10. Parses the downloaded HTML-style XLS into CSV, JSON, and JSONL with `scripts/parse_ezadmin_xls.py`.

## Outputs

Read `output/ezadmin_period_stock/state.json` first. It contains the target date, downloaded XLS path, parsed output paths, row count, and parse status.

Typical output files:

- `downloads/*.xls` original Ezadmin file
- `*.parsed.csv`
- `*.parsed.json`
- `*.parsed.jsonl`
- `*.parse_meta.json`
- `screen_rows.json`
- `screen_rows.jsonl`
- `navigation_log.jsonl`

Prefer the parsed download output for downstream matching. Use `screen_rows.*` only as a rendered-page backup.

## Script Structure

Use these files as the extension points:

- `scripts/run_period_stock.js`: browser automation, Ezadmin login, menu routing, date/filter setup, grid backup, download-manager polling, and final state writing.
- `scripts/parse_ezadmin_xls.py`: downloaded XLS parsing. Ezadmin serves an HTML-table-style `.xls`, so this parser reads HTML tables first and falls back to workbook parsing when needed.

Key functions in `run_period_stock.js`:

- `previousKstDate()`: computes the default target date as yesterday in Asia/Seoul time.
- `login(page)`: opens Ezadmin login and submits credentials.
- `maybeHandleNumberPrompt(page)`: handles the numeric verification prompt.
- `setPeriod(page, targetDate)`: sets `start_date` and `end_date`.
- `extractVisibleGrid(page)`: saves a rendered-table backup.
- `waitForDownloadLink(page, minStamp)`: avoids older download-manager files by choosing the newest generated XLS for the current run.
- `parseDownloadedFile(filePath)`: calls the Python parser and records parsed output paths.

## Extension Guide

Prefer extending the existing script rather than writing new browser automation from scratch.

For another Ezadmin menu:

- Add a new path constant near `PERIOD_STOCK_PATH`.
- Reuse `login`, `closeVisibleModals`, `openDownloadManager`, `waitForDownloadLink`, and `saveDownload`.
- Add a menu-specific setup function similar to `setPeriod`.
- Save outputs under a new folder such as `output/ezadmin_order_search` or `output/ezadmin_current_stock`.
- Keep `state.json` as the main handoff file so downstream jobs can discover the latest result consistently.

For additional filters on 기간별 재고조회:

- Set fields in the rendered form before clicking `search`.
- Dispatch both `input` and `change` events after changing a field value.
- Useful current field names include `shop_id`, `str_supply_code`, `query_type`, `query_str`, `stock_type`, `stock_status`, `work_type`, `work_start`, `work_end`, `select_field`, and `download_field`.
- Add environment-variable overrides for reusable options instead of hardcoding them.

For custom date behavior:

- Use `EZADMIN_TARGET_DATE` for one-off reruns.
- Add a new env var only when the workflow needs a durable mode, such as a date range or month-end lookup.
- Keep the default as yesterday KST unless the user explicitly changes the business rule.

For parser changes:

- Preserve raw XLS files in `downloads/` even if parsing fails.
- Keep CSV, JSON, and JSONL outputs together so spreadsheet work and programmatic matching both stay easy.
- If Ezadmin changes the XLS format, update `parse_ezadmin_xls.py` first and rerun it against the saved raw XLS before changing browser automation.

## Matching With Coupang Wing

Use the parsed download output as the source of truth for Ezadmin inventory. Prefer these matching keys, in order:

1. `바코드`
2. `상품코드`
3. `연동코드`
4. normalized `상품명` plus `옵션`

Treat visible-grid output as a fallback only. The downloaded file includes columns that may be hidden or horizontally clipped in the rendered grid.

When joining with Coupang Wing inbound data:

- Keep original source rows from both systems.
- Add normalized helper fields instead of overwriting source fields.
- Record unmatched rows from both sides.
- Compare quantities using explicit columns, for example `조회일(...) 정상재고`, `현재정상재고`, `입고`, `출고`, or whichever business metric the user asks for.

## Failure And Recovery

Common failure points:

- Login stays on the login page: credentials, session lock, or verification prompt changed.
- Numeric prompt is not clicked: inspect the rendered prompt text and digit buttons, then update `maybeHandleNumberPrompt`.
- Search returns zero rows unexpectedly: verify target date and filters in `state.json` and `screen_rows.json`.
- Download prompt opens but no file appears: rerun once, because Ezadmin's download manager can lag.
- Parser fails: inspect the raw XLS in `downloads/` and update `parse_ezadmin_xls.py`.

Always leave enough artifacts for diagnosis:

- `state.json` for current run summary.
- `navigation_log.jsonl` for major steps and dialogs.
- raw `downloads/*.xls` for parser replay.
- `screen_rows.json` as a rendered UI backup.

## Validation

After running, confirm:

- `state.json` has `"parse": { "ok": true, ... }`.
- `targetDate` is the intended previous-day date unless overridden.
- `parse.rows` matches the expected grid count.
- The newest file timestamp in `download.filename` matches the current run, not an older download-manager entry.

If the script fails before download, inspect `navigation_log.jsonl` and rerun once. Ezadmin's download manager can take several seconds to expose the XLS link.
