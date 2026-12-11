"""
텔레그램 전체 대화방(채널, 그룹, 개인방)을 티어(Tier 0~3)로 분류해 수집합니다.
- Tier 0: Risk & Return(리앤리) 최신 주차 방 전체 무누락 수집
- Tier 1: 핵심 채권·금리·FX·매크로 애널리스트 방 (긴 원문/더 많은 메시지 보존)
- Tier 2: 독립 매크로·외신·글로벌 전략 방
- Tier 3: 기타 일반 채널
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

KST = timezone(timedelta(hours=9))

ALWAYS_EXCLUDED_IDS = {777000}
ROOM_FETCH_TIMEOUT_SEC = 25
ROOM_REQUEST_DELAY_SEC = 0.35

RNR_MAX_MESSAGES = 300
RNR_MIN_MESSAGE_LENGTH = 5
RNR_MAX_TEXT_LENGTH = 3000
RNR_FETCH_TIMEOUT_SEC = 60

RNR_BRAND_RE = re.compile(r"(?:risk\s*&\s*return|r\s*&\s*r|리앤리)", re.IGNORECASE)
RNR_MONTH_WEEK_RE = re.compile(r"(\d{1,2})\s*월\s*(\d{1,2})(?:\s*[-~]\s*(\d{1,2}))?\s*주차")
RNR_YEAR_RE = re.compile(r"(?:20)?(\d{2})\s*년")
RNR_W_RE = re.compile(r"\bW(\d{1,2})\b", re.IGNORECASE)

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
    tier1_ids = {int(x) for x in tiers_cfg.get("tier1_ids", [])}
    tier2_ids = {int(x) for x in tiers_cfg.get("tier2_ids", [])}

    if dialog_id in tier1_ids:
        return "tier1"
    if dialog_id in tier2_ids:
        return "tier2"

    lower_name = room_name.lower()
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


async def _fetch_room_messages(
    client: TelegramClient,
    entity: Any,
    iter_kwargs: dict[str, Any],
    use_incremental: bool,
    cutoff_utc: datetime | None,
    min_length: int,
    prev_last_id: int,
    max_text_length: int = 1200,
) -> tuple[list[dict[str, Any]], int]:
    messages_out: list[dict[str, Any]] = []
    max_seen_id = prev_last_id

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
        if not is_meaningful_message(cleaned, min_length):
            continue

        if len(cleaned) > max_text_length:
            cleaned = cleaned[:max_text_length] + " ...[truncated]"

        kst_dt = (msg_date_utc or datetime.now(timezone.utc)).astimezone(KST)
        messages_out.append(
            {
                "id": msg.id,
                "date": kst_dt.strftime("%Y-%m-%d"),
                "timestamp": kst_dt.isoformat(),
                "text": cleaned,
                "link": build_message_link(entity, msg.id),
            }
        )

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

    print(f"[수집 시작] mode={mode}, days={days}, max_per_room={max_per_room}", flush=True)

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

            room_limit = max(max_per_room, 60) if room_tier == "tier1" else max_per_room
            max_txt = 2400 if room_tier == "tier1" else (1500 if room_tier == "tier2" else 1100)
            iter_kwargs: dict[str, Any] = {"limit": room_limit}
            if use_incremental:
                iter_kwargs["min_id"] = prev_last_id

            fetched_count += 1

            try:
                messages_out, max_seen_id = await asyncio.wait_for(
                    _fetch_room_messages(
                        client=client,
                        entity=entity,
                        iter_kwargs=iter_kwargs,
                        use_incremental=use_incremental,
                        cutoff_utc=cutoff_utc,
                        min_length=min_length,
                        prev_last_id=prev_last_id,
                        max_text_length=max_txt,
                    ),
                    timeout=ROOM_FETCH_TIMEOUT_SEC,
                )
            except asyncio.TimeoutError:
                print(
                    f"[경고] '{room_name}'({dialog_id}) 시간 초과({ROOM_FETCH_TIMEOUT_SEC}초)로 건너뜁니다.",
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
                    f"[진행 중] {fetched_count}개 방 조회 완료 / 누적 메시지 {total_messages}건",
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
                        iter_kwargs={"limit": RNR_MAX_MESSAGES},
                        use_incremental=False,
                        cutoff_utc=None,
                        min_length=RNR_MIN_MESSAGE_LENGTH,
                        prev_last_id=0,
                        max_text_length=RNR_MAX_TEXT_LENGTH,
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

    tier_counts = {"tier1": 0, "tier2": 0, "tier3": 0}
    for r in collected_rooms:
        t = r.get("tier", "tier3")
        tier_counts[t] = tier_counts.get(t, 0) + 1

    print(
        f"[수집 완료] 스캔 {len(scanned_dialogs)}개 / "
        f"신규 방 T1={tier_counts['tier1']}, T2={tier_counts['tier2']}, T3={tier_counts['tier3']} / "
        f"R&R={'있음' if rnr_room_payload else '없음'} / 총 메시지 {total_messages}건",
        flush=True,
    )

    return {
        "collected_at": datetime.now(KST).isoformat(),
        "mode": mode,
        "lookback_days": days,
        "total_messages": total_messages,
        "rooms": collected_rooms,
        "rnr_room": rnr_room_payload,
        "scanned_dialogs": scanned_dialogs,
        "cursors": cursors,
    }
