"""
TG Intel Desk v2 전체 동기화 파이프라인 진입점.
1. 텔레그램 티어별(Tier 0~3) 수집 + Tier 0/1 PDF·차트 멀티모달 분석 (collect_telegram.py)
2. Gemini API FICC 중심 트리 구조화 및 기존 트리 병합 (build_tree.py)
3. 월별 아카이브 누적 + NotebookLM용 마크다운 코퍼스 + FICC 시그널 엔진 생성 (build_signals.py)
4. (Phase 4 추가 시) 필요 시 주간 딥다이브 리포트 생성 (build_weekly_report.py)
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from build_signals import build_signals, update_archive_and_corpus
from build_tree import build_updated_intel
from collect_telegram import collect_messages

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "config" / "sources.json"
WATCHLIST_PATH = ROOT_DIR / "config" / "watchlist.json"
CURSORS_PATH = ROOT_DIR / "state" / "cursors.json"
ARCHIVE_DIR = ROOT_DIR / "state" / "archive"
OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "intel.json"
SIGNALS_PATH = ROOT_DIR / "docs" / "data" / "signals.json"
WEEKLY_PATH = ROOT_DIR / "docs" / "data" / "weekly_reports.json"
CORPUS_DIR = ROOT_DIR / "docs" / "archive"


def atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    tmp_path.replace(path)


async def run(mode: str, days: int | None, max_per_room: int | None, run_weekly: bool) -> None:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    watchlist = (
        json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
        if WATCHLIST_PATH.exists()
        else {"assets": []}
    )

    existing_data = None
    if OUTPUT_PATH.exists():
        try:
            existing_data = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print("[경고] 기존 intel.json 파싱 실패. 새로 생성합니다.", flush=True)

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

    update_archive_and_corpus(
        intel=updated_intel,
        archive_dir=ARCHIVE_DIR,
        corpus_dir=CORPUS_DIR,
    )

    signals = build_signals(
        intel=updated_intel,
        watchlist=watchlist,
        config=config,
    )
    atomic_write_json(SIGNALS_PATH, signals)

    if run_weekly or not WEEKLY_PATH.exists():
        try:
            from build_weekly_report import build_weekly_report
            build_weekly_report(force=run_weekly)
        except ImportError:
            pass
        except Exception as exc:
            print(f"[경고] 주간 리포트 생성 중 오류 (메인 동기화는 완료): {exc}", flush=True)

    print(f"[저장 완료] {OUTPUT_PATH}, {SIGNALS_PATH}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="TG Intel Desk v2 동기화 파이프라인")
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
        help="최초 실행 또는 lookback 모드 시 조회할 과거 일수",
    )
    parser.add_argument(
        "--max-per-room",
        type=int,
        default=None,
        help="방별 최대 수집 메시지 수 오버라이드",
    )
    parser.add_argument(
        "--weekly",
        action="store_true",
        help="주간 딥다이브 리포트까지 함께 생성/갱신",
    )
    args = parser.parse_args()
    asyncio.run(
        run(
            mode=args.mode,
            days=args.days,
            max_per_room=args.max_per_room,
            run_weekly=args.weekly,
        )
    )


if __name__ == "__main__":
    main()
