"""
최근 7일 아카이브 + R&R 최신 주차 + 시그널 데이터를 종합해
주간 매크로·금리·FX 딥다이브 리포트를 생성합니다.
출력:
- docs/data/weekly_reports.json (대시보드 주간 리포트 탭용)
- docs/archive/weekly-YYYY-Www.md (독립 마크다운 리포트)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types

ROOT_DIR = Path(__file__).resolve().parent.parent
ARCHIVE_DIR = ROOT_DIR / "state" / "archive"
INTEL_PATH = ROOT_DIR / "docs" / "data" / "intel.json"
SIGNALS_PATH = ROOT_DIR / "docs" / "data" / "signals.json"
WEEKLY_JSON_PATH = ROOT_DIR / "docs" / "data" / "weekly_reports.json"
WEEKLY_MD_DIR = ROOT_DIR / "docs" / "archive"

KST = timezone(timedelta(hours=9))
DEFAULT_MODEL = "gemini-3.5-flash-lite"
RETRY_SEC_RE = re.compile(r"retry in\s+(\d+(?:\.\d+)?)s", re.IGNORECASE)


def load_last_7d_records() -> list[dict[str, Any]]:
    cutoff = (datetime.now(KST) - timedelta(days=7)).strftime("%Y-%m-%d")
    records: list[dict[str, Any]] = []

    if ARCHIVE_DIR.exists():
        for f in sorted(ARCHIVE_DIR.glob("*.jsonl"), reverse=True)[:2]:
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if str(rec.get("date", "")) >= cutoff:
                    records.append(rec)

    if not records and INTEL_PATH.exists():
        intel = json.loads(INTEL_PATH.read_text(encoding="utf-8"))
        for l1 in intel.get("tree", []):
            for l2 in l1.get("children", []):
                for it in l2.get("items", []):
                    if str(it.get("date", "")) >= cutoff:
                        records.append({**it, "l1_id": l1["id"], "l1_label": l1["label"], "l2_label": l2["label"]})

    tier_rank = {"tier0": 0, "tier05": 1, "tier1": 2, "tier2": 3, "tier3": 4}
    records.sort(
        key=lambda r: (tier_rank.get(r.get("tier", "tier3"), 4), -(1 if r.get("importance") == "high" else 0), r.get("date", "")),
    )
    return records


def build_weekly_report(force: bool = False) -> dict[str, Any] | None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("[경고] GEMINI_API_KEY가 없어 주간 리포트 생성을 건너뜁니다.", flush=True)
        return None

    now_kst = datetime.now(KST)
    iso_year, iso_week, _ = now_kst.isocalendar()
    week_id = f"{iso_year}-W{iso_week:02d}"
    period_start = (now_kst - timedelta(days=6)).strftime("%Y-%m-%d")
    period_end = now_kst.strftime("%Y-%m-%d")

    existing_reports: list[dict[str, Any]] = []
    if WEEKLY_JSON_PATH.exists():
        try:
            loaded = json.loads(WEEKLY_JSON_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                existing_reports = loaded
        except json.JSONDecodeError:
            existing_reports = []

    if not force and any(r.get("week_id") == week_id for r in existing_reports):
        print(f"[정보] 이번 주({week_id}) 주간 리포트가 이미 존재합니다.", flush=True)
        return None

    records = load_last_7d_records()
    if not records:
        print("[정보] 주간 리포트를 작성할 최근 7일 데이터가 없습니다.", flush=True)
        return None

    signals = {}
    if SIGNALS_PATH.exists():
        try:
            signals = json.loads(SIGNALS_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            signals = {}

    compact_records = [
        {
            "date": r.get("date"),
            "tier": r.get("tier", "tier3"),
            "cat": f"{r.get('l1_label')} > {r.get('l2_label')}",
            "stance": r.get("stance", "neutral"),
            "assets": r.get("assets", []),
            "is_delta": bool(r.get("is_delta", False)),
            "title": r.get("title"),
            "summary": r.get("summary"),
            "bullets": (r.get("bullets") or [])[:3],
            "rooms": [s.get("room_name") for s in (r.get("sources") or []) if s.get("room_name")][:3],
        }
        for r in records[:90]
    ]

    model_name = (
        os.environ.get("GEMINI_DEEP_MODEL", "").strip()
        or os.environ.get("GEMINI_MODEL", "").strip()
        or DEFAULT_MODEL
    )

    prompt = f"""당신은 글로벌 매크로 · 금리(채권) · FX(외환) 수석 스트래티지스트입니다.
아래는 {period_start} ~ {period_end} ({week_id}) 동안 텔레그램 Tier 0(R&R 최신 주차), Tier 1(핵심 채권·FX·매크로 애널리스트), Tier 2(글로벌 전략) 방에서 수집된 인사이트입니다.

기관 투자자 데스크 수준의 **주간 매크로·금리·FX 딥다이브 리포트**를 아래 JSON 스키마로 작성하세요.

[반드시 포함할 내용]
1. `executive_summary`: 이번 주 글로벌 금리·FX·매크로 핵심 내러티브 Top 5 (구체적 수치·금리/환율 레벨 포함)
2. `rates_deep_dive`: UST(2Y/10Y/커브) · KTB(3Y/10Y/수급) · JGB/Bund 핵심 분석 (2~3개 문단 불릿)
3. `fx_deep_dive`: DXY · USD/KRW · USD/JPY · EUR/CNH 핵심 분석 및 개입/수급 포인트
4. `rnr_highlights`: 이번 주차 R&R(리앤리) 방에서 반드시 기억해야 할 핵심 논점 3~5개
5. `house_matrix`: 주요 하우스/채널별 스탠스 요약 (최대 8곳)
6. `thesis_delta`: 지난주 대비 시장 컨센서스가 달라진 점 3~4개
7. `next_week_watch`: 다음 주 핵심 지표·중앙은행·국채 입찰 및 체크포인트 4~5개

반드시 JSON 형식으로만 반환:
{{
  "title": "주간 매크로·금리·FX 딥다이브 제목",
  "executive_summary": ["핵심 1", "핵심 2"],
  "rates_deep_dive": ["금리 분석 1", "금리 분석 2"],
  "fx_deep_dive": ["FX 분석 1", "FX 분석 2"],
  "rnr_highlights": ["R&R 핵심 1", "R&R 핵심 2"],
  "house_matrix": [
    {{"house": "하우스/채널명", "rates_view": "금리 뷰", "fx_view": "FX 뷰", "key_call": "핵심 콜 1줄"}}
  ],
  "thesis_delta": ["변화 1", "변화 2"],
  "next_week_watch": ["체크포인트 1", "체크포인트 2"]
}}

[주간 시그널 요약]
{json.dumps({"divergences": signals.get("view_divergence", [])[:6], "catalysts": signals.get("catalyst_calendar", [])[:8]}, ensure_ascii=False)}

[최근 7일 수집 인사이트]
{json.dumps(compact_records, ensure_ascii=False)}
"""

    client = genai.Client(api_key=api_key)
    parsed: dict[str, Any] | None = None
    last_exc: Exception | None = None

    for attempt in range(4):
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.25,
                ),
            )
            txt = (resp.text or "").strip()
            if txt.startswith("```"):
                txt = re.sub(r"^```(?:json)?\s*", "", txt)
                txt = re.sub(r"\s*```$", "", txt)
            parsed = json.loads(txt)
            break
        except Exception as exc:
            last_exc = exc
            err_msg = str(exc)
            if any(code in err_msg for code in ("404", "NOT_FOUND", "401", "403", "API_KEY_INVALID")):
                raise
            is_rate = "429" in err_msg or "RESOURCE_EXHAUSTED" in err_msg
            m = RETRY_SEC_RE.search(err_msg)
            wait_sec = min(int(float(m.group(1))) + 3, 65) if m else ((25 * (attempt + 1)) if is_rate else (5 * (attempt + 1)))
            print(f"[경고] 주간 리포트 Gemini 호출 실패 (시도 {attempt + 1}/4, {wait_sec}초 대기): {exc}", flush=True)
            if attempt < 3:
                time.sleep(wait_sec)

    if not isinstance(parsed, dict):
        raise RuntimeError(f"주간 리포트 생성 실패: {last_exc}")

    report_obj = {
        "week_id": week_id,
        "period": f"{period_start} ~ {period_end}",
        "generated_at": now_kst.isoformat(),
        "source_count": len(records),
        "title": parsed.get("title") or f"{week_id} 주간 매크로·금리·FX 딥다이브",
        "executive_summary": parsed.get("executive_summary", []),
        "rates_deep_dive": parsed.get("rates_deep_dive", []),
        "fx_deep_dive": parsed.get("fx_deep_dive", []),
        "rnr_highlights": parsed.get("rnr_highlights", []),
        "house_matrix": parsed.get("house_matrix", []),
        "thesis_delta": parsed.get("thesis_delta", []),
        "next_week_watch": parsed.get("next_week_watch", []),
    }

    updated_list = [r for r in existing_reports if r.get("week_id") != week_id]
    updated_list.insert(0, report_obj)
    updated_list = updated_list[:24]

    WEEKLY_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    WEEKLY_JSON_PATH.write_text(
        json.dumps(updated_list, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    # 마크다운 아카이브 저장
    WEEKLY_MD_DIR.mkdir(parents=True, exist_ok=True)
    md_lines = [
        f"# {report_obj['title']} ({week_id})",
        f"- 기간: {report_obj['period']} | 분석 항목: {report_obj['source_count']}건",
        "",
        "## 1. Executive Summary",
        *[f"- {x}" for x in report_obj["executive_summary"]],
        "",
        "## 2. 금리·채권 딥다이브 (Rates)",
        *[f"- {x}" for x in report_obj["rates_deep_dive"]],
        "",
        "## 3. 외환 딥다이브 (FX)",
        *[f"- {x}" for x in report_obj["fx_deep_dive"]],
        "",
        "## 4. R&R 주간 핵심",
        *[f"- {x}" for x in report_obj["rnr_highlights"]],
        "",
        "## 5. 하우스별 뷰 매트릭스",
        "| 하우스 | 금리 뷰 | FX 뷰 | 핵심 콜 |",
        "| :--- | :--- | :--- | :--- |",
        *[
            f"| {h.get('house', '')} | {h.get('rates_view', '')} | {h.get('fx_view', '')} | {h.get('key_call', '')} |"
            for h in report_obj["house_matrix"]
        ],
        "",
        "## 6. Thesis Delta (전주 대비 변화)",
        *[f"- {x}" for x in report_obj["thesis_delta"]],
        "",
        "## 7. Next Week Watch",
        *[f"- {x}" for x in report_obj["next_week_watch"]],
        "",
    ]
    (WEEKLY_MD_DIR / f"weekly-{week_id}.md").write_text("\n".join(md_lines), encoding="utf-8")
    print(f"[주간 리포트 생성 완료] {week_id} -> {WEEKLY_JSON_PATH}", flush=True)
    return report_obj


def main() -> None:
    parser = argparse.ArgumentParser(description="주간 매크로·금리·FX 딥다이브 리포트 생성기")
    parser.add_argument("--force", action="store_true", help="이번 주 리포트가 이미 있어도 재생성")
    args = parser.parse_args()
    build_weekly_report(force=args.force)


if __name__ == "__main__":
    main()
