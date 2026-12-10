"""
TG Intel Desk 전체 동기화 파이프라인 진입점.
1. 텔레그램 전체 방 증분 수집 (collect_telegram.py)
2. Gemini API 트리 구조화 및 기존 트리 병합 (build_tree.py)
3. docs/data/intel.json 및 state/cursors.json 원자적 저장
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from build_tree import build_updated_intel
from collect_telegram import collect_messages

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "config" / "sources.json"
CURSORS_PATH = ROOT_DIR / "state" / "cursors.json"
OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "intel.json"


def atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    tmp_path.replace(path)


async def run(mode: str, days: int | None, max_per_room: int | None) -> None:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))

    existing_data = None
    if OUTPUT_PATH.exists():
        try:
            existing_data = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print("[경고] 기존 intel.json 파싱 실패. 새로 생성합니다.")

    collected = await collect_messages(
        config=config,
        cursors_path=CURSORS_PATH,
        mode=mode,
        lookback_days=days,
        max_per_room_override=max_per_room,
    )

    updated_intel = build_updated_intel(
        existing_data=existing_data,
        collected=collected,
        config=config,
    )

    atomic_write_json(OUTPUT_PATH, updated_intel)
    atomic_write_json(CURSORS_PATH, collected["cursors"])
    print(f"[저장 완료] {OUTPUT_PATH}")


def main() -> None:
    parser = argparse.ArgumentParser(description="TG Intel Desk 동기화 파이프라인")
    parser.add_argument(
        "--mode",
        choices=["incremental", "lookback"],
        default="incremental",
        help="incremental: 마지막 수집 이후 신규 메시지만 / lookback: 지정 기간 재수집",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=None,
        help="최초 실행 또는 lookback 모드 시 조회할 과거 일수 (기본값: config/sources.json의 7일)",
    )
    parser.add_argument(
        "--max-per-room",
        type=int,
        default=None,
        help="방별 최대 수집 메시지 수 오버라이드",
    )
    args = parser.parse_args()
    asyncio.run(run(mode=args.mode, days=args.days, max_per_room=args.max_per_room))


if __name__ == "__main__":
    main()
