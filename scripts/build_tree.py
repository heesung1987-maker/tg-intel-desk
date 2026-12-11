"""
수집된 텔레그램 대화 내용을 Gemini API로 분석하여
기존 트리 구조에 일관되게 병합·요약하고 대시보드용 JSON을 생성합니다.
또한 최신 주차 Risk & Return(리앤리) 방은 주제 트리 최상단의 전용 'R&R' 트리로
빠짐없이 구성합니다.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from google import genai
from google.genai import types

KST = timezone(timedelta(hours=9))
DEFAULT_MODEL = "gemini-3.5-flash-lite"
MAX_BATCH_CHARS = 120000
RNR_BATCH_CHARS = 35000
RNR_BATCH_MAX_MSGS = 25
RNR_L1_ID = "rnr"
RNR_WEEK_TAG_RE = re.compile(r"(\d{1,2}\s*월\s*\d{1,2}(?:\s*[-~]\s*\d{1,2})?\s*주차|\bW\d{1,2}\b)", re.IGNORECASE)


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


def extract_taxonomy_summary(tree: list[dict[str, Any]], seed_categories: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    seen_l1: set[str] = set()

    for node in tree:
        l1_id = node["id"]
        if l1_id == RNR_L1_ID:
            continue
        l1_label = node["label"]
        seen_l1.add(l1_id)
        children_labels = [f"{c['label']}({c['id']})" for c in node.get("children", [])]
        lines.append(f"- {l1_label} ({l1_id}): {', '.join(children_labels) if children_labels else '(하위 노드 없음)'}")

    for seed in seed_categories:
        if seed["id"] not in seen_l1 and seed["id"] != RNR_L1_ID:
            lines.append(f"- {seed['label']} ({seed['id']}): {seed.get('description', '')}")

    return "\n".join(lines)


def build_batches(rooms: list[dict[str, Any]], max_chars: int = MAX_BATCH_CHARS) -> list[list[dict[str, Any]]]:
    batches: list[list[dict[str, Any]]] = []
    current_batch: list[dict[str, Any]] = []
    current_size = 0

    for room in rooms:
        header = f"=== 방 이름: {room['name']} (유형: {room['type']}, ID: {room['id']}) ===\n"
        chunk_msgs: list[dict[str, Any]] = []
        chunk_size = len(header)

        for msg in room["messages"]:
            entry_len = len(msg["text"]) + 60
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
        parts.append(f"### 방: {room['name']} | 유형: {room['type']} | ID: {room['id']}")
        for m in room["messages"]:
            link_part = f" | 링크: {m['link']}" if m.get("link") else ""
            parts.append(f"[{m['date']} #{m['id']}{link_part}]\n{m['text']}")
        parts.append("")
    return "\n".join(parts)


def parse_json_response(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return json.loads(text)


def call_gemini_extract(
    client: genai.Client,
    model_name: str,
    taxonomy_text: str,
    batch_text: str,
) -> list[dict[str, Any]]:
    prompt = f"""당신은 투자·시장 리서치 및 정보 정리 전문 애널리스트입니다.
아래 텔레그램 여러 대화방에서 수집된 메시지들을 분석해, 가치 있는 시장 정보·인사이트·이슈·주요 메모만 선별하여 **트리 구조용 인사이트 목록**으로 정리하세요.

[규칙]
1. 단순 인사, 잡담, 광고, 중복 스팸, 의미 없는 링크 단독 메시지는 과감히 제외하세요.
2. 서로 다른 메시지나 여러 방에서 **같은 주제/이슈**를 다뤘다면 하나의 인사이트 항목으로 통합하고 `sources` 배열에 출처 방을 모두 기록하세요.
3. 아래 [기존 트리 분류]를 최우선으로 사용해 일관된 카테고리에 배치하세요. 기존 L2 중분류에 맞는 항목이 없으면 간결한 한국어 L2 중분류를 새로 만드세요.
4. 모든 요약과 불릿은 명확하고 간결한 한국어로 작성하세요. 수치, 기업명, 지표, 날짜 등 핵심 팩트를 보존하세요.
5. importance 기준:
   - "high": 시장 방향성에 큰 영향이 있는 매크로·정책·핵심 섹터/기업 이슈 또는 여러 방에서 공통 언급된 중요 이슈
   - "medium": 참고할 만한 산업 동향, 리포트 요약, 종목/트렌드 인사이트
   - "low": 가벼운 단신, 보조 참고 메모

[기존 트리 분류]
{taxonomy_text}

[출력 JSON 스키마]
반드시 아래 JSON 형식만 반환하세요:
{{
  "items": [
    {{
      "l1_id": "기존 L1 ID (예: macro, sector, equity, crypto, policy, tech, general)",
      "l1_label": "L1 대분류 한글명",
      "l2_id": "영문/한글 슬러그 (예: semiconductor-hbm)",
      "l2_label": "L2 중분류 한글명 (예: 반도체·HBM)",
      "title": "핵심 제목 (35자 내외)",
      "summary": "2~3문장 핵심 요약",
      "bullets": ["핵심 팩트/시사점 1", "핵심 팩트/시사점 2"],
      "importance": "high | medium | low",
      "tags": ["태그1", "태그2", "태그3"],
      "date": "YYYY-MM-DD (가장 최근 관련 메시지 날짜)",
      "sources": [
        {{
          "room_id": "방 ID 문자열",
          "room_name": "방 이름",
          "room_type": "channel | group | user",
          "excerpt": "원문 핵심 발췌 (150자 이내)",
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
            wait_sec = (15 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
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
) -> list[dict[str, Any]]:
    room_name = rnr_room["name"]
    room_id = rnr_room["id"]
    room_type = rnr_room["type"]

    chunk_text = format_batch_for_prompt(
        [{"id": room_id, "name": room_name, "type": room_type, "messages": chunk_messages}]
    )
    existing_l2_hint = (
        ", ".join(existing_l2_labels)
        if existing_l2_labels
        else "매크로·시황, 반도체·AI, 국내·해외 종목, 섹터·산업, 리포트·데이터, 기타 메모"
    )

    prompt = f"""당신은 투자·시장 리서치 전문 애널리스트입니다.
아래는 사용자가 매주 빠짐없이 확인하는 핵심 주간 채널 **'{room_name}' (R&R)**의 메시지 목록입니다.

[핵심 규칙 - 누락 금지]
1. **임의로 몇 개만 고르거나 내용을 생략하지 마세요.** 단순 공지/인사/무의미한 단답만 빼고, **실질적인 정보가 담긴 모든 메시지·게시글·종목 코멘트·차트/리포트 메모를 빠짐없이** 항목으로 정리하세요.
2. 하나의 글이 연속된 2~3개 메시지로 쪼개져 올라온 경우에만 하나로 묶고, 서로 다른 주제·종목·리포트는 각각 별도 항목으로 만드세요.
3. 모든 항목의 `l1_id`는 반드시 `"rnr"`, `l1_label`은 반드시 `"R&R"`로 설정하세요.
4. `l2_label`은 내용을 보기 좋게 묶는 간결한 한국어 중분류로 지정하세요. 가능하면 기존 중분류({existing_l2_hint})를 일관되게 재사용하세요.
5. 수치, 종목명, 목표가, 일정, 핵심 논리를 빠짐없이 보존하고 `excerpt`에는 원문 핵심 구절을 담으세요.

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
            wait_sec = (15 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
            print(f"[경고] R&R Gemini 호출 실패 (시도 {attempt + 1}/4, {wait_sec}초 대기): {exc}", flush=True)
            if attempt < 3:
                time.sleep(wait_sec)

    # 폴백: API 응답 실패 시에도 원문 메시지가 누락되지 않도록 직접 항목화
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
            "category": f"{it.get('l1_label', '기타')} > {it.get('l2_label', '일반')}",
            "importance": it.get("importance", "medium"),
            "title": it.get("title", ""),
            "summary": it.get("summary", ""),
            "rooms": [s.get("room_name", "") for s in (it.get("sources") or []) if isinstance(s, dict)],
        }
        for it in new_items[:40]
        if it.get("title")
    ]
    if not compact:
        return []

    prompt = f"""아래는 방금 텔레그램 전체 방에서 새로 수집·정리된 시장 인사이트 목록입니다.
이 중 가장 핵심적인 흐름을 한눈에 파악할 수 있도록 **오늘의 브리핑 3~5줄**을 작성하세요.
각 줄은 한 문장으로 간결하게, 가능하면 핵심 키워드·수치·공통 언급 흐름을 담아주세요.

반드시 JSON 형식으로만 반환:
{{"brief": ["문장 1", "문장 2", "문장 3"]}}

[신규 인사이트]
{json.dumps(compact, ensure_ascii=False)}
"""
    try:
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.3,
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


def build_rnr_l1_node(
    rnr_room: dict[str, Any],
    rnr_raw_items: list[dict[str, Any]],
    prev_rnr_item_ids: set[str],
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

    for raw in rnr_raw_items:
        l2_label = str(raw.get("l2_label") or "주간 정리").strip()
        l2_id = slugify(str(raw.get("l2_id") or f"rnr-{l2_label}"))
        title = str(raw.get("title") or "").strip()
        summary = str(raw.get("summary") or "").strip()
        if not title or not summary:
            continue

        date_str = str(raw.get("date") or datetime.now(KST).strftime("%Y-%m-%d"))[:10]
        item_id = make_item_id(RNR_L1_ID, l2_id, date_str, title)
        if item_id in seen_ids:
            continue
        seen_ids.add(item_id)

        importance = str(raw.get("importance") or "medium").lower()
        if importance not in {"high", "medium", "low"}:
            importance = "medium"

        bullets = [str(b).strip() for b in (raw.get("bullets") or []) if str(b).strip()][:8]
        tags = [str(t).strip().lstrip("#") for t in (raw.get("tags") or []) if str(t).strip()][:8]

        sources_clean = []
        for s in raw.get("sources") or []:
            if not isinstance(s, dict):
                continue
            sources_clean.append(
                {
                    "room_id": str(s.get("room_id") or rnr_room["id"]),
                    "room_name": str(s.get("room_name") or rnr_room["name"]).strip(),
                    "room_type": str(s.get("room_type") or rnr_room["type"]),
                    "excerpt": str(s.get("excerpt") or "").strip()[:240],
                    "link": s.get("link") or None,
                }
            )
        if not sources_clean:
            sources_clean.append(
                {
                    "room_id": rnr_room["id"],
                    "room_name": rnr_room["name"],
                    "room_type": rnr_room["type"],
                    "excerpt": summary[:240],
                    "link": None,
                }
            )

        is_new = item_id not in prev_rnr_item_ids
        if is_new:
            new_count += 1

        item_obj = {
            "id": item_id,
            "title": title,
            "summary": summary,
            "bullets": bullets,
            "importance": importance,
            "tags": tags,
            "date": date_str,
            "added_at": now_iso,
            "is_new": is_new,
            "sources": sources_clean,
        }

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
    rnr_node: dict[str, Any] | None = None,
    rnr_room_id: str | None = None,
) -> tuple[list[dict[str, Any]], int]:
    l1_map: dict[str, dict[str, Any]] = {}
    existing_item_ids: set[str] = set()

    for l1 in existing_tree:
        if rnr_node is not None and l1["id"] == RNR_L1_ID:
            continue

        l1_copy = {
            "id": l1["id"],
            "label": l1["label"],
            "children": [],
        }
        for l2 in l1.get("children", []):
            items_copy = []
            for item in l2.get("items", []):
                # 이전에 일반 카테고리에 섞여 들어갔던 최신 R&R 방 단독 출처 항목은 중복 제거
                if rnr_node is not None and rnr_room_id:
                    srcs = item.get("sources") or []
                    if srcs and all(str(s.get("room_id")) == str(rnr_room_id) for s in srcs):
                        continue
                item_copy = dict(item)
                item_copy["is_new"] = False
                items_copy.append(item_copy)
                existing_item_ids.add(item_copy["id"])
            if items_copy:
                l1_copy["children"].append(
                    {
                        "id": l2["id"],
                        "label": l2["label"],
                        "items": items_copy,
                    }
                )
        if l1_copy["children"]:
            l1_map[l1_copy["id"]] = l1_copy

    seed_label_map = {s["id"]: s["label"] for s in seed_categories}
    added_count = 0
    now_iso = datetime.now(KST).isoformat()

    for raw in new_items:
        l1_id = slugify(str(raw.get("l1_id") or "general"))
        if l1_id == RNR_L1_ID:
            l1_id = "general"
        l1_label = str(raw.get("l1_label") or seed_label_map.get(l1_id) or "기타·인사이트").strip()
        l2_label = str(raw.get("l2_label") or "일반").strip()
        l2_id = slugify(str(raw.get("l2_id") or f"{l1_id}-{l2_label}"))
        title = str(raw.get("title") or "").strip()
        summary = str(raw.get("summary") or "").strip()

        if not title or not summary:
            continue

        date_str = str(raw.get("date") or datetime.now(KST).strftime("%Y-%m-%d"))[:10]
        item_id = make_item_id(l1_id, l2_id, date_str, title)
        if item_id in existing_item_ids:
            continue

        importance = str(raw.get("importance") or "medium").lower()
        if importance not in {"high", "medium", "low"}:
            importance = "medium"

        bullets = [str(b).strip() for b in (raw.get("bullets") or []) if str(b).strip()][:6]
        tags = [str(t).strip().lstrip("#") for t in (raw.get("tags") or []) if str(t).strip()][:8]

        sources_clean = []
        for s in raw.get("sources") or []:
            if not isinstance(s, dict):
                continue
            r_name = str(s.get("room_name") or "").strip()
            if not r_name:
                continue
            sources_clean.append(
                {
                    "room_id": str(s.get("room_id") or ""),
                    "room_name": r_name,
                    "room_type": str(s.get("room_type") or "channel"),
                    "excerpt": str(s.get("excerpt") or "").strip()[:240],
                    "link": s.get("link") or None,
                }
            )

        item_obj = {
            "id": item_id,
            "title": title,
            "summary": summary,
            "bullets": bullets,
            "importance": importance,
            "tags": tags,
            "date": date_str,
            "added_at": now_iso,
            "is_new": True,
            "sources": sources_clean,
        }

        l1_node = l1_map.setdefault(l1_id, {"id": l1_id, "label": l1_label, "children": []})
        l2_node = next((c for c in l1_node["children"] if c["id"] == l2_id or c["label"] == l2_label), None)
        if l2_node is None:
            l2_node = {"id": l2_id, "label": l2_label, "items": []}
            l1_node["children"].append(l2_node)

        l2_node["items"].append(item_obj)
        existing_item_ids.add(item_id)
        added_count += 1

    if rnr_node is not None and rnr_node.get("children"):
        l1_map[RNR_L1_ID] = rnr_node

    # 정렬: R&R 최상단 -> 시드 카테고리 순서 -> 각 노드 내 항목 최신순 정렬
    seed_order = {RNR_L1_ID: -1}
    for idx, s in enumerate(seed_categories):
        seed_order[s["id"]] = idx

    merged_tree = sorted(
        l1_map.values(),
        key=lambda n: (seed_order.get(n["id"], 999), n["label"]),
    )

    for l1 in merged_tree:
        for l2 in l1["children"]:
            l2["items"].sort(key=lambda x: (x.get("date", ""), x.get("added_at", "")), reverse=True)
        l1["children"].sort(key=lambda c: len(c["items"]), reverse=True)

    return merged_tree, added_count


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
            "item_count": 0,
            "new_count": 0,
        }

    total_items = 0
    high_items = 0
    total_l2 = 0

    for l1 in tree:
        total_l2 += len(l1.get("children", []))
        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                total_items += 1
                if item.get("importance") == "high":
                    high_items += 1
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
                            "item_count": 0,
                            "new_count": 0,
                        },
                    )
                    entry["item_count"] += 1
                    if item.get("is_new"):
                        entry["new_count"] += 1

    rooms_index = sorted(
        room_counts.values(),
        key=lambda r: (-r["item_count"], r["name"]),
    )

    stats = {
        "total_categories": len(tree),
        "total_subcategories": total_l2,
        "total_items": total_items,
        "new_items": new_items_count,
        "high_items": high_items,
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

    model_name = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    seed_categories = config.get("seed_categories", [])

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

    if not rooms_with_msgs and not rnr_has_msgs:
        print("[정보] 새로 분석할 메시지가 없습니다. 확인 시각만 갱신합니다.", flush=True)
        rooms_index, stats = rebuild_rooms_index_and_stats(existing_tree, scanned_dialogs, 0)
        return {
            "is_sample": False,
            "updated_at": prev_updated_at or now_iso,
            "last_checked_at": now_iso,
            "sync_mode": collected.get("mode", "incremental"),
            "stats": stats,
            "daily_brief": existing_brief,
            "tree": existing_tree,
            "rooms_index": rooms_index,
        }

    client = genai.Client(api_key=api_key)
    extracted_items: list[dict[str, Any]] = []

    if rooms_with_msgs:
        taxonomy_text = extract_taxonomy_summary(existing_tree, seed_categories)
        batches = build_batches(rooms_with_msgs)

        print(f"[AI 분석 시작] 모델={model_name}, 일반 배치={len(batches)}개", flush=True)
        for idx, batch in enumerate(batches, start=1):
            print(f"  - 일반 배치 {idx}/{len(batches)} 처리 중 (방 {len(batch)}개)...", flush=True)
            batch_text = format_batch_for_prompt(batch)
            items = call_gemini_extract(client, model_name, taxonomy_text, batch_text)
            extracted_items.extend(items)
            if idx < len(batches):
                time.sleep(1.5)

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
                model_name=model_name,
                rnr_room=rnr_room,
                chunk_messages=chunk,
                existing_l2_labels=seen_rnr_l2,
            )
            for it in chunk_items:
                lbl = str(it.get("l2_label") or "").strip()
                if lbl and lbl not in seen_rnr_l2:
                    seen_rnr_l2.append(lbl)
            rnr_extracted.extend(chunk_items)
            if idx < len(rnr_chunks):
                time.sleep(1.5)

        rnr_node, rnr_new_count = build_rnr_l1_node(
            rnr_room=rnr_room,
            rnr_raw_items=rnr_extracted,
            prev_rnr_item_ids=prev_rnr_ids,
        )
        rnr_total = sum(len(c["items"]) for c in rnr_node["children"])
        print(
            f"[R&R AI 분석 완료] '{rnr_node['label']}' 총 {rnr_total}건 (중분류 {len(rnr_node['children'])}개)",
            flush=True,
        )

    merged_tree, added_count = merge_items_into_tree(
        existing_tree=existing_tree,
        new_items=extracted_items,
        seed_categories=seed_categories,
        rnr_node=rnr_node,
        rnr_room_id=rnr_room["id"] if rnr_room else None,
    )

    total_new_count = added_count + rnr_new_count
    brief_source_items = extracted_items + (rnr_extracted if rnr_new_count > 0 else [])

    daily_brief = (
        call_gemini_daily_brief(client, model_name, brief_source_items)
        if total_new_count > 0 and brief_source_items
        else existing_brief
    )
    rooms_index, stats = rebuild_rooms_index_and_stats(
        merged_tree, scanned_dialogs, total_new_count
    )

    print(
        f"[AI 분석 완료] 신규 인사이트 {total_new_count}건 추가 (누적 {stats['total_items']}건)",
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
