"""
FICC(매크로·금리·FX) 리서치 시그널 엔진 & 시계열 아카이브 관리 모듈.
- 교차 언급 레이더 (Consensus Radar)
- FICC 뷰 충돌 매트릭스 (View Divergence)
- Thesis Delta (최근 논리 변화)
- Tier 1 하우스별 뷰 매트릭스 (House Views)
- 향후 2주 촉매(Catalyst) 캘린더
- 월별 누적 아카이브 (state/archive/YYYY-MM.jsonl) 및 Q&A 코퍼스 번들 (docs/archive/macro_corpus_YYYY-MM.md)
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types

KST = timezone(timedelta(hours=9))
DEFAULT_MODEL = "gemini-3.5-flash-lite"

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


def flatten_tree_items(intel: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for l1 in intel.get("tree", []):
        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                items.append(
                    {
                        **item,
                        "l1_id": l1["id"],
                        "l1_label": l1["label"],
                        "l2_id": l2["id"],
                        "l2_label": l2["label"],
                    }
                )
    return items


def load_recent_archive_context(archive_dir: Path, max_lines: int = 25) -> str:
    if not archive_dir.exists():
        return ""
    files = sorted(archive_dir.glob("*.jsonl"), reverse=True)[:2]
    records: list[dict[str, Any]] = []
    for f in files:
        for line in f.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if rec.get("tier") in {"tier0", "tier05", "tier1", "tier2"}:
                records.append(rec)

    records.sort(key=lambda r: (r.get("date", ""), r.get("added_at", "")), reverse=True)
    lines = [
        f"- [{r.get('date')}] ({r.get('tier', '').upper()} / {r.get('stance', 'neutral')}) {r.get('title')}: {r.get('summary', '')[:120]}"
        for r in records[:max_lines]
    ]
    return "\n".join(lines)


def update_archive_and_corpus(
    intel: dict[str, Any],
    archive_dir: Path,
    corpus_dir: Path,
) -> int:
    """
    현재 트리의 모든 항목을 월별 JSONL 아카이브(state/archive/YYYY-MM.jsonl)에
    중복 없이 누적 저장하고, 이번 달 Q&A/NotebookLM용 마크다운 번들을 갱신합니다.
    """
    archive_dir.mkdir(parents=True, exist_ok=True)
    corpus_dir.mkdir(parents=True, exist_ok=True)

    all_items = flatten_tree_items(intel)
    by_month: dict[str, list[dict[str, Any]]] = {}

    for it in all_items:
        date_str = str(it.get("date") or datetime.now(KST).strftime("%Y-%m-%d"))
        month_key = date_str[:7] if len(date_str) >= 7 else datetime.now(KST).strftime("%Y-%m")
        by_month.setdefault(month_key, []).append(it)

    total_added = 0
    for month_key, items in by_month.items():
        jsonl_path = archive_dir / f"{month_key}.jsonl"
        existing_map: dict[str, dict[str, Any]] = {}
        if jsonl_path.exists():
            for line in jsonl_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                    if rec.get("id"):
                        existing_map[rec["id"]] = rec
                except json.JSONDecodeError:
                    continue

        for it in items:
            if it["id"] not in existing_map:
                total_added += 1
            existing_map[it["id"]] = {
                "id": it["id"],
                "date": it.get("date", ""),
                "added_at": it.get("added_at", ""),
                "tier": it.get("tier", "tier3"),
                "l1_id": it.get("l1_id", ""),
                "l1_label": it.get("l1_label", ""),
                "l2_label": it.get("l2_label", ""),
                "importance": it.get("importance", "medium"),
                "stance": it.get("stance", "neutral"),
                "assets": it.get("assets", []),
                "is_delta": bool(it.get("is_delta", False)),
                "delta_note": it.get("delta_note", ""),
                "title": it.get("title", ""),
                "summary": it.get("summary", ""),
                "bullets": it.get("bullets", []),
                "tags": it.get("tags", []),
                "sources": it.get("sources", []),
            }

        sorted_recs = sorted(
            existing_map.values(),
            key=lambda r: (r.get("date", ""), r.get("added_at", "")),
            reverse=True,
        )
        jsonl_path.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in sorted_recs) + "\n",
            encoding="utf-8",
        )

        # NotebookLM / 로컬 RAG 질의용 월별 마크다운 코퍼스 생성 (Tier 0/1/2 우선)
        md_lines = [
            f"# Macro · Rates · FX 리서치 아카이브 ({month_key})",
            f"- 생성 시각: {datetime.now(KST).strftime('%Y-%m-%d %H:%M KST')}",
            f"- 누적 항목: {len(sorted_recs)}건",
            "",
        ]
        for r in sorted_recs:
            if r.get("tier") == "tier3" and r.get("importance") == "low":
                continue
            rooms = ", ".join(
                dict.fromkeys(s.get("room_name", "") for s in r.get("sources", []) if s.get("room_name"))
            )
            assets_str = ", ".join(r.get("assets", []))
            md_lines.append(
                f"## [{r.get('date')}] {r.get('title')} "
                f"({r.get('tier', '').upper()} | {r.get('l1_label')} > {r.get('l2_label')})"
            )
            meta_parts = [f"출처: {rooms}"]
            if assets_str:
                meta_parts.append(f"자산: {assets_str}")
            if r.get("stance") and r.get("stance") != "neutral":
                meta_parts.append(f"스탠스: {STANCE_LABELS.get(r['stance'], r['stance'])}")
            if r.get("is_delta") and r.get("delta_note"):
                meta_parts.append(f"변화(Delta): {r['delta_note']}")
            md_lines.append("- " + " | ".join(meta_parts))
            md_lines.append(f"- 요약: {r.get('summary')}")
            for b in r.get("bullets", []):
                md_lines.append(f"  - {b}")
            md_lines.append("")

        corpus_path = corpus_dir / f"macro_corpus_{month_key}.md"
        corpus_path.write_text("\n".join(md_lines), encoding="utf-8")

    print(f"[아카이브 갱신] 신규 아카이브 저장 {total_added}건 ({len(by_month)}개월 코퍼스 갱신)", flush=True)
    return total_added


def _parse_date(date_str: str) -> datetime | None:
    try:
        return datetime.strptime(date_str[:10], "%Y-%m-%d").replace(tzinfo=KST)
    except Exception:
        return None


def extract_catalyst_calendar(recent_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    today_str = datetime.now(KST).strftime("%Y-%m-%d")
    end_str = (datetime.now(KST) + timedelta(days=16)).strftime("%Y-%m-%d")

    ficc_items = [
        it
        for it in recent_items
        if it.get("tier") in {"tier0", "tier05", "tier1", "tier2"}
        or it.get("l1_id") in {"central-bank", "rates", "fx", "macro", "rnr"}
    ][:45]

    if api_key and ficc_items:
        model_name = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
        compact = [
            {
                "date": it.get("date"),
                "title": it.get("title"),
                "summary": it.get("summary"),
                "bullets": it.get("bullets", [])[:3],
                "room": (it.get("sources") or [{}])[0].get("room_name", ""),
            }
            for it in ficc_items
        ]
        prompt = f"""오늘 날짜는 {today_str}입니다.
아래 최근 리서치 항목들에서 **{today_str} ~ {end_str} 사이에 예정된 매크로·금리·FX 핵심 이벤트/촉매(Catalyst)**만 추출하세요.
(예: FOMC, 금통위, BOJ, ECB, CPI/PCE, NFP/고용, 미·한 국채 입찰, 관세/정책 발표, 주요 연설)

반드시 아래 JSON 형식으로만 반환하세요. 날짜가 명확하지 않은 추측 일정은 제외하세요:
{{
  "events": [
    {{
      "date": "YYYY-MM-DD",
      "event": "이벤트명 (예: 미국 11월 CPI 발표)",
      "region": "US | KR | JP | EU | CN | GLOBAL",
      "assets": ["ust-10y", "dxy"],
      "watch_point": "시장 컨센서스 및 금리/FX 경계 포인트 (1문장)",
      "source_room": "언급 채널명"
    }}
  ]
}}

[최근 리서치 항목]
{json.dumps(compact, ensure_ascii=False)}
"""
        try:
            client = genai.Client(api_key=api_key)
            resp = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.1,
                ),
            )
            txt = (resp.text or "").strip()
            if txt.startswith("```"):
                txt = re.sub(r"^```(?:json)?\s*", "", txt)
                txt = re.sub(r"\s*```$", "", txt)
            parsed = json.loads(txt)
            events = parsed.get("events", [])
            if isinstance(events, list):
                cleaned = [
                    e
                    for e in events
                    if isinstance(e, dict)
                    and str(e.get("date", ""))[:10] >= today_str
                    and e.get("event")
                ]
                cleaned.sort(key=lambda e: str(e.get("date", "")))
                return cleaned[:15]
        except Exception as exc:
            print(f"[경고] 촉매 캘린더 추출 실패: {exc}", flush=True)

    return []


def build_signals(
    intel: dict[str, Any],
    watchlist: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    now_kst = datetime.now(KST)
    cutoff_7d = now_kst - timedelta(days=7)
    cutoff_14d = now_kst - timedelta(days=14)
    weights = config.get("tiers", {}).get("weights", {"tier0": 4, "tier05": 4, "tier1": 3, "tier2": 2, "tier3": 1})

    all_items = flatten_tree_items(intel)
    items_7d: list[dict[str, Any]] = []
    items_prev_7d: list[dict[str, Any]] = []

    for it in all_items:
        dt = _parse_date(it.get("date", ""))
        if dt is None or dt >= cutoff_7d:
            items_7d.append(it)
        elif dt >= cutoff_14d:
            items_prev_7d.append(it)

    # 1. 교차 언급 레이더 (Consensus Radar) + 2. FICC 뷰 충돌 매트릭스 (View Divergence)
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
                if s.get("tier") in {"tier0", "tier05", "tier1"} or t in {"tier0", "tier05", "tier1"}:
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

        # 뷰 충돌 탐지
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

    # 3. Thesis Delta (전주/기존 뷰 대비 변화 항목)
    tier_rank = {"tier0": 0, "tier05": 1, "tier1": 2, "tier2": 3, "tier3": 4}
    delta_items = [it for it in items_7d if it.get("is_delta")]
    delta_items.sort(key=lambda x: (tier_rank.get(x.get("tier", "tier3"), 4), x.get("date", "")), reverse=False)
    delta_items.sort(key=lambda x: (x.get("date", ""), -tier_rank.get(x.get("tier", "tier3"), 4)), reverse=True)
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

    # 4. Tier 0/0.5/1 하우스·오피니언 최근 뷰 매트릭스
    house_map: dict[str, dict[str, Any]] = {}
    for it in items_7d:
        if it.get("tier") not in {"tier0", "tier05", "tier1"}:
            continue
        for s in it.get("sources") or []:
            src_tier = s.get("tier") or it.get("tier", "tier1")
            if src_tier not in {"tier0", "tier05", "tier1"}:
                continue
            rname = s.get("room_name", "").strip()
            if not rname:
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
                h["highlights"].append(
                    {
                        "title": it["title"],
                        "stance": st,
                        "date": it.get("date", ""),
                    }
                )

    house_views = []
    for h in house_map.values():
        dominant_stance = (
            max(h["stances"].items(), key=lambda kv: kv[1])[0]
            if h["stances"]
            else "neutral"
        )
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
    house_views.sort(key=lambda h: (tier_rank.get(h["tier"], 4), -h["item_count"], h["room_name"]))

    # 5. 향후 2주 촉매 캘린더
    catalyst_calendar = extract_catalyst_calendar(items_7d)

    payload = {
        "generated_at": now_kst.isoformat(),
        "window_days": 7,
        "watchlist": watchlist.get("assets", []),
        "consensus_radar": consensus_radar,
        "view_divergence": view_divergence,
        "thesis_deltas": thesis_deltas,
        "house_views": house_views,
        "catalyst_calendar": catalyst_calendar,
    }
    print(
        f"[시그널 생성 완료] 레이더={len(consensus_radar)}개 자산 / "
        f"뷰 충돌={len(view_divergence)}건 / Delta={len(thesis_deltas)}건 / "
        f"하우스={len(house_views)}곳 / 촉매={len(catalyst_calendar)}건",
        flush=True,
    )
    return payload
