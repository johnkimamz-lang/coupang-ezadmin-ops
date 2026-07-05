# Coupang Ezadmin Ops

Codex plugin that bundles two local automation skills:

- `coupang-wing-dom-crawler`: collects Coupang Wing Rocket Growth inbound rows/details from rendered visible DOM only.
- `ezadmin-period-stock`: downloads Ezadmin `기간별 재고조회` files and parses them into CSV, JSON, and JSONL.

## Safety Boundary

- Credentials must be supplied only at run time through environment variables or live browser login.
- Credentials are not stored in files, logs, scripts, or final answers.
- Coupang Wing collection uses rendered DOM text and visible links only.
- Ezadmin downloads preserve the original XLS and parsed outputs for auditability.
- CAPTCHA, bot checks, or access-denied pages require user action.

## Skills

The plugin exposes both skills under `./skills/`:

```text
skills/
  coupang-wing-dom-crawler/
  ezadmin-period-stock/
```

Each skill includes its own `SKILL.md`, scripts, and supporting references.

## Validation

Validate the plugin with the Codex `plugin-creator` validation script:

```bash
python3 /path/to/plugin-creator/scripts/validate_plugin.py .
```

Validate each bundled skill with the Codex `skill-creator` quick validator.
