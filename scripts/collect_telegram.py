"""
텔레그램 전체 대화방(채널, 그룹, 개인방)을 티어(Tier 0~3)로 분류해 수집합니다.
- Tier 0: Risk & Return(리앤리) 최신 주차 방 전체 무누락 수집 (+ PDF/차트 멀티모달)
- Tier 1: 핵심 채권·금리·FX·매크로 애널리스트 방 (+ PDF/차트 멀티모달)
- Tier 2: 독립 매크로·외신·글로벌 전략 방
- Tier 3: 기타 일반 채널 (매크로·금리·FX·크로스에셋 관련 메시지만 사전 필터링해 노이즈·토큰 절감)
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from telethon import TelegramClient
from telethon.errors import FloodWaitError, RpcCallFailError
from telethon.sessions import StringSession
from telethon.tl.types import Channel, Chat, User

from extract_media import (
    create_media_gemini_client,
    summarize_image_bytes,
    summarize_pdf_bytes,
)

KST = timezone(timedelta(hours=9))

ALWAYS_EXCLUDED_IDS = {777000}
ROOM_FETCH_TIMEOUT_SEC = 30
ROOM_REQUEST_DELAY_SEC = 0.35

RNR_MAX_MESSAGES = 300
RNR_MIN_MESSAGE_LENGTH = 5
RNR_MAX_TEXT_LENGTH = 3000
RNR_FETCH_TIMEOUT_SEC = 110

RNR_BRAND_RE = re.compile(r"(?:risk\s*&\s*return|r\s*&\s*r|리앤리)", re.IGNORECASE)
RNR_MONTH_WEEK_RE = re.compile(r"(\d{1,2})\s*월\s*(\d{1,2})(?:\s*[-~]\s*(\d{1,2}))?\s*주차")
RNR_YEAR_RE = re.compile(r"(?:20)?(\d{2})\s*년")
RNR_W_RE = re.compile(r"\bW(\d{1,2})\b", re.IGNORECASE)

# Tier 3 일반 채널 사전 필터: 매크로·금리·FX·유동성·크로스에셋 관련 메시지만 통과
TIER3_FICC_RE = re.compile(
    r"(금리|채권|국채|국고채|회사채|크레딧|스프레드|커브|스티프닝|플래트닝|텀프리미엄|"
    r"환율|원달러|원/달러|달러|엔화|엔저|엔고|유로|위안|외환|환헤지|캐리|"
    r"연준|파월|한은|한국은행|금통위|일본은행|인민은행|중앙은행|통화정책|양적긴축|양적완화|"
    r"물가|인플레|디스인플레|고용|실업률|임금|경기|침체|성장률|재정|적자|관세|무역|지정학|"
    r"유동성|역레포|레포|국채선물|입찰|스왑|유가|원자재|금값|구리|"
    r"\b(?:UST|KTB|JGB|Bund|Gilt|DXY|FX|FICC|FOMC|Fed|BOK|BOJ|ECB|PBOC|"
    r"CPI|PCE|PPI|NFP|GDP|PMI|ISM|QT|QE|TGA|RRP|SOFR|IRS|CRS|WGBI|HY|IG|VIX|MOVE|"
    r"USD/KRW|USDKRW|USD/JPY|USDJPY|EUR/USD|USD/CNH|2s10s|10s30s)\b)",
    re.IGNORECASE,
)

SENSITIVE_PATTERNS = [
    (re.compile(r"(인증\s*번호|로그인\s*코드|login\s*code|verification\s*code|otp)[^\d]{0,12}(\d{4,8})", re.IGNORECASE), r"\1: [REDACTED]"),
    (re.compile(r"\bAIza[0-9A-Za-z\-_]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bsk-[A-Za-z0-9\-_]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b"), "[REDACTED_TOKEN]"),
]

URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
WHITESPACE_RE = re.compile(r"\s+")
NOISE_ONLY_RE = re.compile(r"^[ㅋㅎㅠㅜ\.!?,~\s]+$")


def sanitize_text(raw: str) -> str:
    text = raw.strip()
    for pattern, repl in SENSITIVE_PATTERNS:
        text = pattern.sub(repl, text)
    lines = [WHITESPACE_RE.sub(" ", line).strip() for line in text.splitlines()]
    cleaned = "\n".join(line for line in lines if line)
    return cleaned


def is_meaningful_message(text: str, min_length: int) -> bool:
    if not text:
        return False
    if NOISE_ONLY_RE.match(text):
        return False
    if len(text) < min_length and not URL_RE.search(text):
        return False
    return True


def detect_room_type(entity: Any) -> str:
    if isinstance(entity, Channel):
        return "channel" if getattr(entity, "broadcast", False) else "group"
    if isinstance(entity, Chat):
        return "group"
    if isinstance(entity, User):
        return "user"
    return "group"


def classify_room_tier(dialog_id: int, room_name: str, config: dict[str, Any]) -> str:
    tiers_cfg = config.get("tiers", {})
    tier05_ids = {int(x) for x in tiers_cfg.get("tier05_ids", [])}
    tier1_ids = {int(x) for x in tiers_cfg.get("tier1_ids", [])}
    tier2_ids = {int(x) for x in tiers_cfg.get("tier2_ids", [])}

    if dialog_id in tier05_ids:
        return "tier05"

    lower_name = room_name.lower()
    for pat in tiers_cfg.get("tier05_name_patterns", []):
        if pat and pat.lower() in lower_name:
            return "tier05"

    if dialog_id in tier1_ids:
        return "tier1"
    if dialog_id in tier2_ids:
        return "tier2"

    for pat in tiers_cfg.get("tier1_name_patterns", []):
        if pat and pat.lower() in lower_name:
            return "tier1"
    for pat in tiers_cfg.get("tier2_name_patterns", []):
        if pat and pat.lower() in lower_name:
            return "tier2"

    return "tier3"


def parse_rnr_weekly_rank(
    room_name: str,
    dialog_date: datetime | None,
) -> tuple[int, int, int, float] | None:
    if not RNR_BRAND_RE.search(room_name):
        return None

    mw_match = RNR_MONTH_WEEK_RE.search(room_name)
    w_match = RNR_W_RE.search(room_name)
    if not mw_match and not w_match:
        return None

    ts = dialog_date.timestamp() if dialog_date else 0.0
    fallback_year = dialog_date.year if dialog_date else 0

    y_match = RNR_YEAR_RE.search(room_name)
    year = (2000 + int(y_match.group(1))) if y_match else fallback_year

    if mw_match:
        month = int(mw_match.group(1))
        week = int(mw_match.group(3) or mw_match.group(2))
        return (year, month, week, ts)

    week = int(w_match.group(1))
    return (year, 0, week, ts)


def should_exclude_dialog(
    dialog_id: int,
    room_name: str,
    room_type: str,
    config: dict[str, Any],
) -> bool:
    if dialog_id in ALWAYS_EXCLUDED_IDS or abs(dialog_id) in ALWAYS_EXCLUDED_IDS:
        return True

    excluded_ids = {int(x) for x in config.get("exclude_dialog_ids", [])}
    if dialog_id in excluded_ids:
        return True

    include_types = config.get("include_types", {})
    if not include_types.get(room_type, True):
        return True

    lower_name = room_name.lower()
    for pat in config.get("exclude_name_patterns", []):
        if pat and pat.lower() in lower_name:
            return True

    return False


def build_message_link(entity: Any, msg_id: int) -> str | None:
    username = getattr(entity, "username", None)
    if username:
        return f"https://t.me/{username}/{msg_id}"
    return None


async def _extract_message_media_text(
    client: TelegramClient,
    msg: Any,
    room_name: str,
    caption_text: str,
    media_cfg: dict[str, Any],
    media_client: Any,
    media_model: str,
    media_state: dict[str, int],
    room_media_counter: list[int],
) -> tuple[str, str | None]:
    if not media_cfg.get("enabled", False):
        return "", None
    if media_state["used"] >= int(media_cfg.get("max_media_per_run", 18)):
        return "", None
    if room_media_counter[0] >= int(media_cfg.get("max_media_per_room", 5)):
        return "", None

    # 1) PDF 첨부파일 우선 처리
    doc = getattr(msg, "document", None)
    if doc is not None and media_cfg.get("enable_pdfs", True):
        mime = (getattr(doc, "mime_type", "") or "").lower()
        filename = ""
        for attr in getattr(doc, "attributes", []) or []:
            fname = getattr(attr, "file_name", None)
            if fname:
                filename = str(fname)
                break
        is_pdf = mime == "application/pdf" or filename.lower().endswith(".pdf")
        size_bytes = int(getattr(doc, "size", 0) or 0)
        max_bytes = int(media_cfg.get("max_pdf_mb", 15)) * 1024 * 1024

        if is_pdf and 0 < size_bytes <= max_bytes:
            try:
                raw_bytes = await asyncio.wait_for(
                    client.download_media(msg, file=bytes),
                    timeout=20,
                )
                if isinstance(raw_bytes, (bytes, bytearray)) and raw_bytes:
                    media_state["used"] += 1
                    room_media_counter[0] += 1
                    print(
                        f"  [PDF 분석] {room_name} -> {filename or f'report_{msg.id}.pdf'} ({size_bytes // 1024}KB)",
                        flush=True,
                    )
                    summary = await asyncio.to_thread(
                        summarize_pdf_bytes,
                        bytes(raw_bytes),
                        filename or f"report_{msg.id}.pdf",
                        room_name,
                        media_client,
                        media_model,
                        int(media_cfg.get("max_pdf_pages", 16)),
                    )
                    if summary:
                        return summary, "pdf"
            except Exception as exc:
                print(f"[경고] PDF 다운로드/분석 실패 ({room_name} #{msg.id}): {exc}", flush=True)
            return "", None

    # 2) 차트/표 이미지 처리
    has_photo = getattr(msg, "photo", None) is not None
    is_img_doc = doc is not None and (getattr(doc, "mime_type", "") or "").lower().startswith("image/")
    if (has_photo or is_img_doc) and media_cfg.get("enable_images", True) and media_client is not None:
        if is_img_doc and int(getattr(doc, "size", 0) or 0) > 6 * 1024 * 1024:
            return "", None
        try:
            raw_bytes = await asyncio.wait_for(
                client.download_media(msg, file=bytes),
                timeout=15,
            )
            if isinstance(raw_bytes, (bytes, bytearray)) and raw_bytes:
                media_state["used"] += 1
                room_media_counter[0] += 1
                mime = (getattr(doc, "mime_type", "image/jpeg") if is_img_doc else "image/jpeg") or "image/jpeg"
                caption = await asyncio.to_thread(
                    summarize_image_bytes,
                    bytes(raw_bytes),
                    mime,
                    room_name,
                    caption_text,
                    media_client,
                    media_model,
                )
                if caption:
                    print(f"  [차트 분석] {room_name} #{msg.id} 반영 완료", flush=True)
                    return caption, "image"
        except Exception as exc:
            print(f"[경고] 이미지 다운로드/분석 실패 ({room_name} #{msg.id}): {exc}", flush=True)

    return "", None


async def _fetch_room_messages(
    client: TelegramClient,
    entity: Any,
    room_name: str,
    iter_kwargs: dict[str, Any],
    use_incremental: bool,
    cutoff_utc: datetime | None,
    min_length: int,
    prev_last_id: int,
    max_text_length: int = 1200,
    tier3_ficc_only: bool = False,
    allow_media: bool = False,
    media_cfg: dict[str, Any] | None = None,
    media_client: Any = None,
    media_model: str = "",
    media_state: dict[str, int] | None = None,
) -> tuple[list[dict[str, Any]], int]:
    messages_out: list[dict[str, Any]] = []
    max_seen_id = prev_last_id
    room_media_counter = [0]

    async for msg in client.iter_messages(entity, **iter_kwargs):
        if not msg or not msg.id:
            continue
        if msg.id > max_seen_id:
            max_seen_id = msg.id

        msg_date_utc = msg.date
        if msg_date_utc and msg_date_utc.tzinfo is None:
            msg_date_utc = msg_date_utc.replace(tzinfo=timezone.utc)

        if not use_incremental and cutoff_utc and msg_date_utc and msg_date_utc < cutoff_utc:
            break

        raw_text = msg.message or ""
        cleaned = sanitize_text(raw_text)

        media_note = ""
        media_kind: str | None = None
        if allow_media and media_cfg and media_state is not None:
            media_note, media_kind = await _extract_message_media_text(
                client=client,
                msg=msg,
                room_name=room_name,
                caption_text=cleaned,
                media_cfg=media_cfg,
                media_client=media_client,
                media_model=media_model,
                media_state=media_state,
                room_media_counter=room_media_counter,
            )

        combined = cleaned
        if media_note:
            combined = f"{cleaned}\n\n{media_note}".strip() if cleaned else media_note

        if not media_note and not is_meaningful_message(combined, min_length):
            continue

        # Tier 3 일반 채널은 매크로·금리·FX·크로스에셋 관련 메시지만 통과 (무료 티어 429 방지)
        if tier3_ficc_only and not TIER3_FICC_RE.search(combined):
            continue

        if len(combined) > max_text_length:
            combined = combined[:max_text_length] + " ...[truncated]"

        kst_dt = (msg_date_utc or datetime.now(timezone.utc)).astimezone(KST)
        entry: dict[str, Any] = {
            "id": msg.id,
            "date": kst_dt.strftime("%Y-%m-%d"),
            "timestamp": kst_dt.isoformat(),
            "text": combined,
            "link": build_message_link(entity, msg.id),
        }
        if media_kind:
            entry["media_kind"] = media_kind
        messages_out.append(entry)

    return messages_out, max_seen_id


async def collect_messages(
    config: dict[str, Any],
    cursors_path: Path,
    mode: str = "incremental",
    lookback_days: int | None = None,
    max_per_room_override: int | None = None,
) -> dict[str, Any]:
    api_id_raw = os.environ.get("TG_API_ID", "").strip()
    api_hash = os.environ.get("TG_API_HASH", "").strip()
    session_str = os.environ.get("TG_SESSION", "").strip()

    if not (api_id_raw and api_hash and session_str):
        raise RuntimeError(
            "필수 환경변수가 누락되었습니다: TG_API_ID, TG_API_HASH, TG_SESSION"
        )

    api_id = int(api_id_raw)
    days = lookback_days or int(config.get("initial_lookback_days", 7))
    max_per_room = max_per_room_override or int(config.get("max_messages_per_room", 40))
    min_length = int(config.get("min_message_length", 15))
    media_cfg = config.get("multimodal", {})
    allowed_media_tiers = set(media_cfg.get("allowed_tiers", ["tier0", "tier1"]))

    media_client, media_model = (
        create_media_gemini_client() if media_cfg.get("enabled", False) else (None, "")
    )
    media_state = {"used": 0}

    if cursors_path.exists():
        cursors = json.loads(cursors_path.read_text(encoding="utf-8"))
    else:
        cursors = {"last_run_at": None, "dialogs": {}}

    dialog_cursors: dict[str, Any] = cursors.setdefault("dialogs", {})
    cutoff_utc = datetime.now(timezone.utc) - timedelta(days=days)

    collected_rooms: list[dict[str, Any]] = []
    scanned_dialogs: list[dict[str, Any]] = []
    rnr_candidates: list[dict[str, Any]] = []
    rnr_room_payload: dict[str, Any] | None = None
    total_messages = 0
    fetched_count = 0

    print(
        f"[수집 시작] mode={mode}, days={days}, max_per_room={max_per_room}, "
        f"multimodal={bool(media_cfg.get('enabled', False))} (model={media_model})",
        flush=True,
    )

    async with TelegramClient(
        StringSession(session_str),
        api_id,
        api_hash,
        request_retries=2,
        retry_delay=2,
        flood_sleep_threshold=30,
    ) as client:
        async for dialog in client.iter_dialogs():
            entity = dialog.entity
            dialog_id = int(dialog.id)
            room_name = (dialog.name or "").strip() or f"Room-{dialog_id}"
            room_type = detect_room_type(entity)

            is_bot = bool(isinstance(entity, User) and getattr(entity, "bot", False))
            if is_bot and room_name.lower() in {"botfather", "spambot"}:
                continue

            if should_exclude_dialog(dialog_id, room_name, room_type, config):
                continue

            dialog_date = dialog.date
            if dialog_date and dialog_date.tzinfo is None:
                dialog_date = dialog_date.replace(tzinfo=timezone.utc)

            rnr_rank = parse_rnr_weekly_rank(room_name, dialog_date)
            if rnr_rank is not None:
                rnr_candidates.append(
                    {
                        "id": dialog_id,
                        "name": room_name,
                        "type": room_type,
                        "tier": "tier0",
                        "username": getattr(entity, "username", None),
                        "entity": entity,
                        "rank": rnr_rank,
                    }
                )
                continue

            room_tier = classify_room_tier(dialog_id, room_name, config)

            scanned_dialogs.append(
                {
                    "id": str(dialog_id),
                    "name": room_name,
                    "type": room_type,
                    "tier": room_tier,
                    "username": getattr(entity, "username", None),
                }
            )

            cursor_key = str(dialog_id)
            prev_info = dialog_cursors.get(cursor_key, {})
            prev_last_id = int(prev_info.get("last_message_id", 0))

            use_incremental = mode == "incremental" and prev_last_id > 0

            if use_incremental and dialog.message and dialog.message.id <= prev_last_id:
                continue

            if not use_incremental and dialog_date and dialog_date < cutoff_utc:
                continue

            room_limit = (
                max(max_per_room, 65)
                if room_tier == "tier05"
                else (max(max_per_room, 60) if room_tier == "tier1" else max_per_room)
            )
            max_txt = (
                3000
                if room_tier == "tier05"
                else (2800 if room_tier == "tier1" else (1500 if room_tier == "tier2" else 1000))
            )
            allow_media = room_tier in allowed_media_tiers
            timeout_sec = 75 if allow_media else ROOM_FETCH_TIMEOUT_SEC

            iter_kwargs: dict[str, Any] = {"limit": room_limit}
            if use_incremental:
                iter_kwargs["min_id"] = prev_last_id

            fetched_count += 1

            try:
                messages_out, max_seen_id = await asyncio.wait_for(
                    _fetch_room_messages(
                        client=client,
                        entity=entity,
                        room_name=room_name,
                        iter_kwargs=iter_kwargs,
                        use_incremental=use_incremental,
                        cutoff_utc=cutoff_utc,
                        min_length=min_length,
                        prev_last_id=prev_last_id,
                        max_text_length=max_txt,
                        tier3_ficc_only=(room_tier == "tier3"),
                        allow_media=allow_media,
                        media_cfg=media_cfg,
                        media_client=media_client,
                        media_model=media_model,
                        media_state=media_state,
                    ),
                    timeout=timeout_sec,
                )
            except asyncio.TimeoutError:
                print(
                    f"[경고] '{room_name}'({dialog_id}) 시간 초과({timeout_sec}초)로 건너뜁니다.",
                    flush=True,
                )
                await asyncio.sleep(0.5)
                continue
            except RpcCallFailError:
                print(
                    f"[경고] '{room_name}'({dialog_id}) 텔레그램 내부 오류(RpcCallFailError)로 건너뜁니다.",
                    flush=True,
                )
                await asyncio.sleep(1.5)
                continue
            except FloodWaitError as e:
                wait_sec = min(int(e.seconds) + 2, 60)
                print(
                    f"[경고] FloodWait 감지 ({room_name}): {wait_sec}초 대기 후 계속합니다.",
                    flush=True,
                )
                await asyncio.sleep(wait_sec)
                continue
            except Exception as exc:
                print(f"[경고] '{room_name}'({dialog_id}) 수집 중 오류: {exc}", flush=True)
                continue

            if max_seen_id > prev_last_id:
                dialog_cursors[cursor_key] = {
                    "name": room_name,
                    "type": room_type,
                    "tier": room_tier,
                    "last_message_id": max_seen_id,
                    "updated_at": datetime.now(KST).isoformat(),
                }

            if messages_out:
                messages_out.reverse()
                collected_rooms.append(
                    {
                        "id": str(dialog_id),
                        "name": room_name,
                        "type": room_type,
                        "tier": room_tier,
                        "messages": messages_out,
                    }
                )
                total_messages += len(messages_out)

            if fetched_count % 15 == 0:
                print(
                    f"[진행 중] {fetched_count}개 방 조회 완료 / 누적 메시지 {total_messages}건 / 미디어 분석 {media_state['used']}건",
                    flush=True,
                )

            await asyncio.sleep(ROOM_REQUEST_DELAY_SEC)

        if rnr_candidates:
            best_rnr = max(rnr_candidates, key=lambda c: c["rank"])
            rnr_id = best_rnr["id"]
            rnr_name = best_rnr["name"]
            rnr_type = best_rnr["type"]

            scanned_dialogs.append(
                {
                    "id": str(rnr_id),
                    "name": rnr_name,
                    "type": rnr_type,
                    "tier": "tier0",
                    "username": best_rnr.get("username"),
                }
            )

            print(
                f"[R&R 탐지] 후보 {len(rnr_candidates)}개 중 최신 주차 방 선택: '{rnr_name}'({rnr_id})",
                flush=True,
            )

            try:
                rnr_msgs, rnr_max_id = await asyncio.wait_for(
                    _fetch_room_messages(
                        client=client,
                        entity=best_rnr["entity"],
                        room_name=rnr_name,
                        iter_kwargs={"limit": RNR_MAX_MESSAGES},
                        use_incremental=False,
                        cutoff_utc=None,
                        min_length=RNR_MIN_MESSAGE_LENGTH,
                        prev_last_id=0,
                        max_text_length=RNR_MAX_TEXT_LENGTH,
                        tier3_ficc_only=False,
                        allow_media=("tier0" in allowed_media_tiers),
                        media_cfg=media_cfg,
                        media_client=media_client,
                        media_model=media_model,
                        media_state=media_state,
                    ),
                    timeout=RNR_FETCH_TIMEOUT_SEC,
                )
                rnr_msgs.reverse()

                if rnr_max_id > 0:
                    dialog_cursors[str(rnr_id)] = {
                        "name": rnr_name,
                        "type": rnr_type,
                        "tier": "tier0",
                        "last_message_id": rnr_max_id,
                        "updated_at": datetime.now(KST).isoformat(),
                    }

                rnr_room_payload = {
                    "id": str(rnr_id),
                    "name": rnr_name,
                    "type": rnr_type,
                    "tier": "tier0",
                    "messages": rnr_msgs,
                }
                total_messages += len(rnr_msgs)
                print(
                    f"[R&R 수집 완료] '{rnr_name}' 전체 메시지 {len(rnr_msgs)}건 수집",
                    flush=True,
                )
            except Exception as exc:
                print(f"[경고] R&R 최신 방 '{rnr_name}'({rnr_id}) 수집 중 오류: {exc}", flush=True)

    cursors["last_run_at"] = datetime.now(KST).isoformat()

    tier_counts = {"tier05": 0, "tier1": 0, "tier2": 0, "tier3": 0}
    for r in collected_rooms:
        t = r.get("tier", "tier3")
        tier_counts[t] = tier_counts.get(t, 0) + 1

    print(
        f"[수집 완료] 스캔 {len(scanned_dialogs)}개 / "
        f"신규 방 T0.5={tier_counts['tier05']}, T1={tier_counts['tier1']}, T2={tier_counts['tier2']}, T3={tier_counts['tier3']} / "
        f"R&R={'있음' if rnr_room_payload else '없음'} / "
        f"총 메시지 {total_messages}건 / 미디어 분석 {media_state['used']}건",
        flush=True,
    )

    return {
        "collected_at": datetime.now(KST).isoformat(),
        "mode": mode,
        "lookback_days": days,
        "total_messages": total_messages,
        "media_analyzed": media_state["used"],
        "rooms": collected_rooms,
        "rnr_room": rnr_room_payload,
        "scanned_dialogs": scanned_dialogs,
        "cursors": cursors,
    }
