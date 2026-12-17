#!/usr/bin/env python3
"""
從既有三座權威工具箱同步 JSON 快照至 src/registry/vendor/
並產生 sync_manifest.json（含來源路徑、SHA-256、筆數與同步時間戳）。

嚴禁手動複製貼上或修改數值；任何底座更新時請重新執行 `npm run sync:authority`。
"""

from __future__ import annotations

import hashlib
import json
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR_DIR = ROOT / "src" / "registry" / "vendor"
TAIPEI_TZ = timezone(timedelta(hours=8))

SOURCES = [
    ("Cl", "code-lookup-web", "https://code-lookup-web.pages.dev/", ROOT / "code-lookup-web/src/data/citations.json", "cl_citations.json", "list"),
    ("Cl", "code-lookup-web", "https://code-lookup-web.pages.dev/", ROOT / "code-lookup-web/src/data/codes_master.json", "cl_codes_master.json", "key:records"),
    ("Cl", "code-lookup-web", "https://code-lookup-web.pages.dev/", ROOT / "code-lookup-web/src/data/search_aliases.json", "cl_search_aliases.json", "key:aliases"),
    ("Cl", "code-lookup-web", "https://code-lookup-web.pages.dev/", ROOT / "code-lookup-web/src/data/equipment_material_links.json", "cl_equipment_material_links.json", "key:rules"),
    ("S", "factor-lookup-web", "https://factor-lookup-web.pages.dev/", ROOT / "factor-lookup-web/src/data/citations.json", "s_citations.json", "list"),
    ("S", "factor-lookup-web", "https://factor-lookup-web.pages.dev/", ROOT / "factor-lookup-web/src/data/factors_113.json", "s_factors_113.json", "factors_113"),
    ("S", "factor-lookup-web", "https://factor-lookup-web.pages.dev/", ROOT / "factor-lookup-web/src/data/lhv_114.json", "s_lhv_114.json", "key:items"),
    ("S", "factor-lookup-web", "https://factor-lookup-web.pages.dev/", ROOT / "factor-lookup-web/src/data/electricity_114.json", "s_electricity_114.json", "key:items"),
    ("F", "gwp-toolbox", "https://gwp-toolbox.pages.dev/", ROOT / "gwp-toolbox/src/data/citations.json", "f_citations.json", "list"),
    ("F", "gwp-toolbox", "https://gwp-toolbox.pages.dev/", ROOT / "gwp-toolbox/src/data/gwp_master.json", "f_gwp_master.json", "gwp_master"),
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def count_records(path: Path, kind: str) -> tuple[int, dict[str, int]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    breakdown: dict[str, int] = {}
    if kind == "list":
        return len(data), breakdown
    if kind.startswith("key:"):
        k = kind.split(":", 1)[1]
        return len(data.get(k, [])), breakdown
    if kind == "factors_113":
        breakdown = {
            "stationary": len(data.get("stationary", {}).get("items", [])),
            "mobile_co2": len(data.get("mobile", {}).get("co2_items", [])),
            "mobile_ch4_n2o": len(data.get("mobile", {}).get("ch4_n2o_items", [])),
            "process": len(data.get("process", {}).get("items", [])),
            "fugitive": len(data.get("fugitive", {}).get("items", [])),
        }
        return sum(breakdown.values()), breakdown
    if kind == "gwp_master":
        for row in data:
            et = str(row.get("entity_type", "unknown"))
            breakdown[et] = breakdown.get(et, 0) + 1
        return len(data), breakdown
    raise ValueError(f"Unknown kind: {kind}")


def main() -> None:
    VENDOR_DIR.mkdir(parents=True, exist_ok=True)
    synced_at = datetime.now(TAIPEI_TZ).isoformat(timespec="seconds")
    entries = []

    for tool_id, tool_name, tool_url, src, dest_name, kind in SOURCES:
        if not src.exists():
            raise FileNotFoundError(f"找不到權威來源檔：{src}")
        dest = VENDOR_DIR / dest_name
        shutil.copyfile(src, dest)
        h1, h2 = sha256_file(src), sha256_file(dest)
        if h1 != h2:
            raise RuntimeError(f"SHA-256 校驗失敗：{src}")
        cnt, breakdown = count_records(dest, kind)
        entries.append(
            {
                "tool_id": tool_id,
                "tool_name": tool_name,
                "tool_url": tool_url,
                "source_rel_path": str(src.relative_to(ROOT)).replace("\\", "/"),
                "source_filename": src.name,
                "vendor_filename": dest_name,
                "size_bytes": dest.stat().st_size,
                "sha256": h2,
                "sha256_short": h2[:8],
                "record_count": cnt,
                "breakdown": breakdown,
            }
        )
        print(f"[{tool_id:>2}] {src.name:24s} -> {dest_name:26s} rows={cnt:5d} sha256={h2[:8]}")

    manifest = {
        "schema_version": "1.0.0",
        "synced_at": synced_at,
        "note": "本清單由 tools/sync_authority_data.py 自動產生，嚴禁手動修改 vendor/ 下之權威快照。",
        "files": entries,
    }
    out = VENDOR_DIR / "sync_manifest.json"
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nSynced {len(entries)} files -> {out}")


if __name__ == "__main__":
    main()
