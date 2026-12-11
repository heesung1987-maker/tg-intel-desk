"""
수집된 텔레그램 대화 내용을 티어(Tier 0~3)별로 Gemini API로 분석하여
매크로·금리·FX 중심의 트리 구조로 병합·요약하고 대시보드용 JSON을 생성합니다.
(Phase 2: 무료 티어 속도 조절 + PDF/차트 미디어 태그 반영)
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types

KST = timezone(timedelta(hours=9))
ROOT_DIR = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT_DIR / "config" / "watchlist.json"

DEFAULT_MODEL = "gemini-3.5-flash-lite"
MAX_BATCH_CHARS = 70000
TIER1_BATCH_CHARS = 45000
RNR_BATCH_CHARS = 35000
RNR_BATCH_MAX_MSGS = 25
BATCH_PACE_SEC = 5.0
RNR_L1_ID = "rnr"
RETRY_SEC_RE = re.compile(r"retry in\s+(\d+(?:\.\d+)?)s", re.IGNORECASE)
RNR_WEEK_TAG_RE = re.compile(
    r"(\d{1,2}\s*월\s*\d{1,2}(?:\s*[-~]\s*\d{1,2})?\s*주차|\bW\d{1,2}\b)",
    re.IGNORECASE,
)

TIER_PRIORITY = {"tier0": 0, "tier1": 1, "tier2": 2, "tier3": 3}

VALID_STANCES = {
    "dovish_rates_down",
    "hawkish_rates_up",
    "steepener",
    "flattener",
    "usd_bull",
    "usd_bear",
    "neutral",
}

LEGACY_L1_REMAP = {
    "policy": ("macro", "거시지표·재정·지정학"),
    "crypto": ("cross-asset", "원자재·크로스에셋"),
    "sector": ("equity-sector", "기업·섹터·기타"),
    "equity": ("equity-sector", "기업·섹터·기타"),
    "tech": ("equity-sector", "기업·섹터·기타"),
    "general": ("equity-sector", "기업·섹터·기타"),
}


def load_watchlist() -> dict[str, Any]:
    if WATCHLIST_PATH.exists():
        try:
            return json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print("[경고] watchlist.json 파싱 실패. 기본 빈 목록을 사용합니다.", flush=True)
    return {"assets": []}


def slugify(text: str) -> str:
    cleaned = re.sub(r"[^\w가-힣]+", "-", text.strip().lower()).strip("-")
    if not cleaned:
        return hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
    return cleaned[:48]


def format_rnr_l1_label(room_name: str) -> str:
    m = RNR_WEEK_TAG_RE.search(room_name or "")
    if m:
        return f"R&R ({m.group(1).strip()})"
    return "R&R"


def match_watchlist_assets(text: str, watchlist: dict[str, Any]) -> list[str]:
    lower = (text or "").lower()
    matched: list[str] = []
    for asset in watchlist.get("assets", []):
        aid = asset.get("id", "")
        if not aid:
            continue
        aliases = asset.get("aliases", [])
        if any(str(a).lower() in lower for a in aliases if a):
            matched.append(aid)
    return matched


def infer_tier_from_sources(
    sources: list[dict[str, Any]],
    room_tier_map: dict[str, str],
    config: dict[str, Any],
) -> str:
    tiers_cfg = config.get("tiers", {})
    t1_ids = {str(x) for x in tiers_cfg.get("tier1_ids", [])}
    t2_ids = {str(x) for x in tiers_cfg.get("tier2_ids", [])}
    t1_pats = [p.lower() for p in tiers_cfg.get("tier1_name_patterns", []) if p]
    t2_pats = [p.lower() for p in tiers_cfg.get("tier2_name_patterns", []) if p]

    best = "tier3"
    for s in sources:
        rid = str(s.get("room_id") or "")
        rname = str(s.get("room_name") or "").lower()
        t = s.get("tier") or room_tier_map.get(rid)
        if not t:
            if rid in t1_ids or any(p in rname for p in t1_pats):
                t = "tier1"
            elif rid in t2_ids or any(p in rname for p in t2_pats):
                t = "tier2"
            else:
                t = "tier3"
        if TIER_PRIORITY.get(t, 3) < TIER_PRIORITY.get(best, 3):
            best = t
    return best


def extract_taxonomy_summary(tree: list[dict[str, Any]], seed_categories: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    seen_l1: set[str] = set()

    for seed in seed_categories:
        sid = seed["id"]
        if sid == RNR_L1_ID:
            continue
        seen_l1.add(sid)
        existing_node = next((n for n in tree if n["id"] == sid), None)
        children = [f"{c['label']}({c['id']})" for c in (existing_node or {}).get("children", [])][:12]
        child_txt = ", ".join(children) if children else seed.get("description", "")
        lines.append(f"- {seed['label']} ({sid}): {child_txt}")

    for node in tree:
        l1_id = node["id"]
        if l1_id == RNR_L1_ID or l1_id in seen_l1:
            continue
        children_labels = [f"{c['label']}({c['id']})" for c in node.get("children", [])][:10]
        lines.append(f"- {node['label']} ({l1_id}): {', '.join(children_labels)}")

    return "\n".join(lines)


def build_batches(rooms: list[dict[str, Any]], max_chars: int = MAX_BATCH_CHARS) -> list[list[dict[str, Any]]]:
    batches: list[list[dict[str, Any]]] = []
    current_batch: list[dict[str, Any]] = []
    current_size = 0

    for room in rooms:
        header = f"=== 방 이름: {room['name']} (유형: {room['type']}, 티어: {room.get('tier', 'tier3')}, ID: {room['id']}) ===\n"
        chunk_msgs: list[dict[str, Any]] = []
        chunk_size = len(header)

        for msg in room["messages"]:
            entry_len = len(msg["text"]) + 70
            if chunk_msgs and (current_size + chunk_size + entry_len > max_chars):
                current_batch.append({**room, "messages": chunk_msgs})
                batches.append(current_batch)
                current_batch = []
                current_size = 0
                chunk_msgs = []
                chunk_size = len(header)

            chunk_msgs.append(msg)
            chunk_size += entry_len

        if chunk_msgs:
            if current_batch and (current_size + chunk_size > max_chars):
                batches.append(current_batch)
                current_batch = []
                current_size = 0
            current_batch.append({**room, "messages": chunk_msgs})
            current_size += chunk_size

    if current_batch:
        batches.append(current_batch)

    return batches


def build_rnr_chunks(rnr_room: dict[str, Any]) -> list[list[dict[str, Any]]]:
    chunks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    cur_chars = 0

    for msg in rnr_room.get("messages", []):
        msg_len = len(msg.get("text", "")) + 80
        if cur and (len(cur) >= RNR_BATCH_MAX_MSGS or cur_chars + msg_len > RNR_BATCH_CHARS):
            chunks.append(cur)
            cur = []
            cur_chars = 0
        cur.append(msg)
        cur_chars += msg_len

    if cur:
        chunks.append(cur)

    return chunks


def format_batch_for_prompt(batch: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for room in batch:
        tier_label = room.get("tier", "tier3").upper()
        parts.append(f"### 방: {room['name']} | 티어: {tier_label} | 유형: {room['type']} | ID: {room['id']}")
        for m in room["messages"]:
            link_part = f" | 링크: {m['link']}" if m.get("link") else ""
            media_part = f" | 첨부:{m['media_kind'].upper()}" if m.get("media_kind") else ""
            parts.append(f"[{m['date']} #{m['id']}{media_part}{link_part}]\n{m['text']}")
        parts.append("")
    return "\n".join(parts)


def parse_json_response(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return json.loads(text)


def format_watchlist_hint(watchlist: dict[str, Any]) -> str:
    return ", ".join(
        f"{a['id']}({a['label']})" for a in watchlist.get("assets", []) if a.get("id")
    )


def call_gemini_extract(
    client: genai.Client,
    model_name: str,
    taxonomy_text: str,
    watchlist_hint: str,
    batch_text: str,
    tier_mode: str = "tier2",
) -> list[dict[str, Any]]:
    if tier_mode == "tier1":
        role_note = (
            "이 배치는 **Tier 1 핵심 채권·금리·FX·매크로 애널리스트 방**의 메시지(PDF 리포트·차트 분석 포함)입니다. "
            "하우스별 뷰, 금리/환율 타겟 레인지, 커브 방향, 국채 수급, 정책 경로 판단을 **누락 없이 정밀하게** 추출하세요."
        )
    elif tier_mode == "tier3":
        role_note = (
            "이 배치는 **Tier 3 일반 시황/주식 방** 중 매크로·금리·FX 키워드가 감지된 메시지입니다. "
            "거시·금리·환율·리스크 심리에 유의미한 핵심 이슈만 간결하게 압축 선별하세요."
        )
    else:
        role_note = (
            "이 배치는 **Tier 2 글로벌 매크로·외신·투자전략 방**입니다. 금리·FX·중앙은행·거시지표·크로스에셋 관점의 가치 있는 인사이트를 빠짐없이 정리하세요."
        )

    prompt = f"""당신은 매크로 · 금리(채권) · FX(외환) 전문 FICC 리서치 애널리스트입니다.
{role_note}

[공통 규칙]
1. 단순 인사, 잡담, 광고, 중복 스팸은 제외하세요.
2. 여러 방에서 **같은 이슈**를 다뤘다면 하나로 통합하고 `sources` 배열에 모든 출처 방을 기록하세요.
3. 반드시 아래 [기존 트리 분류]의 `l1_id`를 사용하세요 (`central-bank`, `rates`, `fx`, `macro`, `cross-asset`, `equity-sector`).
4. FICC 방향성(`stance`)을 정확히 태깅하세요:
   - `"dovish_rates_down"`: 비둘기파 / 금리 하락 / 채권 강세(롱 듀레이션)
   - `"hawkish_rates_up"`: 매파 / 금리 상승 / 채권 약세(숏 듀레이션)
   - `"steepener"`: 장단기 금리차 확대 / 커브 스티프닝
   - `"flattener"`: 장단기 금리차 축소 / 커브 플래트닝
   - `"usd_bull"`: 달러 강세 / USD·KRW 상승(원화 약세) / USD·JPY 상승
   - `"usd_bear"`: 달러 약세 / USD·KRW 하락(원화 강세) / USD·JPY 하락
   - `"neutral"`: 중립 / 방향성 없음 / 단순 팩트
5. `assets`에는 관련된 Watchlist ID를 모두 넣으세요: [{watchlist_hint}]
6. `is_delta`: 기존 컨센서스나 하우스 뷰 대비 **새로운 팩트·가이던스 수정·타겟 변경·분위기 반전**이 있으면 `true`로 표시하고 `delta_note`에 한 줄로 변화점을 적으세요.
7. `[PDF 리포트 분석]` 또는 `[첨부 차트/이미지 분석]`이 포함된 경우 핵심 수치·레인지·콜을 반드시 보존하세요.

[기존 트리 분류]
{taxonomy_text}

[출력 JSON 스키마]
반드시 아래 JSON 형식만 반환하세요:
{{
  "items": [
    {{
      "l1_id": "central-bank | rates | fx | macro | cross-asset | equity-sector",
      "l1_label": "L1 대분류 한글명",
      "l2_id": "영문/한글 슬러그",
      "l2_label": "L2 중분류 한글명",
      "title": "핵심 제목 (38자 내외)",
      "summary": "2~3문장 핵심 요약",
      "bullets": ["핵심 수치/논거/시사점 1", "핵심 수치/논거/시사점 2"],
      "importance": "high | medium | low",
      "stance": "dovish_rates_down | hawkish_rates_up | steepener | flattener | usd_bull | usd_bear | neutral",
      "assets": ["ust-10y", "usdkrw"],
      "is_delta": false,
      "delta_note": "",
      "tags": ["태그1", "태그2", "태그3"],
      "date": "YYYY-MM-DD",
      "sources": [
        {{
          "room_id": "방 ID 문자열",
          "room_name": "방 이름",
          "room_type": "channel | group | user",
          "excerpt": "원문 핵심 발췌 (180자 이내)",
          "link": "https://t.me/... 또는 null"
        }}
      ]
    }}
  ]
}}

[수집된 텔레그램 메시지]
{batch_text}
"""

    for attempt in range(4):
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.2,
                ),
            )
            parsed = parse_json_response(response.text)
            items = parsed.get("items", [])
            if isinstance(items, list):
                return items
            return []
        except Exception as exc:
            err_msg = str(exc)
            if any(code in err_msg for code in ("404", "NOT_FOUND", "401", "403", "API_KEY_INVALID")):
                raise RuntimeError(f"Gemini API 치명적 오류 (모델 또는 키 확인 필요): {err_msg}") from exc

            is_rate_limit = "429" in err_msg or "RESOURCE_EXHAUSTED" in err_msg
            retry_m = RETRY_SEC_RE.search(err_msg)
            if retry_m:
                wait_sec = min(int(float(retry_m.group(1))) + 3, 65)
            else:
                wait_sec = (22 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
            print(f"[경고] Gemini 호출 실패 (시도 {attempt + 1}/4, {wait_sec}초 대기): {exc}", flush=True)
            if attempt < 3:
                time.sleep(wait_sec)
    return []


def call_gemini_extract_rnr(
    client: genai.Client,
    model_name: str,
    rnr_room: dict[str, Any],
    chunk_messages: list[dict[str, Any]],
    existing_l2_labels: list[str],
    watchlist_hint: str,
) -> list[dict[str, Any]]:
    room_name = rnr_room["name"]
    room_id = rnr_room["id"]
    room_type = rnr_room["type"]

    chunk_text = format_batch_for_prompt(
        [{"id": room_id, "name": room_name, "type": room_type, "tier": "tier0", "messages": chunk_messages}]
    )
    existing_l2_hint = (
        ", ".join(existing_l2_labels)
        if existing_l2_labels
        else "매크로·통화정책, 금리·채권, 외환·FX, 섹터·종목, 리포트·차트, 기타 메모"
    )

    prompt = f"""당신은 매크로 · 금리 · FX 전문 리서치 애널리스트입니다.
아래는 사용자가 매주 빠짐없이 확인하는 핵심 주간 채널 **'{room_name}' (R&R)**의 메시지 목록입니다.

[핵심 규칙 - 누락 금지]
1. **임의로 몇 개만 고르거나 내용을 생략하지 마세요.** 단순 공지/인사만 빼고, **실질적 정보가 담긴 모든 메시지·PDF 리포트 분석·차트 분석·코멘트를 빠짐없이** 항목으로 정리하세요.
2. 하나의 글이 연속 메시지로 나뉜 경우에만 하나로 묶고, 서로 다른 주제·종목·이슈는 각각 별도 항목으로 만드세요.
3. 모든 항목의 `l1_id`는 반드시 `"rnr"`, `l1_label`은 반드시 `"R&R"`로 설정하세요.
4. `l2_label`은 간결한 한국어 중분류로 지정하고 가능하면 기존 중분류({existing_l2_hint})를 일관되게 재사용하세요.
5. `stance` (`dovish_rates_down`, `hawkish_rates_up`, `steepener`, `flattener`, `usd_bull`, `usd_bear`, `neutral`)와 `assets` ([{watchlist_hint}])를 함께 태깅하세요.

[출력 JSON 스키마]
반드시 아래 JSON 형식만 반환하세요:
{{
  "items": [
    {{
      "l1_id": "rnr",
      "l1_label": "R&R",
      "l2_id": "영문/한글 슬러그",
      "l2_label": "중분류 한글명",
      "title": "핵심 제목 (40자 내외)",
      "summary": "2~4문장 핵심 요약",
      "bullets": ["핵심 팩트/수치/시사점 1", "핵심 팩트/수치/시사점 2"],
      "importance": "high | medium | low",
      "stance": "neutral",
      "assets": [],
      "is_delta": false,
      "delta_note": "",
      "tags": ["태그1", "태그2", "태그3"],
      "date": "YYYY-MM-DD",
      "sources": [
        {{
          "room_id": "{room_id}",
          "room_name": "{room_name}",
          "room_type": "{room_type}",
          "excerpt": "원문 핵심 발췌 (200자 이내)",
          "link": "https://t.me/... 또는 null"
        }}
      ]
    }}
  ]
}}

[R&R 최신 주차 메시지]
{chunk_text}
"""

    for attempt in range(4):
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.15,
                ),
            )
            parsed = parse_json_response(response.text)
            items = parsed.get("items", [])
            if isinstance(items, list) and items:
                return items
        except Exception as exc:
            err_msg = str(exc)
            if any(code in err_msg for code in ("404", "NOT_FOUND", "401", "403", "API_KEY_INVALID")):
                raise RuntimeError(f"Gemini API 치명적 오류 (모델 또는 키 확인 필요): {err_msg}") from exc

            is_rate_limit = "429" in err_msg or "RESOURCE_EXHAUSTED" in err_msg
            retry_m = RETRY_SEC_RE.search(err_msg)
            if retry_m:
                wait_sec = min(int(float(retry_m.group(1))) + 3, 65)
            else:
                wait_sec = (22 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
            print(f"[경고] R&R Gemini 호출 실패 (시도 {attempt + 1}/4, {wait_sec}초 대기): {exc}", flush=True)
            if attempt < 3:
                time.sleep(wait_sec)

    fallback_items: list[dict[str, Any]] = []
    for m in chunk_messages:
        text = m.get("text", "").strip()
        if not text:
            continue
        first_line = text.splitlines()[0].strip()
        title = (first_line[:45] + "…") if len(first_line) > 45 else first_line
        fallback_items.append(
            {
                "l1_id": RNR_L1_ID,
                "l1_label": "R&R",
                "l2_id": "rnr-notes",
                "l2_label": "주간 원문 노트",
                "title": title,
                "summary": text[:300],
                "bullets": [],
                "importance": "medium",
                "stance": "neutral",
                "assets": [],
                "is_delta": False,
                "delta_note": "",
                "tags": ["R&R"],
                "date": m.get("date") or datetime.now(KST).strftime("%Y-%m-%d"),
                "sources": [
                    {
                        "room_id": room_id,
                        "room_name": room_name,
                        "room_type": room_type,
                        "excerpt": text[:240],
                        "link": m.get("link"),
                    }
                ],
            }
        )
    return fallback_items


def call_gemini_daily_brief(
    client: genai.Client,
    model_name: str,
    new_items: list[dict[str, Any]],
) -> list[str]:
    if not new_items:
        return []

    compact = [
        {
            "tier": it.get("tier", "tier3"),
            "category": f"{it.get('l1_label', '기타')} > {it.get('l2_label', '일반')}",
            "importance": it.get("importance", "medium"),
            "stance": it.get("stance", "neutral"),
            "is_delta": bool(it.get("is_delta", False)),
            "title": it.get("title", ""),
            "summary": it.get("summary", ""),
            "rooms": [s.get("room_name", "") for s in (it.get("sources") or []) if isinstance(s, dict)],
        }
        for it in new_items[:45]
        if it.get("title")
    ]
    if not compact:
        return []

    prompt = f"""아래는 방금 수집·정리된 시장 인사이트 목록입니다.
사용자의 메인 관심사는 **매크로 · 금리(채권) · FX(외환)**입니다.
Tier 0(R&R)과 Tier 1 핵심 채권·매크로 채널을 최우선으로 반영해 **오늘의 FICC 핵심 브리핑 4~5줄**을 작성하세요.
각 줄은 한 문장으로 간결하게 핵심 수치·방향성·뷰 변화(Delta)를 담아주세요.

반드시 JSON 형식으로만 반환:
{{"brief": ["문장 1", "문장 2", "문장 3", "문장 4"]}}

[신규 인사이트]
{json.dumps(compact, ensure_ascii=False)}
"""
    try:
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.25,
            ),
        )
        parsed = parse_json_response(response.text)
        brief = parsed.get("brief", [])
        if isinstance(brief, list):
            return [str(x).strip() for x in brief if str(x).strip()][:5]
    except Exception as exc:
        print(f"[경고] Daily Brief 생성 실패 (자동 폴백 사용): {exc}", flush=True)

    priority = {"high": 0, "medium": 1, "low": 2}
    ranked = sorted(new_items, key=lambda x: priority.get(x.get("importance", "medium"), 1))
    return [f"[{x.get('l2_label', '일반')}] {x.get('title', '')}" for x in ranked[:4] if x.get("title")]


def make_item_id(l1_id: str, l2_id: str, date_str: str, title: str) -> str:
    raw = f"{l1_id}|{l2_id}|{date_str}|{title.strip().lower()}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]
    return f"it-{date_str.replace('-', '')}-{digest}"


def _normalize_item_fields(
    raw: dict[str, Any],
    l1_id: str,
    l2_id: str,
    now_iso: str,
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
    default_source: dict[str, Any] | None = None,
    forced_tier: str | None = None,
) -> dict[str, Any] | None:
    title = str(raw.get("title") or "").strip()
    summary = str(raw.get("summary") or "").strip()
    if not title or not summary:
        return None

    date_str = str(raw.get("date") or datetime.now(KST).strftime("%Y-%m-%d"))[:10]
    item_id = make_item_id(l1_id, l2_id, date_str, title)

    importance = str(raw.get("importance") or "medium").lower()
    if importance not in {"high", "medium", "low"}:
        importance = "medium"

    stance = str(raw.get("stance") or "neutral").lower().strip()
    if stance not in VALID_STANCES:
        stance = "neutral"

    bullets = [str(b).strip() for b in (raw.get("bullets") or []) if str(b).strip()][:8]
    tags = [str(t).strip().lstrip("#") for t in (raw.get("tags") or []) if str(t).strip()][:8]

    sources_clean = []
    for s in raw.get("sources") or []:
        if not isinstance(s, dict):
            continue
        r_name = str(s.get("room_name") or (default_source or {}).get("room_name") or "").strip()
        if not r_name:
            continue
        r_id = str(s.get("room_id") or (default_source or {}).get("room_id") or "")
        r_tier = forced_tier or s.get("tier") or room_tier_map.get(r_id) or "tier3"
        sources_clean.append(
            {
                "room_id": r_id,
                "room_name": r_name,
                "room_type": str(s.get("room_type") or (default_source or {}).get("room_type") or "channel"),
                "tier": r_tier,
                "excerpt": str(s.get("excerpt") or "").strip()[:240],
                "link": s.get("link") or None,
            }
        )
    if not sources_clean and default_source:
        sources_clean.append(dict(default_source))

    tier = forced_tier or infer_tier_from_sources(sources_clean, room_tier_map, config)

    valid_asset_ids = {a["id"] for a in watchlist.get("assets", []) if a.get("id")}
    llm_assets = [str(a).strip() for a in (raw.get("assets") or []) if str(a).strip() in valid_asset_ids]
    full_text = " ".join([title, summary, " ".join(bullets), " ".join(tags)])
    alias_assets = match_watchlist_assets(full_text, watchlist)
    merged_assets = list(dict.fromkeys(llm_assets + alias_assets))

    is_delta = bool(raw.get("is_delta", False))
    delta_note = str(raw.get("delta_note") or "").strip()[:180]
    has_pdf = "[PDF" in full_text or any("[PDF" in (s.get("excerpt") or "") for s in sources_clean)
    has_chart = "[첨부 차트" in full_text or any("[첨부 차트" in (s.get("excerpt") or "") for s in sources_clean)
    has_media = has_pdf or has_chart

    if has_pdf and "PDF리포트" not in tags and len(tags) < 8:
        tags.append("PDF리포트")
    if has_chart and "차트분석" not in tags and len(tags) < 8:
        tags.append("차트분석")

    asset_label_map = {a["id"]: a["label"] for a in watchlist.get("assets", []) if a.get("id")}
    for aid in merged_assets[:3]:
        lbl = asset_label_map.get(aid)
        if lbl and lbl not in tags and len(tags) < 8:
            tags.append(lbl)

    return {
        "id": item_id,
        "title": title,
        "summary": summary,
        "bullets": bullets,
        "importance": importance,
        "tier": tier,
        "stance": stance,
        "assets": merged_assets,
        "is_delta": is_delta,
        "delta_note": delta_note,
        "has_media": has_media,
        "tags": tags,
        "date": date_str,
        "added_at": now_iso,
        "is_new": True,
        "sources": sources_clean,
    }


def build_rnr_l1_node(
    rnr_room: dict[str, Any],
    rnr_raw_items: list[dict[str, Any]],
    prev_rnr_item_ids: set[str],
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
) -> tuple[dict[str, Any], int]:
    now_iso = datetime.now(KST).isoformat()
    l1_label = format_rnr_l1_label(rnr_room["name"])
    l1_node: dict[str, Any] = {
        "id": RNR_L1_ID,
        "label": l1_label,
        "children": [],
    }
    seen_ids: set[str] = set()
    new_count = 0

    default_src = {
        "room_id": rnr_room["id"],
        "room_name": rnr_room["name"],
        "room_type": rnr_room["type"],
        "tier": "tier0",
        "excerpt": "",
        "link": None,
    }

    for raw in rnr_raw_items:
        l2_label = str(raw.get("l2_label") or "주간 정리").strip()
        l2_id = slugify(str(raw.get("l2_id") or f"rnr-{l2_label}"))
        item_obj = _normalize_item_fields(
            raw=raw,
            l1_id=RNR_L1_ID,
            l2_id=l2_id,
            now_iso=now_iso,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
            default_source=default_src,
            forced_tier="tier0",
        )
        if not item_obj or item_obj["id"] in seen_ids:
            continue
        seen_ids.add(item_obj["id"])

        is_new = item_obj["id"] not in prev_rnr_item_ids
        item_obj["is_new"] = is_new
        if is_new:
            new_count += 1

        l2_node = next(
            (c for c in l1_node["children"] if c["id"] == l2_id or c["label"] == l2_label),
            None,
        )
        if l2_node is None:
            l2_node = {"id": l2_id, "label": l2_label, "items": []}
            l1_node["children"].append(l2_node)

        l2_node["items"].append(item_obj)

    for l2 in l1_node["children"]:
        l2["items"].sort(key=lambda x: (x.get("date", ""), x.get("added_at", "")), reverse=True)
    l1_node["children"].sort(key=lambda c: len(c["items"]), reverse=True)

    return l1_node, new_count


def merge_items_into_tree(
    existing_tree: list[dict[str, Any]],
    new_items: list[dict[str, Any]],
    seed_categories: list[dict[str, Any]],
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
    rnr_node: dict[str, Any] | None = None,
    rnr_room_id: str | None = None,
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    l1_map: dict[str, dict[str, Any]] = {}
    existing_item_ids: set[str] = set()
    seed_label_map = {s["id"]: s["label"] for s in seed_categories}

    for l1 in existing_tree:
        if rnr_node is not None and l1["id"] == RNR_L1_ID:
            continue

        target_l1_id = l1["id"]
        target_l1_label = seed_label_map.get(target_l1_id, l1["label"])
        if target_l1_id in LEGACY_L1_REMAP and target_l1_id not in seed_label_map:
            target_l1_id, target_l1_label = LEGACY_L1_REMAP[target_l1_id]

        l1_bucket = l1_map.setdefault(
            target_l1_id,
            {"id": target_l1_id, "label": target_l1_label, "children": []},
        )

        for l2 in l1.get("children", []):
            items_copy = []
            for item in l2.get("items", []):
                if rnr_node is not None and rnr_room_id:
                    srcs = item.get("sources") or []
                    if srcs and all(str(s.get("room_id")) == str(rnr_room_id) for s in srcs):
                        continue
                item_copy = dict(item)
                item_copy["is_new"] = False
                if not item_copy.get("tier"):
                    item_copy["tier"] = infer_tier_from_sources(
                        item_copy.get("sources") or [], room_tier_map, config
                    )
                if "assets" not in item_copy:
                    txt = " ".join(
                        [
                            item_copy.get("title", ""),
                            item_copy.get("summary", ""),
                            " ".join(item_copy.get("bullets") or []),
                            " ".join(item_copy.get("tags") or []),
                        ]
                    )
                    item_copy["assets"] = match_watchlist_assets(txt, watchlist)
                item_copy.setdefault("stance", "neutral")
                item_copy.setdefault("is_delta", False)
                item_copy.setdefault("delta_note", "")
                items_copy.append(item_copy)
                existing_item_ids.add(item_copy["id"])

            if items_copy:
                existing_l2 = next(
                    (c for c in l1_bucket["children"] if c["id"] == l2["id"] or c["label"] == l2["label"]),
                    None,
                )
                if existing_l2 is None:
                    l1_bucket["children"].append(
                        {"id": l2["id"], "label": l2["label"], "items": items_copy}
                    )
                else:
                    existing_l2["items"].extend(items_copy)

    l1_map = {k: v for k, v in l1_map.items() if v["children"]}

    added_count = 0
    added_records: list[dict[str, Any]] = []
    now_iso = datetime.now(KST).isoformat()

    for raw in new_items:
        l1_id = slugify(str(raw.get("l1_id") or "equity-sector"))
        if l1_id == RNR_L1_ID:
            l1_id = "macro"
        if l1_id in LEGACY_L1_REMAP and l1_id not in seed_label_map:
            l1_id, _ = LEGACY_L1_REMAP[l1_id]
        l1_label = seed_label_map.get(l1_id) or str(raw.get("l1_label") or "기업·섹터·기타").strip()
        l2_label = str(raw.get("l2_label") or "일반").strip()
        l2_id = slugify(str(raw.get("l2_id") or f"{l1_id}-{l2_label}"))

        item_obj = _normalize_item_fields(
            raw=raw,
            l1_id=l1_id,
            l2_id=l2_id,
            now_iso=now_iso,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        if not item_obj or item_obj["id"] in existing_item_ids:
            continue

        l1_node = l1_map.setdefault(l1_id, {"id": l1_id, "label": l1_label, "children": []})
        l2_node = next((c for c in l1_node["children"] if c["id"] == l2_id or c["label"] == l2_label), None)
        if l2_node is None:
            l2_node = {"id": l2_id, "label": l2_label, "items": []}
            l1_node["children"].append(l2_node)

        l2_node["items"].append(item_obj)
        existing_item_ids.add(item_obj["id"])
        added_count += 1
        added_records.append({**item_obj, "l1_id": l1_id, "l1_label": l1_label, "l2_label": l2_label})

    if rnr_node is not None and rnr_node.get("children"):
        l1_map[RNR_L1_ID] = rnr_node
        for l2 in rnr_node["children"]:
            for it in l2["items"]:
                if it.get("is_new"):
                    added_records.append(
                        {**it, "l1_id": RNR_L1_ID, "l1_label": rnr_node["label"], "l2_label": l2["label"]}
                    )

    seed_order = {RNR_L1_ID: -1}
    for idx, s in enumerate(seed_categories):
        seed_order[s["id"]] = idx

    merged_tree = sorted(
        l1_map.values(),
        key=lambda n: (seed_order.get(n["id"], 999), n["label"]),
    )

    for l1 in merged_tree:
        for l2 in l1["children"]:
            l2["items"].sort(
                key=lambda x: (
                    x.get("date", ""),
                    -TIER_PRIORITY.get(x.get("tier", "tier3"), 3),
                    x.get("added_at", ""),
                ),
                reverse=True,
            )
        l1["children"].sort(key=lambda c: len(c["items"]), reverse=True)

    return merged_tree, added_count, added_records


def rebuild_rooms_index_and_stats(
    tree: list[dict[str, Any]],
    scanned_dialogs: list[dict[str, Any]],
    new_items_count: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    room_counts: dict[str, dict[str, Any]] = {}

    for d in scanned_dialogs:
        room_counts[d["id"]] = {
            "id": d["id"],
            "name": d["name"],
            "type": d["type"],
            "tier": d.get("tier", "tier3"),
            "item_count": 0,
            "new_count": 0,
        }

    total_items = 0
    high_items = 0
    tier1_items = 0
    delta_items = 0
    total_l2 = 0

    for l1 in tree:
        total_l2 += len(l1.get("children", []))
        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                total_items += 1
                if item.get("importance") == "high":
                    high_items += 1
                if item.get("tier") in {"tier0", "tier1"}:
                    tier1_items += 1
                if item.get("is_delta"):
                    delta_items += 1
                for src in item.get("sources", []):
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
                    if item.get("is_new"):
                        entry["new_count"] += 1

    rooms_index = sorted(
        room_counts.values(),
        key=lambda r: (TIER_PRIORITY.get(r.get("tier", "tier3"), 3), -r["item_count"], r["name"]),
    )

    stats = {
        "total_categories": len(tree),
        "total_subcategories": total_l2,
        "total_items": total_items,
        "new_items": new_items_count,
        "high_items": high_items,
        "tier1_items": tier1_items,
        "delta_items": delta_items,
        "scanned_rooms": len(scanned_dialogs) or len(rooms_index),
        "active_rooms": sum(1 for r in rooms_index if r["item_count"] > 0),
    }

    return rooms_index, stats


def build_updated_intel(
    existing_data: dict[str, Any] | None,
    collected: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("필수 환경변수가 누락되었습니다: GEMINI_API_KEY")

    fast_model = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    deep_model = os.environ.get("GEMINI_DEEP_MODEL", "").strip() or fast_model
    seed_categories = config.get("seed_categories", [])
    watchlist = load_watchlist()
    watchlist_hint = format_watchlist_hint(watchlist)

    if existing_data and not existing_data.get("is_sample", False):
        existing_tree = existing_data.get("tree", [])
        existing_brief = existing_data.get("daily_brief", [])
        prev_updated_at = existing_data.get("updated_at")
    else:
        existing_tree = []
        existing_brief = []
        prev_updated_at = None

    now_iso = datetime.now(KST).isoformat()
    rooms_with_msgs = collected.get("rooms", [])
    rnr_room = collected.get("rnr_room")
    rnr_has_msgs = bool(rnr_room and rnr_room.get("messages"))
    scanned_dialogs = collected.get("scanned_dialogs", [])
    room_tier_map = {d["id"]: d.get("tier", "tier3") for d in scanned_dialogs}

    if not rooms_with_msgs and not rnr_has_msgs:
        print("[정보] 새로 분석할 메시지가 없습니다. 기존 트리 분류와 메타데이터만 갱신합니다.", flush=True)
        migrated_tree, _, _ = merge_items_into_tree(
            existing_tree=existing_tree,
            new_items=[],
            seed_categories=seed_categories,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        rooms_index, stats = rebuild_rooms_index_and_stats(migrated_tree, scanned_dialogs, 0)
        return {
            "is_sample": False,
            "updated_at": prev_updated_at or now_iso,
            "last_checked_at": now_iso,
            "sync_mode": collected.get("mode", "incremental"),
            "stats": stats,
            "daily_brief": existing_brief,
            "tree": migrated_tree,
            "rooms_index": rooms_index,
        }

    client = genai.Client(api_key=api_key)
    extracted_items: list[dict[str, Any]] = []
    taxonomy_text = extract_taxonomy_summary(existing_tree, seed_categories)

    for tier_key, batch_limit, use_model in (
        ("tier1", TIER1_BATCH_CHARS, deep_model),
        ("tier2", MAX_BATCH_CHARS, fast_model),
        ("tier3", MAX_BATCH_CHARS, fast_model),
    ):
        tier_rooms = [r for r in rooms_with_msgs if r.get("tier", "tier3") == tier_key]
        if not tier_rooms:
            continue
        batches = build_batches(tier_rooms, max_chars=batch_limit)
        print(
            f"[AI 분석 시작] {tier_key.upper()} | 모델={use_model} | 방={len(tier_rooms)}개 | 배치={len(batches)}개",
            flush=True,
        )
        for idx, batch in enumerate(batches, start=1):
            print(f"  - {tier_key.upper()} 배치 {idx}/{len(batches)} 처리 중...", flush=True)
            batch_text = format_batch_for_prompt(batch)
            items = call_gemini_extract(
                client=client,
                model_name=use_model,
                taxonomy_text=taxonomy_text,
                watchlist_hint=watchlist_hint,
                batch_text=batch_text,
                tier_mode=tier_key,
            )
            extracted_items.extend(items)
            time.sleep(BATCH_PACE_SEC)

    rnr_node: dict[str, Any] | None = None
    rnr_new_count = 0
    rnr_extracted: list[dict[str, Any]] = []

    if rnr_has_msgs and rnr_room:
        prev_rnr_ids: set[str] = set()
        for l1 in existing_tree:
            if l1.get("id") == RNR_L1_ID:
                for l2 in l1.get("children", []):
                    for it in l2.get("items", []):
                        prev_rnr_ids.add(it["id"])

        rnr_chunks = build_rnr_chunks(rnr_room)
        seen_rnr_l2: list[str] = []
        print(
            f"[R&R AI 분석 시작] 방='{rnr_room['name']}', 메시지={len(rnr_room['messages'])}건, 배치={len(rnr_chunks)}개",
            flush=True,
        )
        for idx, chunk in enumerate(rnr_chunks, start=1):
            print(f"  - R&R 배치 {idx}/{len(rnr_chunks)} 처리 중 (메시지 {len(chunk)}건)...", flush=True)
            chunk_items = call_gemini_extract_rnr(
                client=client,
                model_name=deep_model,
                rnr_room=rnr_room,
                chunk_messages=chunk,
                existing_l2_labels=seen_rnr_l2,
                watchlist_hint=watchlist_hint,
            )
            for it in chunk_items:
                lbl = str(it.get("l2_label") or "").strip()
                if lbl and lbl not in seen_rnr_l2:
                    seen_rnr_l2.append(lbl)
            rnr_extracted.extend(chunk_items)
            time.sleep(BATCH_PACE_SEC)

        rnr_node, rnr_new_count = build_rnr_l1_node(
            rnr_room=rnr_room,
            rnr_raw_items=rnr_extracted,
            prev_rnr_item_ids=prev_rnr_ids,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        rnr_total = sum(len(c["items"]) for c in rnr_node["children"])
        print(
            f"[R&R AI 분석 완료] '{rnr_node['label']}' 총 {rnr_total}건 (중분류 {len(rnr_node['children'])}개)",
            flush=True,
        )

    merged_tree, added_count, added_records = merge_items_into_tree(
        existing_tree=existing_tree,
        new_items=extracted_items,
        seed_categories=seed_categories,
        room_tier_map=room_tier_map,
        config=config,
        watchlist=watchlist,
        rnr_node=rnr_node,
        rnr_room_id=rnr_room["id"] if rnr_room else None,
    )

    total_new_count = added_count + rnr_new_count
    brief_source_items = added_records or extracted_items

    daily_brief = (
        call_gemini_daily_brief(client, fast_model, brief_source_items)
        if total_new_count > 0 and brief_source_items
        else existing_brief
    )
    rooms_index, stats = rebuild_rooms_index_and_stats(
        merged_tree, scanned_dialogs, total_new_count
    )

    print(
        f"[AI 분석 완료] 신규 인사이트 {total_new_count}건 추가 (누적 {stats['total_items']}건, Tier0/1={stats['tier1_items']}건)",
        flush=True,
    )

    return {
        "is_sample": False,
        "updated_at": now_iso if total_new_count > 0 else (prev_updated_at or now_iso),
        "last_checked_at": now_iso,
        "sync_mode": collected.get("mode", "incremental"),
        "stats": stats,
        "daily_brief": daily_brief,
        "tree": merged_tree,
        "rooms_index": rooms_index,
    }
