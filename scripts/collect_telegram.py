"""
텔레그램 전체 대화방(채널, 그룹, 개인방)에서 신규 메시지를 증분 수집하고
민감정보(로그인 코드, API 키 등) 및 노이즈를 자동 필터링합니다.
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

# 텔레그램 공식 서비스 계정(로그인 인증번호)은 항상 강제 제외
ALWAYS_EXCLUDED_IDS = {777000}

# 방별 조회 타임아웃 및 요청 간격 (텔레그램 서버 부하/무한 대기 방지)
ROOM_FETCH_TIMEOUT_SEC = 25
ROOM_REQUEST_DELAY_SEC = 0.35

# 민감정보 자동 마스킹 정규식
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
    # 과도한 공백·줄바꿈 정리 (단락은 유지)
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
    cutoff_utc: datetime,
    min_length: int,
    prev_last_id: int,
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

        if not use_incremental and msg_date_utc and msg_date_utc < cutoff_utc:
            break

        raw_text = msg.message or ""
        cleaned = sanitize_text(raw_text)
        if not is_meaningful_message(cleaned, min_length):
            continue

        # 메시지 길이가 너무 긴 리포트 원문은 핵심 구간 보존
        if len(cleaned) > 1200:
            cleaned = cleaned[:1200] + " ...[truncated]"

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
    max_per_room = max_per_room_override or int(config.get("max_messages_per_room", 150))
    min_length = int(config.get("min_message_length", 12))

    if cursors_path.exists():
        cursors = json.loads(cursors_path.read_text(encoding="utf-8"))
    else:
        cursors = {"last_run_at": None, "dialogs": {}}

    dialog_cursors: dict[str, Any] = cursors.setdefault("dialogs", {})
    cutoff_utc = datetime.now(timezone.utc) - timedelta(days=days)

    collected_rooms: list[dict[str, Any]] = []
    scanned_dialogs: list[dict[str, Any]] = []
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

            scanned_dialogs.append(
                {
                    "id": str(dialog_id),
                    "name": room_name,
                    "type": room_type,
                    "username": getattr(entity, "username", None),
                }
            )

            cursor_key = str(dialog_id)
            prev_info = dialog_cursors.get(cursor_key, {})
            prev_last_id = int(prev_info.get("last_message_id", 0))

            use_incremental = mode == "incremental" and prev_last_id > 0

            # 최적화: 마지막 메시지 ID가 이미 수집한 ID 이하라면 스킵
            if use_incremental and dialog.message and dialog.message.id <= prev_last_id:
                continue

            dialog_date = dialog.date
            if dialog_date and dialog_date.tzinfo is None:
                dialog_date = dialog_date.replace(tzinfo=timezone.utc)
            if not use_incremental and dialog_date and dialog_date < cutoff_utc:
                continue

            iter_kwargs: dict[str, Any] = {"limit": max_per_room}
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
                    "last_message_id": max_seen_id,
                    "updated_at": datetime.now(KST).isoformat(),
                }

            if messages_out:
                # 시간순(오래된 것 -> 최신) 정렬
                messages_out.reverse()
                collected_rooms.append(
                    {
                        "id": str(dialog_id),
                        "name": room_name,
                        "type": room_type,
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

    cursors["last_run_at"] = datetime.now(KST).isoformat()

    print(
        f"[수집 완료] 스캔 대화방 {len(scanned_dialogs)}개 / "
        f"신규 메시지 있는 방 {len(collected_rooms)}개 / 총 메시지 {total_messages}건",
        flush=True,
    )

    return {
        "collected_at": datetime.now(KST).isoformat(),
        "mode": mode,
        "lookback_days": days,
        "total_messages": total_messages,
        "rooms": collected_rooms,
        "scanned_dialogs": scanned_dialogs,
        "cursors": cursors,
    }
