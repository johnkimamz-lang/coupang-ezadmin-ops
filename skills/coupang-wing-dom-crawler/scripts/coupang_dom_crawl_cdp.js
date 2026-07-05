#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

const CDP_PORT = process.env.CDP_PORT || "9333";
const ROOT = process.env.CRAWL_ROOT || process.cwd();
const OUT_DIR = process.env.OUT_DIR || path.join(ROOT, "output", "coupang_dom_crawl");
const PAGES_SPEC = process.env.PAGES || "1-5";
const PAGE_SIZE = Number(process.env.PAGE_SIZE || "10");
const DETAIL_CONCURRENCY = Math.max(1, Number(process.env.DETAIL_CONCURRENCY || "1"));
const LIST_URL = "https://wing.coupang.com/tenants/rfm-inbound/inbound/list";
const HOME_URL = "https://wing.coupang.com/";
const SOURCE = "visible_dom_cdp_rendered_page";

const listPath = path.join(OUT_DIR, "list_rows.jsonl");
const detailPath = path.join(OUT_DIR, "detail_pages.jsonl");
const navPath = path.join(OUT_DIR, "navigation_log.jsonl");
const statePath = path.join(OUT_DIR, "crawl_state.json");

fs.mkdirSync(OUT_DIR, { recursive: true });

function parsePages(spec) {
  const pages = new Set();
  for (const part of String(spec || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      for (let page = Math.min(start, end); page <= Math.max(start, end); page += 1) pages.add(page);
    } else if (/^\d+$/.test(part)) {
      pages.add(Number(part));
    }
  }
  return [...pages].sort((a, b) => a - b);
}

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
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}+09:00`;
}

function appendJsonl(file, obj) {
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function log(action, extra = {}) {
  appendJsonl(navPath, { at: nowKst(), action, ...extra });
}

function clean(s) {
  return String(s || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function linesOf(text) {
  return String(text || "")
    .split(/\n+/)
    .map(clean)
    .filter(Boolean);
}

function parseCountValue(value) {
  const n = Number(String(value || "").replace(/[^\d-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function parseListRow(rawText, detailUrl, page, row) {
  const lines = linesOf(rawText);
  const joined = lines.join(" ");
  const inboundId =
    (joined.match(/입고 ID\s+(\d{10,})/) || [])[1] ||
    (detailUrl.match(/[?&]id=(\d+)/) || [])[1] ||
    null;
  const idIdx = lines.findIndex((line) => /입고 ID\s+\d{10,}/.test(line));
  const status = clean(lines[idIdx + 1] || "");
  const createdAt = (joined.match(/20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/) || [])[0] || "";
  const dateIdx = lines.findIndex((line) => line === createdAt);
  const product = clean((lines[dateIdx + 1] || "").replace(/\s*상세보기\s*$/, ""));
  const shippingType = lines.find((line) => ["택배", "밀크런", "트럭"].includes(line)) || "";
  const boxLine = lines.find((line) => /^박스\s+\d+/.test(line) || /총수량/.test(line)) || "";
  const boxSummary = clean(boxLine.replace(/\|/g, " | "));
  const boxIdx = boxLine ? lines.indexOf(boxLine) : -1;
  const fc = boxIdx >= 0 ? clean(lines[boxIdx + 1] || "") : "";
  const arrivalLabelIdx = lines.findIndex((line) => line === "도착예정일");
  const arrivalDate = arrivalLabelIdx >= 0 ? clean(lines[arrivalLabelIdx + 1] || "") : "";
  const knownCountLabels = new Set([
    "입고생성",
    "입고완료",
    "판매개시",
    "입고오류",
    "회송확정",
    "미배송",
    "ㄴ미배송",
    "입고취소",
  ]);
  const counts = {};
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (knownCountLabels.has(lines[i])) {
      const n = parseCountValue(lines[i + 1]);
      if (n !== null) counts[lines[i]] = n;
    }
  }
  let services = "";
  if (arrivalLabelIdx >= 0) {
    const start = arrivalLabelIdx + 2;
    const firstCountIdx = lines.findIndex((line, i) => i >= start && knownCountLabels.has(line));
    services = lines
      .slice(start, firstCountIdx >= 0 ? firstCountIdx : start)
      .filter((line) => !/운송장번호/.test(line))
      .join(" ");
  }
  return {
    page,
    row,
    inboundId,
    detailUrl,
    status,
    createdAt,
    product,
    shippingType,
    boxSummary,
    fc,
    arrivalDate,
    services,
    counts,
    visibleText: rawText,
    source: SOURCE,
  };
}

function keyValue(lines, key) {
  const idx = lines.findIndex((line) => line === key);
  if (idx < 0) return "";
  if (key === "입고생성상태") {
    const first = clean(lines[idx + 1] || "");
    const second = clean(lines[idx + 2] || "");
    return /^\d{4}-\d{2}-\d{2}/.test(second) ? `${first} ${second}`.trim() : first;
  }
  return clean(lines[idx + 1] || "");
}

function parseProducts(lines) {
  const productSectionStart = lines.reduce((last, line, index) => (/^상품목록/.test(line) ? index : last), -1);
  const scopedLines = productSectionStart >= 0 ? lines.slice(productSectionStart + 1) : lines;
  const products = [];
  const optionIndexes = [];
  for (let i = 0; i < scopedLines.length; i += 1) {
    if (/^옵션ID:\s*\d+/.test(scopedLines[i])) optionIndexes.push(i);
  }
  const countLabels = new Set(["입고생성", "입고완료", "판매개시", "입고오류", "회송확정", "미배송", "ㄴ미배송"]);
  for (const optIdx of optionIndexes) {
    const nextOpt = optionIndexes.find((idx) => idx > optIdx) || scopedLines.length;
    const productName = clean(scopedLines[optIdx - 1] || "");
    const optionId = clean(scopedLines[optIdx].replace(/^옵션ID:\s*/, ""));
    const counts = {};
    for (let i = optIdx + 1; i < nextOpt - 1; i += 1) {
      if (countLabels.has(scopedLines[i])) {
        const n = parseCountValue(scopedLines[i + 1]);
        if (n !== null) counts[scopedLines[i]] = n;
      }
    }
    products.push({
      "등록상품명옵션명": productName,
      "옵션ID": optionId,
      "소비기한": clean(scopedLines[optIdx + 1] || ""),
      "제조일자": clean(scopedLines[optIdx + 2] || ""),
      counts,
    });
  }
  return products;
}

function parseDetail(raw, href, page, row, inboundId, actions) {
  const lines = linesOf(raw);
  const progressOrder = ["입고생성완료", "배송중", "물류센터 도착", "입고처리중", "판매개시"];
  const progress = progressOrder.filter((status) => lines.includes(status));
  const productSummaryLine = lines.find((line) => /^상품목록/.test(line)) || "";
  const topNotice =
    lines.find((line, idx) => idx > 0 && idx < 8 && !/^\d+$/.test(line) && line !== "로켓그로스 입고생성") || "";
  return {
    page,
    row,
    inboundId,
    url: href,
    title: lines[0] || "",
    topNotice,
    progress,
    summary: {
      "입고ID": keyValue(lines, "입고 ID") || inboundId,
      "요청ID": keyValue(lines, "요청ID"),
      "물류센터도착예정일": keyValue(lines, "물류센터 도착예정일"),
      "입고생성상태": keyValue(lines, "입고생성상태"),
      "물류센터": keyValue(lines, "물류센터"),
      "박스": (productSummaryLine.match(/박스\s*\d+/) || [])[0] || "",
      "상품요약": clean(productSummaryLine.replace(/^상품목록\s*/, "")),
    },
    visibleActions: actions,
    products: parseProducts(lines),
    visibleText: raw,
    source: SOURCE,
  };
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  });
  return new Promise((resolve) => {
    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          return new Promise((resolve, reject) => {
            const msgId = ++id;
            pending.set(msgId, { resolve, reject });
            ws.send(JSON.stringify({ id: msgId, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
    });
  });
}

async function getPageTarget() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  return targets.find((target) => target.type === "page" && /wing\.coupang\.com|xauth\.coupang\.com/.test(target.url));
}

async function getBrowserWsUrl() {
  const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
  return version.webSocketDebuggerUrl;
}

async function connect() {
  const target = await getPageTarget();
  if (!target) throw new Error("No Coupang tab found on the local Chrome debugging port.");
  const client = await cdp(target.webSocketDebuggerUrl);
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  return client;
}

async function evalValue(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails));
  }
  return result.result.value;
}

async function evalJson(client, expression) {
  return JSON.parse(await evalValue(client, expression));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function navigate(client, url, waitMs = 6000) {
  await client.send("Page.navigate", { url });
  await wait(waitMs);
}

async function currentPageInfo(client) {
  return evalJson(
    client,
    `(() => JSON.stringify({title: document.title, href: location.href, text: document.body.innerText.slice(0, 500)}))()`
  );
}

async function ensureList(client) {
  const info = await currentPageInfo(client);
  if (!info.href.startsWith(LIST_URL)) {
    log("navigate_to_list", { fromUrl: info.href, url: LIST_URL });
    await navigate(client, LIST_URL, 8000);
  }
}

async function setPageSize(client, pageSize) {
  if (!pageSize || pageSize === 10) return;
  await ensureList(client);
  const beforeRows = await extractRows(client, 1);
  if (beforeRows.length >= pageSize) return;
  const changed = await evalValue(
    client,
    `(() => {
      const select = [...document.querySelectorAll('select')]
        .find((el) => [...el.options].some((option) => option.text.includes('${pageSize}개씩보기')));
      if (!select) return JSON.stringify({ok:false, reason:'page-size-select-not-found'});
      const option = [...select.options].find((item) => item.text.includes('${pageSize}개씩보기'));
      if (!option) return JSON.stringify({ok:false, reason:'page-size-option-not-found'});
      select.value = option.value;
      select.dispatchEvent(new Event('input', {bubbles:true}));
      select.dispatchEvent(new Event('change', {bubbles:true}));
      return JSON.stringify({ok:true, value:select.value, text:option.text});
    })()`
  );
  log("set_page_size", { pageSize, result: JSON.parse(changed) });
  for (let i = 0; i < 20; i += 1) {
    await wait(1000);
    const rows = await extractRows(client, 1);
    if (rows.length >= pageSize) return;
  }
}

async function clickListPage(client, pageNumber) {
  await ensureList(client);
  const before = await extractRows(client, pageNumber);
  const beforeFirstId = before[0] ? before[0].inboundId : "";
  const clicked = await evalValue(
    client,
    `(() => {
      const target = [...document.querySelectorAll('a,button')]
        .filter((el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length))
        .filter((el) => el.innerText.trim() === String(${pageNumber}))
        .pop();
      if (!target) return false;
      target.click();
      return true;
    })()`
  );
  if (!clicked && pageNumber !== 1) throw new Error(`Could not find visible pagination control ${pageNumber}`);
  log("click_list_page", { page: pageNumber, result: clicked ? "clicked" : "already_on_page_or_not_clicked" });
  for (let i = 0; i < 20; i += 1) {
    await wait(1000);
    const rows = await extractRows(client, pageNumber);
    const currentFirstId = rows[0] ? rows[0].inboundId : "";
    if (rows.length >= PAGE_SIZE && (pageNumber === 1 || currentFirstId !== beforeFirstId || beforeFirstId === "")) return rows;
  }
  return extractRows(client, pageNumber);
}

async function extractRows(client, pageNumber) {
  const rawRows = await evalJson(
    client,
    `(() => {
      function visible(el) { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
      function rowForLink(a) {
        let el = a;
        while (el && el !== document.body) {
          const text = el.innerText || '';
          if (/입고 ID\\s+\\d{10,}/.test(text) && text.includes('상세보기')) {
            const count = (text.match(/입고 ID\\s+\\d{10,}/g) || []).length;
            if (count === 1) return el;
          }
          el = el.parentElement;
        }
        return a.parentElement;
      }
      return JSON.stringify([...document.querySelectorAll('a')]
        .filter((a) => visible(a) && a.innerText.trim() === '상세보기')
        .map((a, idx) => ({ row: idx + 1, detailUrl: a.href, rawText: rowForLink(a).innerText })));
    })()`
  );
  return rawRows.map((row) => parseListRow(row.rawText, row.detailUrl, pageNumber, row.row));
}

async function readDetail(client, listRow) {
  log("open_detail", { page: listRow.page, row: listRow.row, inboundId: listRow.inboundId, url: listRow.detailUrl });
  await navigate(client, listRow.detailUrl, 7000);
  return readDetailFromLoadedPage(client, listRow);
}

async function readDetailFromLoadedPage(client, listRow) {
  let payload = null;
  for (let i = 0; i < 12; i += 1) {
    payload = await evalJson(
      client,
      `(() => {
        const text = document.body.innerText || '';
        const actions = [...document.querySelectorAll('a,button,input[type=button],input[type=submit]')]
          .filter((el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length))
          .map((el) => (el.innerText || el.value || '').trim())
          .filter(Boolean);
        return JSON.stringify({title: document.title, href: location.href, text, actions});
      })()`
    );
    if (!/Loading items|로딩|입고요청 생성중/.test(payload.text) || /옵션ID:|입고 ID/.test(payload.text)) break;
    await wait(1000);
  }
  const knownActions = [
    "바코드 인쇄",
    "부착문서 인쇄",
    "송장번호 입력",
    "배송 준비 체크리스트 보기",
    "회송 방지 가이드 확인하기",
    "운송장번호 입력",
    "수정하기",
    "입고목록으로 이동",
    "입고복사",
    "입고 취소",
  ];
  const visibleActions = [...new Set(payload.actions.filter((action) => knownActions.includes(action)))];
  return parseDetail(payload.text, payload.href, listRow.page, listRow.row, listRow.inboundId, visibleActions);
}

async function openDetailTab(browserClient, row) {
  const created = await browserClient.send("Target.createTarget", {
    url: row.detailUrl,
    newWindow: false,
    background: false,
  });
  const targetId = created.targetId;
  for (let i = 0; i < 50; i += 1) {
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const target = targets.find((item) => item.id === targetId);
    if (target && target.webSocketDebuggerUrl) {
      const client = await cdp(target.webSocketDebuggerUrl);
      await client.send("Page.enable");
      await client.send("Runtime.enable");
      return { targetId, client };
    }
    await wait(200);
  }
  throw new Error(`Could not attach to detail tab for ${row.inboundId}`);
}

async function readDetailInNewTab(browserClient, row) {
  let tab = null;
  try {
    log("open_detail_tab", { page: row.page, row: row.row, inboundId: row.inboundId, url: row.detailUrl });
    tab = await openDetailTab(browserClient, row);
    await wait(7000);
    const detail = await readDetailFromLoadedPage(tab.client, row);
    log("save_detail", { page: row.page, row: row.row, inboundId: row.inboundId, productCount: detail.products.length, mode: "parallel_tab" });
    return detail;
  } finally {
    if (tab) {
      try {
        tab.client.close();
      } catch {}
      try {
        await browserClient.send("Target.closeTarget", { targetId: tab.targetId });
      } catch {}
    }
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const wantedPages = parsePages(PAGES_SPEC);
  if (!wantedPages.length) throw new Error(`No pages parsed from PAGES=${PAGES_SPEC}`);
  const existingLists = readJsonl(listPath);
  const existingDetails = readJsonl(detailPath);
  const listKeys = new Set(existingLists.map((row) => `${row.page}:${row.row}:${row.inboundId}`));
  const detailIds = new Set(existingDetails.map((row) => row.inboundId));

  const client = await connect();
  let browserClient = null;
  try {
    const info = await currentPageInfo(client);
    if (!/wing\.coupang\.com/.test(info.href)) {
      log("navigate_home_before_crawl", { fromUrl: info.href, url: HOME_URL });
      await navigate(client, HOME_URL, 8000);
    }
    await setPageSize(client, PAGE_SIZE);

    for (const pageNumber of wantedPages) {
      if (PAGE_SIZE !== 10) await setPageSize(client, PAGE_SIZE);
      const rows = await clickListPage(client, pageNumber);
      for (const row of rows) {
        const key = `${row.page}:${row.row}:${row.inboundId}`;
        if (!listKeys.has(key)) {
          appendJsonl(listPath, row);
          listKeys.add(key);
          log("save_list_row", { page: row.page, row: row.row, inboundId: row.inboundId });
        }
      }

      const pendingRows = rows.filter((row) => !detailIds.has(row.inboundId));
      if (DETAIL_CONCURRENCY > 1) {
        if (!browserClient) browserClient = await cdp(await getBrowserWsUrl());
        await mapLimit(pendingRows, DETAIL_CONCURRENCY, async (row) => {
          const detail = await readDetailInNewTab(browserClient, row);
          appendJsonl(detailPath, detail);
          detailIds.add(detail.inboundId);
          return detail;
        });
      } else {
        for (const row of pendingRows) {
          const detail = await readDetail(client, row);
          appendJsonl(detailPath, detail);
          detailIds.add(row.inboundId);
          log("save_detail", { page: row.page, row: row.row, inboundId: row.inboundId, productCount: detail.products.length });
          await ensureList(client);
          if (PAGE_SIZE !== 10) await setPageSize(client, PAGE_SIZE);
          if (pageNumber !== 1) await clickListPage(client, pageNumber);
        }
      }
    }

    const lists = readJsonl(listPath);
    const details = readJsonl(detailPath);
    const listCountsByPage = Object.fromEntries(
      [...new Set(lists.map((row) => row.page))]
        .sort((a, b) => a - b)
        .map((page) => [page, lists.filter((row) => row.page === page).length])
    );
    const detailCountsByPage = Object.fromEntries(
      [...new Set(details.map((row) => row.page))]
        .sort((a, b) => a - b)
        .map((page) => [page, details.filter((row) => row.page === page).length])
    );
    const requestedPagesComplete = wantedPages.every(
      (page) => (listCountsByPage[page] || 0) >= PAGE_SIZE && (detailCountsByPage[page] || 0) >= PAGE_SIZE
    );
    fs.writeFileSync(
      statePath,
      `${JSON.stringify(
        {
          updatedAt: nowKst(),
          mode: SOURCE,
          browserProfile: "temporary Chrome profile, not user default profile",
          collectionRule: "Rendered DOM and visible links only; no direct Coupang data API calls.",
          pageSize: PAGE_SIZE,
          detailConcurrency: DETAIL_CONCURRENCY,
          listPagesCaptured: [...new Set(lists.map((row) => row.page))].sort((a, b) => a - b),
          detailPagesCapturedForListPages: [...new Set(details.map((row) => row.page))].sort((a, b) => a - b),
          listCountsByPage,
          detailCountsByPage,
          listRowsCaptured: lists.length,
          detailPagesCaptured: details.length,
          requestedPages: wantedPages,
          nextAction:
            requestedPagesComplete
              ? { type: "complete_requested_pages", target: `pages ${wantedPages.join(", ")} captured` }
              : { type: "continue", target: "capture remaining visible detail pages" },
          routing: {
            home: HOME_URL,
            inboundList: LIST_URL,
            detailPatternFromVisibleLinks: "https://wing.coupang.com/tenants/rfm-inbound/lightning/summary?id={inboundId}",
          },
        },
        null,
        2
      )}\n`
    );
    console.log(JSON.stringify({ listRows: lists.length, detailPages: details.length }, null, 2));
  } finally {
    if (browserClient) browserClient.close();
    client.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
