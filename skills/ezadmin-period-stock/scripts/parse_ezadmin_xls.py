#!/usr/bin/env python3
import argparse
import json
from io import StringIO
from pathlib import Path

import pandas as pd


def decode_bytes(data: bytes) -> tuple[str, str]:
    for encoding in ("utf-8-sig", "cp949", "euc-kr", "utf-16"):
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace"), "utf-8-replace"


def clean_text(value):
    if value is None:
        return ""
    if isinstance(value, float) and pd.isna(value):
        return ""
    return " ".join(str(value).replace("\xa0", " ").split())


def clean_columns(columns):
    cleaned = []
    seen = {}
    for col in columns:
        if isinstance(col, tuple):
            name = " ".join(clean_text(part) for part in col if not str(part).startswith("Unnamed"))
        else:
            name = clean_text(col)
        if not name or name.startswith("Unnamed"):
            name = f"column_{len(cleaned) + 1}"
        seen[name] = seen.get(name, 0) + 1
        cleaned.append(name if seen[name] == 1 else f"{name}_{seen[name]}")
    return cleaned


def normalize_frame(df: pd.DataFrame) -> pd.DataFrame:
    df = df.dropna(how="all").dropna(axis=1, how="all")
    numeric_columns = all(str(col).isdigit() for col in df.columns)
    if numeric_columns and not df.empty:
        first_row = [clean_text(value) for value in df.iloc[0].tolist()]
        known_headers = {"공급처", "상품코드", "상품명", "옵션", "현재정상재고", "입고", "출고", "배송"}
        if len([value for value in first_row if value]) >= max(2, len(first_row) // 3) and known_headers.intersection(first_row):
            df = df.iloc[1:].reset_index(drop=True)
            df.columns = first_row
    df.columns = clean_columns(df.columns)
    for col in df.columns:
        df[col] = df[col].map(clean_text)
    return df


def parse_html_xls(source: Path):
    data = source.read_bytes()
    text, encoding = decode_bytes(data)
    tables = pd.read_html(StringIO(text))
    if not tables:
        raise ValueError("No HTML tables found in downloaded XLS.")
    normalized = [normalize_frame(table) for table in tables]
    selected = max(normalized, key=lambda frame: frame.shape[0] * max(frame.shape[1], 1))
    return selected, {
        "parser": "pandas.read_html",
        "encoding": encoding,
        "tableCount": len(tables),
        "tables": [{"rows": int(frame.shape[0]), "columns": int(frame.shape[1])} for frame in normalized],
    }


def parse_openpyxl(source: Path):
    import openpyxl

    workbook = openpyxl.load_workbook(source, data_only=True)
    sheet = workbook.active
    rows = [[clean_text(cell) for cell in row] for row in sheet.iter_rows(values_only=True)]
    rows = [row for row in rows if any(row)]
    if not rows:
        raise ValueError("Workbook has no data rows.")
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    headers = rows[0]
    if len(set(headers)) < max(2, len(headers) // 2):
        headers = [f"column_{idx + 1}" for idx in range(width)]
        body = rows
    else:
        body = rows[1:]
    df = pd.DataFrame(body, columns=clean_columns(headers))
    return normalize_frame(df), {"parser": "openpyxl", "sheet": sheet.title}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--out-dir", default="")
    args = parser.parse_args()

    source = Path(args.source).resolve()
    out_dir = Path(args.out_dir).resolve() if args.out_dir else source.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    data = source.read_bytes()
    if b"<table" in data[:20000].lower() or data.lstrip().startswith(b"<"):
        df, meta = parse_html_xls(source)
    else:
        df, meta = parse_openpyxl(source)

    stem = source.stem
    csv_path = out_dir / f"{stem}.parsed.csv"
    json_path = out_dir / f"{stem}.parsed.json"
    jsonl_path = out_dir / f"{stem}.parsed.jsonl"
    meta_path = out_dir / f"{stem}.parse_meta.json"

    df.to_csv(csv_path, index=False, encoding="utf-8-sig")
    records = df.to_dict(orient="records")
    json_path.write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    with jsonl_path.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    meta.update({"rows": int(df.shape[0]), "columns": int(df.shape[1]), "source": str(source)})
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "rows": int(df.shape[0]),
                "columns": int(df.shape[1]),
                "csv": str(csv_path),
                "json": str(json_path),
                "jsonl": str(jsonl_path),
                "meta": str(meta_path),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
