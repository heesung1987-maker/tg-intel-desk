"""
원본 TG Intel Desk 데이터(docs/)에서 R&R(리앤리 / Risk & Return / tier0)을
100% 제거하고, 외부 배포용 읽기 전용 정적 사이트를 dist_public/ 폴더에 생성합니다.
"""

from __future__ import annotations

import json
import re
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DOCS_DIR = ROOT_DIR / "docs"
CONFIG_PATH = ROOT_DIR / "config" / "sources.json"
WATCHLIST_PATH = ROOT_DIR / "config" / "watchlist.json"
DIST_DIR = ROOT_DIR / "dist_public"

KST = timezone(timedelta(hours=9))
RNR_TEXT_RE = re.compile(r"(?:risk\s*&\s*return|r\s*&\s*r|리앤리)", re.IGNORECASE)
RNR_WEEKLY_ONLY_RE = re.compile(r"^\d{1,2}\s*월\s*\d{1,2}(?:\s*[-~]\s*\d{1,2})?\s*주차$")

STANCE_PAIRS = [
    ("dovish_rates_down", "hawkish_rates_up", "금리 하락(비둘기)", "금리 상승(매파)"),
    ("steepener", "flattener", "커브 스티프닝", "커브 플래트닝"),
    ("usd_bull", "usd_bear", "달러 강세·환율 상승", "달러 약세·환율 하락"),
]

STANCE_LABELS = {
    "dovish_rates_down": "금리 하락 / Dovish",
    "hawkish_rates_up": "금리 상승 / Hawkish",
    "steepener": "스티프닝",
    "flattener": "플래트닝",
    "usd_bull": "달러 강세 / 환율 상승",
    "usd_bear": "달러 약세 / 환율 하락",
    "neutral": "중립 / 팩트",
}


def _parse_date(date_str: str) -> datetime | None:
    try:
        return datetime.strptime(date_str[:10], "%Y-%m-%d").replace(tzinfo=KST)
    except Exception:
        return None


def flatten_tree_items(intel: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for l1 in intel.get("tree", []):
        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                items.append({**item, "l1_id": l1["id"], "l1_label": l1["label"], "l2_id": l2["id"], "l2_label": l2["label"]})
    return items


def is_rnr_text(text: str | None) -> bool:
    s = (text or "").strip()
    if not s:
        return False
    return bool(RNR_TEXT_RE.search(s) or RNR_WEEKLY_ONLY_RE.match(s))


def sanitize_intel(intel: dict[str, Any]) -> dict[str, Any]:
    clean_tree: list[dict[str, Any]] = []
    room_counts: dict[str, dict[str, Any]] = {}

    total_items = 0
    new_items = 0
    high_items = 0
    tier1_items = 0
    delta_items = 0
    total_l2 = 0

    for l1 in intel.get("tree", []):
        if l1.get("id") == "rnr" or is_rnr_text(l1.get("label")):
            continue

        clean_children: list[dict[str, Any]] = []
        for l2 in l1.get("children", []):
            if is_rnr_text(l2.get("label")):
                continue

            clean_items: list[dict[str, Any]] = []
            for item in l2.get("items", []):
                if item.get("tier") == "tier0":
                    continue

                raw_sources = item.get("sources") or []
                clean_sources = [
                    s
                    for s in raw_sources
                    if isinstance(s, dict)
                    and s.get("tier") != "tier0"
                    and not is_rnr_text(s.get("room_name"))
                ]
                if raw_sources and not clean_sources:
                    continue

                if is_rnr_text(item.get("title")):
                    continue

                item_copy = dict(item)
                item_copy["sources"] = clean_sources
                item_copy["tags"] = [
                    t for t in (item.get("tags") or []) if not is_rnr_text(str(t))
                ]
                clean_items.append(item_copy)

                total_items += 1
                if item_copy.get("is_new"):
                    new_items += 1
                if item_copy.get("importance") == "high":
                    high_items += 1
                if item_copy.get("tier") in {"tier05", "tier1"}:
                    tier1_items += 1
                if item_copy.get("is_delta"):
                    delta_items += 1

                for src in clean_sources:
                    rid = src.get("room_id") or src.get("room_name")
                    if not rid:
                        continue
                    entry = room_counts.setdefault(
                        rid,
                        {
                            "id": rid,
                            "name": src.get("room_name", rid),
                            "type": src.get("room_type", "channel"),
                            "tier": src.get("tier", "tier3"),
                            "item_count": 0,
                            "new_count": 0,
                        },
                    )
                    entry["item_count"] += 1
                    if item_copy.get("is_new"):
                        entry["new_count"] += 1

            if clean_items:
                clean_children.append(
                    {
                        "id": l2["id"],
                        "label": l2["label"],
                        "items": clean_items,
                    }
                )
                total_l2 += 1

        if clean_children:
            clean_tree.append(
                {
                    "id": l1["id"],
                    "label": l1["label"],
                    "children": clean_children,
                }
            )

    tier_order = {"tier05": 0, "tier1": 1, "tier2": 2, "tier3": 3}
    clean_rooms_index = sorted(
        room_counts.values(),
        key=lambda r: (tier_order.get(r.get("tier", "tier3"), 3), -r["item_count"], r["name"]),
    )

    clean_brief = [
        line for line in (intel.get("daily_brief") or []) if not is_rnr_text(str(line))
    ]

    return {
        "is_sample": False,
        "updated_at": intel.get("updated_at"),
        "last_checked_at": intel.get("last_checked_at"),
        "sync_mode": intel.get("sync_mode", "incremental"),
        "stats": {
            "total_categories": len(clean_tree),
            "total_subcategories": total_l2,
            "total_items": total_items,
            "new_items": new_items,
            "high_items": high_items,
            "tier1_items": tier1_items,
            "delta_items": delta_items,
            "scanned_rooms": len(clean_rooms_index),
            "active_rooms": len(clean_rooms_index),
        },
        "daily_brief": clean_brief,
        "tree": clean_tree,
        "rooms_index": clean_rooms_index,
    }


def rebuild_public_signals(
    clean_intel: dict[str, Any],
    orig_signals: dict[str, Any] | None,
    watchlist: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    now_kst = datetime.now(KST)
    cutoff_7d = now_kst - timedelta(days=7)
    cutoff_14d = now_kst - timedelta(days=14)
    weights = config.get("tiers", {}).get("weights", {"tier05": 4, "tier1": 3, "tier2": 2, "tier3": 1})

    all_items = flatten_tree_items(clean_intel)
    items_7d: list[dict[str, Any]] = []
    items_prev_7d: list[dict[str, Any]] = []

    for it in all_items:
        dt = _parse_date(it.get("date", ""))
        if dt is None or dt >= cutoff_7d:
            items_7d.append(it)
        elif dt >= cutoff_14d:
            items_prev_7d.append(it)

    consensus_radar: list[dict[str, Any]] = []
    view_divergence: list[dict[str, Any]] = []

    for asset in watchlist.get("assets", []):
        aid = asset["id"]
        matched_7d = [it for it in items_7d if aid in (it.get("assets") or [])]
        matched_prev = [it for it in items_prev_7d if aid in (it.get("assets") or [])]

        unique_rooms: dict[str, str] = {}
        tier1_rooms: set[str] = set()
        weighted_score = 0
        stance_buckets: dict[str, list[dict[str, Any]]] = {}

        for it in matched_7d:
            t = it.get("tier", "tier3")
            weighted_score += int(weights.get(t, 1))
            for s in it.get("sources") or []:
                rid = s.get("room_id") or s.get("room_name")
                rname = s.get("room_name", "")
                if rid and rname:
                    unique_rooms[rid] = rname
                if s.get("tier") in {"tier05", "tier1"} or t in {"tier05", "tier1"}:
                    if rname:
                        tier1_rooms.add(rname)
            st = it.get("stance", "neutral")
            if st != "neutral":
                stance_buckets.setdefault(st, []).append(it)

        consensus_radar.append(
            {
                "asset_id": aid,
                "label": asset["label"],
                "group": asset.get("group", "Macro"),
                "axis": asset.get("axis", "macro"),
                "item_count_7d": len(matched_7d),
                "prev_count_7d": len(matched_prev),
                "unique_rooms": len(unique_rooms),
                "tier1_rooms": sorted(tier1_rooms)[:6],
                "weighted_score": weighted_score,
                "stance_counts": {k: len(v) for k, v in stance_buckets.items()},
                "top_items": [
                    {
                        "id": it["id"],
                        "title": it["title"],
                        "date": it.get("date", ""),
                        "tier": it.get("tier", "tier3"),
                        "stance": it.get("stance", "neutral"),
                        "room": (it.get("sources") or [{}])[0].get("room_name", ""),
                    }
                    for it in matched_7d[:4]
                ],
            }
        )

        for side_a_key, side_b_key, side_a_lbl, side_b_lbl in STANCE_PAIRS:
            list_a = stance_buckets.get(side_a_key, [])
            list_b = stance_buckets.get(side_b_key, [])
            if list_a and list_b:
                view_divergence.append(
                    {
                        "asset_id": aid,
                        "asset_label": asset["label"],
                        "group": asset.get("group", "Macro"),
                        "side_a": {
                            "stance": side_a_key,
                            "label": side_a_lbl,
                            "count": len(list_a),
                            "points": [
                                {
                                    "title": x["title"],
                                    "summary": x.get("summary", "")[:140],
                                    "room": (x.get("sources") or [{}])[0].get("room_name", ""),
                                    "tier": x.get("tier", "tier3"),
                                    "date": x.get("date", ""),
                                }
                                for x in list_a[:3]
                            ],
                        },
                        "side_b": {
                            "stance": side_b_key,
                            "label": side_b_lbl,
                            "count": len(list_b),
                            "points": [
                                {
                                    "title": x["title"],
                                    "summary": x.get("summary", "")[:140],
                                    "room": (x.get("sources") or [{}])[0].get("room_name", ""),
                                    "tier": x.get("tier", "tier3"),
                                    "date": x.get("date", ""),
                                }
                                for x in list_b[:3]
                            ],
                        },
                    }
                )

    consensus_radar.sort(key=lambda x: (-x["weighted_score"], -x["unique_rooms"], x["label"]))

    tier_rank = {"tier05": 0, "tier1": 1, "tier2": 2, "tier3": 3}
    delta_items = [it for it in items_7d if it.get("is_delta")]
    delta_items.sort(key=lambda x: (x.get("date", ""), -tier_rank.get(x.get("tier", "tier3"), 3)), reverse=True)
    thesis_deltas = [
        {
            "id": it["id"],
            "title": it["title"],
            "delta_note": it.get("delta_note") or it.get("summary", "")[:140],
            "date": it.get("date", ""),
            "tier": it.get("tier", "tier3"),
            "stance": it.get("stance", "neutral"),
            "stance_label": STANCE_LABELS.get(it.get("stance", "neutral"), "중립"),
            "assets": it.get("assets", []),
            "room": (it.get("sources") or [{}])[0].get("room_name", ""),
        }
        for it in delta_items[:12]
    ]

    house_map: dict[str, dict[str, Any]] = {}
    for it in items_7d:
        if it.get("tier") not in {"tier05", "tier1"}:
            continue
        for s in it.get("sources") or []:
            src_tier = s.get("tier") or it.get("tier", "tier1")
            if src_tier not in {"tier05", "tier1"}:
                continue
            rname = s.get("room_name", "").strip()
            if not rname or is_rnr_text(rname):
                continue
            h = house_map.setdefault(
                rname,
                {
                    "room_id": s.get("room_id", ""),
                    "room_name": rname,
                    "tier": src_tier,
                    "item_count": 0,
                    "latest_date": it.get("date", ""),
                    "stances": {},
                    "assets": set(),
                    "highlights": [],
                },
            )
            h["item_count"] += 1
            if it.get("date", "") > h["latest_date"]:
                h["latest_date"] = it.get("date", "")
            st = it.get("stance", "neutral")
            if st != "neutral":
                h["stances"][st] = h["stances"].get(st, 0) + 1
            for a in it.get("assets") or []:
                h["assets"].add(a)
            if len(h["highlights"]) < 3:
                h["highlights"].append({"title": it["title"], "stance": st, "date": it.get("date", "")})

    house_views = []
    for h in house_map.values():
        dominant_stance = max(h["stances"].items(), key=lambda kv: kv[1])[0] if h["stances"] else "neutral"
        house_views.append(
            {
                "room_id": h["room_id"],
                "room_name": h["room_name"],
                "tier": h["tier"],
                "item_count": h["item_count"],
                "latest_date": h["latest_date"],
                "dominant_stance": dominant_stance,
                "dominant_stance_label": STANCE_LABELS.get(dominant_stance, "중립"),
                "assets": sorted(h["assets"]),
                "highlights": h["highlights"],
            }
        )
    house_views.sort(key=lambda h: (tier_rank.get(h["tier"], 3), -h["item_count"], h["room_name"]))

    catalysts = [
        c
        for c in ((orig_signals or {}).get("catalyst_calendar") or [])
        if isinstance(c, dict)
        and not is_rnr_text(c.get("source_room"))
        and not is_rnr_text(c.get("event"))
        and not is_rnr_text(c.get("watch_point"))
    ]

    return {
        "generated_at": (orig_signals or {}).get("generated_at") or now_kst.isoformat(),
        "window_days": 7,
        "watchlist": watchlist.get("assets", []),
        "consensus_radar": consensus_radar,
        "view_divergence": view_divergence,
        "thesis_deltas": thesis_deltas,
        "house_views": house_views,
        "catalyst_calendar": catalysts,
    }


def sanitize_weekly_reports(reports: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for r in reports:
        if not isinstance(r, dict):
            continue
        cleaned.append(
            {
                "week_id": r.get("week_id", ""),
                "period": r.get("period", ""),
                "generated_at": r.get("generated_at", ""),
                "source_count": r.get("source_count", 0),
                "title": r.get("title", ""),
                "executive_summary": [x for x in (r.get("executive_summary") or []) if not is_rnr_text(str(x))],
                "rates_deep_dive": [x for x in (r.get("rates_deep_dive") or []) if not is_rnr_text(str(x))],
                "fx_deep_dive": [x for x in (r.get("fx_deep_dive") or []) if not is_rnr_text(str(x))],
                "rnr_highlights": [],
                "house_matrix": [
                    h
                    for h in (r.get("house_matrix") or [])
                    if isinstance(h, dict) and not is_rnr_text(h.get("house"))
                ],
                "thesis_delta": [x for x in (r.get("thesis_delta") or []) if not is_rnr_text(str(x))],
                "next_week_watch": [x for x in (r.get("next_week_watch") or []) if not is_rnr_text(str(x))],
            }
        )
    return cleaned


def build_public_html(raw_html: str) -> str:
    html = raw_html
    html = html.replace("TG Intel Desk — Macro · Rates · FX 리서치 데스크", "FICC Intel Desk — Macro · Rates · FX")
    html = html.replace("<h1>TG Intel Desk</h1>", "<h1>FICC Intel Desk</h1>")
    html = html.replace("Tier 0/0.5/1 핵심", "Tier 0.5/1 핵심")
    html = html.replace("Tier 0/1 핵심", "Tier 0.5/1 핵심")
    html = html.replace("⭐ T0(HS) + T0.5 + T1 핵심", "⭐ T0.5 오피니언 + T1 핵심")
    html = html.replace("⭐ T0(R&amp;R) + T0.5 + T1 핵심", "⭐ T0.5 오피니언 + T1 핵심")
    html = html.replace("⭐ T0(R&amp;R) + T1 핵심", "⭐ T0.5 + T1 핵심")
    html = html.replace(" + 최신 HS 방 전체", "")
    html = html.replace(" + 최신 R&amp;R 방 전체", "")
    # 배포용에서는 설정·업데이트·Q&A 탭을 깔끔하게 숨기는 읽기 전용 스타일 주입
    readonly_css = (
        "<style>"
        "#settingsBtn, #updateBtn, #bbResearchBtn, [data-view='bb'], #viewBbResearch, #bbModal, #bbReviseModal, [data-view='qa'], #viewQa, #updateModal, #settingsModal { display: none !important; }"
        "</style>\n</head>"
    )
    html = html.replace("</head>", readonly_css, 1)
    # Q&A 프리셋 문구 및 BB 모달(비공개 로컬 전용) 제거
    html = re.sub(r'<button class="qa-chip"[\s\S]*?</button>', "", html)
    html = re.sub(r'<!-- BB 심층 리서치 실행 모달 -->[\s\S]*?<!-- 설정 모달 -->', '<!-- 설정 모달 -->', html)
    return html


def build_public_js(raw_js: str) -> str:
    js = raw_js
    js = js.replace('tier0: { label: "T0 HS", cls: "badge-tier0" },', "")
    js = js.replace('tier0: { label: "T0 R&R", cls: "badge-tier0" },', "")
    js = js.replace('tier0: "⭐ Tier 0 · HS 최신 주차",', "")
    js = js.replace('tier0: "⭐ Tier 0 · R&R 최신 주차",', "")
    js = js.replace("Tier 0(HS), Tier 0.5(핵심 오피니언), Tier 1", "Tier 0.5(핵심 오피니언)와 Tier 1")
    js = js.replace("Tier 0(R&R), Tier 0.5(핵심 오피니언), Tier 1", "Tier 0.5(핵심 오피니언)와 Tier 1")
    js = js.replace("Tier 0(R&R)과 Tier 1", "Tier 1")
    js = js.replace("Tier 0/0.5/1:", "Tier 0.5/1:")
    js = js.replace("Tier 0/1:", "Tier 0.5/1:")
    js = js.replace("Tier 0/0.5/1 하우스·오피니언", "Tier 0.5/1 하우스·오피니언")
    js = js.replace("Tier 0/1 하우스", "Tier 0.5/1 하우스")
    js = js.replace(
        '<div class="weekly-block"><h3>4. HS 주간 핵심</h3>${renderList(r.rnr_highlights)}</div>',
        "",
    )
    js = js.replace(
        '<div class="weekly-block"><h3>4. R&amp;R 주간 핵심</h3>${renderList(r.rnr_highlights)}</div>',
        "",
    )
    js = js.replace("<h3>5. 하우스별 뷰 매트릭스</h3>", "<h3>4. 하우스별 뷰 매트릭스</h3>")
    js = js.replace("<h3>6. Thesis Delta (전주 대비 변화)</h3>", "<h3>5. Thesis Delta (전주 대비 변화)</h3>")
    js = js.replace("<h3>7. Next Week Watch</h3>", "<h3>6. Next Week Watch</h3>")
    js = js.replace("const BRAND_MASK_RE = /(?:Risk\\s*&\\s*Return|R\\s*&\\s*R|R&amp;R|리앤리)/gi;", "const BRAND_MASK_RE = /(?!)x/;")
    js = js.replace("\n- 본문에서 '리앤리'나 'Risk & Return' 대신 항상 'HS'로 표기하세요.", "")
    js = js.replace("R&amp;R", "핵심")
    js = js.replace("R&R", "핵심")
    return js


def build_public_site() -> None:
    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
    (DIST_DIR / "data").mkdir(parents=True, exist_ok=True)

    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    watchlist = (
        json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
        if WATCHLIST_PATH.exists()
        else {"assets": []}
    )

    intel_path = DOCS_DIR / "data" / "intel.json"
    if not intel_path.exists():
        raise RuntimeError(f"원본 데이터가 없습니다: {intel_path}")

    orig_intel = json.loads(intel_path.read_text(encoding="utf-8"))
    clean_intel = sanitize_intel(orig_intel)
    (DIST_DIR / "data" / "intel.json").write_text(
        json.dumps(clean_intel, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    orig_signals = None
    sig_path = DOCS_DIR / "data" / "signals.json"
    if sig_path.exists():
        orig_signals = json.loads(sig_path.read_text(encoding="utf-8"))
    clean_signals = rebuild_public_signals(clean_intel, orig_signals, watchlist, config)
    (DIST_DIR / "data" / "signals.json").write_text(
        json.dumps(clean_signals, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    weekly_path = DOCS_DIR / "data" / "weekly_reports.json"
    if weekly_path.exists():
        orig_weekly = json.loads(weekly_path.read_text(encoding="utf-8"))
        clean_weekly = sanitize_weekly_reports(orig_weekly if isinstance(orig_weekly, list) else [])
        (DIST_DIR / "data" / "weekly_reports.json").write_text(
            json.dumps(clean_weekly, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    # 정적 프론트엔드 파일(읽기 전용 패치 적용) 복사
    (DIST_DIR / "index.html").write_text(
        build_public_html((DOCS_DIR / "index.html").read_text(encoding="utf-8")),
        encoding="utf-8",
    )
    shutil.copy2(DOCS_DIR / "styles.css", DIST_DIR / "styles.css")
    (DIST_DIR / "app.js").write_text(
        build_public_js((DOCS_DIR / "app.js").read_text(encoding="utf-8")),
        encoding="utf-8",
    )
    (DIST_DIR / ".nojekyll").write_text("", encoding="utf-8")

    print(
        f"[배포용 빌드 완료] {DIST_DIR} | "
        f"인사이트 {clean_intel['stats']['total_items']}건 (R&R 완전 제외) | "
        f"활성 채널 {clean_intel['stats']['active_rooms']}개 | "
        f"Tier 1 하우스 {len(clean_signals['house_views'])}곳",
        flush=True,
    )


if __name__ == "__main__":
    build_public_site()
