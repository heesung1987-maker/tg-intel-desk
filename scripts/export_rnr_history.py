"""
전체 기간 R&R 주차방 히스토리를 지정된 외부 비공개 디렉토리(--out-dir)로 수집합니다.
- 공개 저장소 로그 보호를 위해 대화 내용이나 방 원문 제목을 표준출력에 노출하지 않습니다.
- 이미 저장된 과거 주차 파일은 건너뛰고(최신 2주만 갱신), 중단 후 재실행 시 자동 이어받기합니다.
"""

from __future__ import annotations

import argparse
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

KST = timezone(timedelta(hours=9))

RNR_BRAND_RE = re.compile(r"(?:risk\s*&\s*return|r\s*&\s*r|리앤리)", re.IGNORECASE)
RNR_MONTH_WEEK_RE = re.compile(r"(\d{1,2})\s*월\s*(\d{1,2})(?:\s*[-~]\s*(\d{1,2}))?\s*주차")
RNR_YEAR_RE = re.compile(r"(?:20)?(\d{2})\s*년")
RNR_W_RE = re.compile(r"\bW(\d{1,2})\b", re.IGNORECASE)


def parse_rnr_rank(room_name: str, fallback_dt: datetime | None = None) -> tuple[int, int, int, float] | None:
    if not RNR_BRAND_RE.search(room_name or ""):
        return None
    mw = RNR_MONTH_WEEK_RE.search(room_name)
    wm = RNR_W_RE.search(room_name)
    if not mw and not wm:
        return None
    ts = fallback_dt.timestamp() if fallback_dt else 0.0
    fy = fallback_dt.year if fallback_dt else 0
    ym = RNR_YEAR_RE.search(room_name)
    year = (2000 + int(ym.group(1))) if ym else fy
    if mw:
        return (year, int(mw.group(1)), int(mw.group(3) or mw.group(2)), ts)
    return (year, 0, int(wm.group(1)), ts)


async def collect_all(out_dir: Path, max_msgs: int = 600, refresh_latest: int = 2) -> None:
    api_id = int(os.environ["TG_API_ID"])
    api_hash = os.environ["TG_API_HASH"].strip()
    session_str = os.environ["TG_SESSION"].strip()

    out_dir.mkdir(parents=True, exist_ok=True)
    client = TelegramClient(StringSession(session_str), api_id, api_hash)
    await client.start()

    try:
        candidates: list[dict[str, Any]] = []
        async for dialog in client.iter_dialogs():
            name = (dialog.name or "").strip()
            rk = parse_rnr_rank(name, dialog.date)
            if rk is None:
                continue
            candidates.append(
                {
                    "id": str(dialog.id),
                    "name": name,
                    "rank": rk,
                    "entity": dialog.entity,
                    "dialog_date": dialog.date.astimezone(KST).strftime("%Y-%m-%d") if dialog.date else "",
                }
            )

        candidates.sort(key=lambda c: c["rank"])
        total = len(candidates)
        print(f"[R&R Export] Detected {total} weekly rooms.", flush=True)
        latest_ids = {c["id"] for c in candidates[-refresh_latest:]} if refresh_latest > 0 else set()

        collected_new = 0
        skipped = 0
        total_msgs = 0

        for idx, c in enumerate(candidates, start=1):
            rid = c["id"]
            out_file = out_dir / f"{rid}.json"
            if out_file.exists() and rid not in latest_ids:
                skipped += 1
                continue

            msgs: list[dict[str, Any]] = []
            for attempt in range(3):
                try:
                    msgs = []

                    async def _fetch() -> None:
                        async for m in client.iter_messages(c["entity"], limit=max_msgs):
                            txt = (getattr(m, "message", None) or "").strip()
                            if not txt or len(txt) < 5:
                                continue
                            dt_kst = m.date.astimezone(KST) if m.date else None
                            msgs.append(
                                {
                                    "id": int(m.id),
                                    "date": dt_kst.strftime("%Y-%m-%d") if dt_kst else "",
                                    "time": dt_kst.strftime("%H:%M") if dt_kst else "",
                                    "sender_id": str(getattr(m, "sender_id", "") or ""),
                                    "text": txt[:2500],
                                }
                            )

                    await asyncio.wait_for(_fetch(), timeout=45)
                    break
                except FloodWaitError as fe:
                    wait = min(int(fe.seconds) + 2, 60)
                    print(f"  [{idx}/{total}] FloodWait {wait}s", flush=True)
                    await asyncio.sleep(wait)
                except RpcCallFailError:
                    await asyncio.sleep(2.5)
                except Exception as exc:
                    print(f"  [{idx}/{total}] Retry {attempt + 1}/3 ({type(exc).__name__})", flush=True)
                    await asyncio.sleep(1.5)

            msgs.reverse()
            dates = [m["date"] for m in msgs if m["date"]]
            payload = {
                "room_id": rid,
                "room_name": c["name"],
                "rank": list(c["rank"][:3]),
                "start_date": dates[0] if dates else c["dialog_date"],
                "end_date": dates[-1] if dates else c["dialog_date"],
                "message_count": len(msgs),
                "collected_at": datetime.now(KST).isoformat(),
                "messages": msgs,
            }
            out_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            collected_new += 1
            total_msgs += len(msgs)
            if idx % 10 == 0 or idx == total:
                print(f"  [{idx}/{total}] progress: fetched={collected_new}, skipped={skipped}, msgs={total_msgs}", flush=True)
            await asyncio.sleep(0.35)

        print(f"[R&R Export Done] total_rooms={total}, fetched={collected_new}, skipped={skipped}, msgs={total_msgs}", flush=True)
    finally:
        await client.disconnect()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--max-msgs", type=int, default=600)
    args = ap.parse_args()
    asyncio.run(collect_all(Path(args.out_dir), max_msgs=args.max_msgs))


if __name__ == "__main__":
    main()
