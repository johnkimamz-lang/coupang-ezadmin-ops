#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const bundledNodeModules = path.join(
  os.homedir(),
  ".cache",
  "codex-runtimes",
  "codex-primary-runtime",
  "dependencies",
  "node",
  "node_modules",
);
const nodePathParts = [process.env.CODEX_NODE_MODULES, process.env.NODE_PATH, bundledNodeModules].filter(Boolean);
process.env.NODE_PATH = [...new Set(nodePathParts)].join(path.delimiter);
require("module").Module._initPaths();

const { chromium } = require("playwright");

const LOGIN_URL = "https://login3.ezadmin.co.kr/login.htm";
const PERIOD_STOCK_PATH = "/template35.htm?template=IC00";
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PYTHON =
  process.env.EZADMIN_PYTHON ||
  process.env.PYTHON ||
  path.join(os.homedir(), ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "python", "bin", "python3");
const SKILL_DIR = path.resolve(__dirname, "..");
const WORK_DIR = path.resolve(process.env.EZADMIN_WORK_DIR || process.cwd());
const PARSER = path.join(__dirname, "parse_ezadmin_xls.py");
const OUT_DIR = path.resolve(process.env.EZADMIN_OUTPUT_DIR || path.join(WORK_DIR, "output", "ezadmin_period_stock"));
const DOWNLOAD_DIR = path.join(OUT_DIR, "downloads");
const SOURCE = "ezadmin_period_stock_downloaded_xls_with_visible_grid_backup";

const credentials = {
  domain: process.env.EZADMIN_DOMAIN || "",
  id: process.env.EZADMIN_ID || "",
  pw: process.env.EZADMIN_PW || "",
};

function nowKst() {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}+09:00`;
}

function ymdKst(date = new Date()) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function compactKst(date = new Date()) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}${get("month")}${get("day")}${get("hour")}${get("minute")}${get("second")}`;
}

function previousKstDate() {
  const kstNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Seoul" }));
  kstNow.setDate(kstNow.getDate() - 1);
  return ymdKst(kstNow);
}

function clean(text) {
  return String(text || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeFilename(value) {
  return clean(value).replace(/[/:*?"<>|\\]+/g, "_").slice(0, 180) || `ezadmin_${Date.now()}.xls`;
}

function appendJsonl(file, obj) {
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
}

async function maybeHandleNumberPrompt(page) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await page.waitForTimeout(1000);
    const prompt = await page
      .evaluate(() => {
        const text = document.body.innerText || "";
        const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const buttons = [...document.querySelectorAll("button,a,input[type=button],input[type=submit]")]
          .filter(visible)
          .map((el) => (el.innerText || el.value || el.textContent || "").trim())
          .filter(Boolean);
        return { text, buttons };
      })
      .catch(() => null);
    if (!prompt) continue;

    const digits = [...clean(prompt.text).matchAll(/(?:인증|확인|보안|숫자|번호)[^\d]{0,20}([0-9]{1,8})/g)]
      .map((match) => match[1])
      .sort((a, b) => b.length - a.length)[0];
    if (!digits || prompt.buttons.filter((button) => /^[0-9]$/.test(button)).length < 3) continue;

    for (const digit of digits) {
      const clicked = await page.evaluate((targetDigit) => {
        const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const el = [...document.querySelectorAll("button,a,input[type=button],input[type=submit]")]
          .filter(visible)
          .find((node) => ((node.innerText || node.value || node.textContent || "").trim() === targetDigit));
        if (!el) return false;
        el.click();
        return true;
      }, digit);
      if (!clicked) return false;
      await page.waitForTimeout(250);
    }
    await page.keyboard.press("Enter").catch(() => {});
    return true;
  }
  return false;
}

async function login(page) {
  if (!credentials.domain || !credentials.id || !credentials.pw) {
    throw new Error("Missing EZADMIN_DOMAIN, EZADMIN_ID, or EZADMIN_PW.");
  }

  await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await page.locator("#login-domain").fill(credentials.domain);
  await page.locator("#login-id").fill(credentials.id);
  await page.locator("#login-pwd").fill(credentials.pw);
  await Promise.all([
    page.waitForURL((url) => !url.href.startsWith(LOGIN_URL), { timeout: 20000 }).catch(() => {}),
    page.locator(".btn-login, button:has-text('로그인')").first().click(),
  ]);
  await page.waitForLoadState("domcontentloaded", { timeout: 10000 }).catch(() => {});
  await maybeHandleNumberPrompt(page);
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
  if (/login\.htm/.test(page.url())) throw new Error("Ezadmin login did not leave the login page.");
}

async function closeVisibleModals(page) {
  for (let i = 0; i < 8; i += 1) {
    const clicked = await page
      .evaluate(() => {
        const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const selectors = [
          "#modalRequiredChecklist .page-close-custom",
          "#modalRequiredHotclip .page-close-custom",
          "#exceldownload .excel-btn-close",
          ".modal-pop .page-close-custom",
          ".modal-pop button.close_btn",
        ];
        const el = selectors.map((selector) => document.querySelector(selector)).find((node) => node && visible(node));
        if (!el) return false;
        el.click();
        return true;
      })
      .catch(() => false);
    if (!clicked) break;
    await page.waitForTimeout(400);
  }
}

async function setPeriod(page, targetDate) {
  await page.evaluate((date) => {
    for (const id of ["start_date", "end_date"]) {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Missing ${id}`);
      el.value = date;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, targetDate);
}

async function clickById(page, id) {
  await page.evaluate((targetId) => {
    const el = document.getElementById(targetId);
    if (!el) throw new Error(`Missing #${targetId}`);
    el.click();
  }, id);
}

async function clickIfVisible(page, selector) {
  return page
    .evaluate((targetSelector) => {
      const el = document.querySelector(targetSelector);
      const visible = el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      if (!visible) return false;
      el.click();
      return true;
    }, selector)
    .catch(() => false);
}

async function waitForGrid(page) {
  await page
    .waitForFunction(
      () => {
        const text = document.body.innerText || "";
        const rows = document.querySelectorAll("#grid1 tr.jqgrow").length;
        return rows > 0 || /보기\s+\d+\s+-\s+\d+\s+\/\s+\d+/.test(text);
      },
      { timeout: 30000 },
    )
    .catch(() => {});
}

async function extractVisibleGrid(page) {
  return page.evaluate(() => {
    const clean = (text) => String(text || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const headers = [...document.querySelectorAll("#gbox_grid1 .ui-jqgrid-htable th")]
      .map((th) => clean(th.innerText))
      .filter((text) => text && !/^동작$/.test(text));
    const rows = [...document.querySelectorAll("#grid1 tr.jqgrow")].map((tr) => {
      let values = [...tr.children].map((td) => clean(td.innerText));
      if (values.length === headers.length + 1 && /^\d+$/.test(values[0])) values = values.slice(1);
      const record = {};
      values.forEach((value, index) => {
        record[headers[index] || `column_${index + 1}`] = value;
      });
      return record;
    });
    return {
      summaryText: clean(document.querySelector("#gview_grid1")?.innerText || ""),
      headers,
      rows,
    };
  });
}

async function openDownloadManager(page) {
  await page
    .evaluate(() => {
      if (typeof excel_modal_popup === "function") excel_modal_popup("exceldownload");
    })
    .catch(() => {});
  await page.waitForTimeout(700);
  await page
    .evaluate(() => {
      if (typeof refresh_excel_download === "function") refresh_excel_download();
    })
    .catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1000);
}

function downloadStamp(link) {
  const text = decodeURIComponent(`${link.text || ""} ${link.href || ""}`);
  const match = text.match(/_(\d{14})_/);
  return match ? match[1] : "";
}

async function waitForDownloadLink(page, minStamp = "") {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    await openDownloadManager(page);
    const link = await page
      .evaluate(() => {
        const anchors = [...document.querySelectorAll("#excel_download_modal_body_container a[href]")];
        const candidates = anchors
          .map((a) => ({ text: a.textContent.trim(), href: a.href }))
          .filter((item) => /\.xls[x]?(\?|$)/i.test(item.href) || /\.xls[x]?$/i.test(item.text));
        return candidates;
      })
      .catch(() => null);
    if (link && link.length) {
      const sorted = link
        .map((item) => ({ ...item, stamp: downloadStamp(item) }))
        .sort((a, b) => String(b.stamp).localeCompare(String(a.stamp)));
      const fresh = minStamp ? sorted.find((item) => item.stamp && item.stamp >= minStamp) : sorted[0];
      if (fresh) return fresh;
    }
    await page.waitForTimeout(3000);
  }
  throw new Error("Could not find generated Ezadmin download link.");
}

async function saveDownload(context, href, filename) {
  const savePath = path.join(DOWNLOAD_DIR, sanitizeFilename(filename || path.basename(new URL(href).pathname)));
  const response = await context.request.get(href, { timeout: 30000 });
  if (!response.ok()) throw new Error(`Download request failed: ${response.status()} ${href}`);
  fs.writeFileSync(savePath, await response.body());
  return savePath;
}

function parseDownloadedFile(filePath) {
  const result = spawnSync(PYTHON, [PARSER, filePath, "--out-dir", OUT_DIR], {
    encoding: "utf8",
    cwd: WORK_DIR,
  });
  if (result.status !== 0) {
    return {
      ok: false,
      stderr: result.stderr.trim(),
      stdout: result.stdout.trim(),
    };
  }
  return {
    ok: true,
    ...JSON.parse(result.stdout.trim()),
  };
}

async function main() {
  const targetDate = process.env.EZADMIN_TARGET_DATE || previousKstDate();
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  for (const file of ["navigation_log.jsonl", "screen_rows.jsonl", "state.json"]) {
    fs.rmSync(path.join(OUT_DIR, file), { force: true });
  }

  const userDataDir = path.join(os.tmpdir(), `ezadmin-period-stock-${Date.now()}`);
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    executablePath: CHROME_PATH,
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
    args: ["--disable-features=Translate"],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(45000);
  page.on("dialog", async (dialog) => {
    appendJsonl(path.join(OUT_DIR, "navigation_log.jsonl"), {
      at: nowKst(),
      action: "dialog",
      type: dialog.type(),
      message: clean(dialog.message()),
    });
    await dialog.accept().catch(() => {});
  });

  try {
    appendJsonl(path.join(OUT_DIR, "navigation_log.jsonl"), { at: nowKst(), action: "login_open" });
    await login(page);
    appendJsonl(path.join(OUT_DIR, "navigation_log.jsonl"), { at: nowKst(), action: "login_complete", url: page.url() });

    const stockUrl = new URL(PERIOD_STOCK_PATH, page.url()).href;
    await page.goto(stockUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(2500);
    await closeVisibleModals(page);

    await setPeriod(page, targetDate);
    appendJsonl(path.join(OUT_DIR, "navigation_log.jsonl"), {
      at: nowKst(),
      action: "period_set",
      startDate: targetDate,
      endDate: targetDate,
    });

    await clickById(page, "search");
    await page.waitForLoadState("networkidle", { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(5000);
    await waitForGrid(page);
    const grid = await extractVisibleGrid(page);
    fs.writeFileSync(path.join(OUT_DIR, "screen_rows.json"), `${JSON.stringify(grid, null, 2)}\n`);
    for (const row of grid.rows) appendJsonl(path.join(OUT_DIR, "screen_rows.jsonl"), row);
    appendJsonl(path.join(OUT_DIR, "navigation_log.jsonl"), {
      at: nowKst(),
      action: "search_complete",
      visibleRows: grid.rows.length,
    });

    await clickById(page, "download");
    await page.waitForTimeout(1500);
    const minDownloadStamp = compactKst(new Date(Date.now() - 60000));
    const requested = await clickIfVisible(page, "#btn_download_info1");
    if (!requested) throw new Error("Could not click Ezadmin download request button.");
    await page.waitForLoadState("networkidle", { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(2500);
    await clickIfVisible(page, "#btn_download_complete2");

    const link = await waitForDownloadLink(page, minDownloadStamp);
    const downloadedFile = await saveDownload(context, link.href, link.text);
    const parse = parseDownloadedFile(downloadedFile);

    const state = {
      updatedAt: nowKst(),
      source: SOURCE,
      targetDate,
      route: {
        login: LOGIN_URL,
        periodStock: stockUrl,
        menuPath: "재고관리 > 재고조회 > 기간별 재고조회",
      },
      skill: {
        directory: SKILL_DIR,
        workDir: WORK_DIR,
      },
      visibleGrid: {
        rows: grid.rows.length,
        file: path.join(OUT_DIR, "screen_rows.json"),
        jsonl: path.join(OUT_DIR, "screen_rows.jsonl"),
      },
      download: {
        filename: path.basename(downloadedFile),
        href: link.href,
        file: downloadedFile,
      },
      parse,
    };
    fs.writeFileSync(path.join(OUT_DIR, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
    console.log(JSON.stringify(state, null, 2));
  } finally {
    await context.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
