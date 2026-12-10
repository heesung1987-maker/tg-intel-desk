"""
최초 1회 로컬(개인 노트북)에서 실행해 Telethon StringSession 문자열을 발급받는 스크립트입니다.
발급된 문자열은 GitHub Repository Secret `TG_SESSION`에 등록하세요.
"""

import asyncio
import os
import subprocess
from telethon import TelegramClient
from telethon.sessions import StringSession


async def main() -> None:
    print("=" * 60)
    print("  TG Intel Desk - Telegram StringSession 발급 도우미")
    print("  사전 준비: https://my.telegram.org -> API development tools")
    print("=" * 60)

    api_id_raw = os.environ.get("TG_API_ID") or input("Telegram API_ID 입력: ").strip()
    api_hash = os.environ.get("TG_API_HASH") or input("Telegram API_HASH 입력: ").strip()

    try:
        api_id = int(api_id_raw)
    except ValueError:
        print("[오류] API_ID는 숫자여야 합니다.")
        return

    async with TelegramClient(StringSession(), api_id, api_hash) as client:
        me = await client.get_me()
        session_str = client.session.save()

        print("\n" + "=" * 60)
        print(f"로그인 성공: {me.first_name or ''} (@{me.username or 'no-username'})")
        print("아래 문자열을 복사해 GitHub Secret [TG_SESSION]에 등록하세요.")
        print("※ 주의: 이 문자열은 계정 로그인 권한을 가지므로 절대 공개 저장소에 커밋하지 마세요.")
        print("=" * 60)
        print(session_str)
        print("=" * 60)
        print(f"[확인] 길이: {len(session_str)}자 / 시작 문자: '{session_str[:1]}'")

        try:
            subprocess.run(["clip"], input=session_str, text=True, check=True)
            print("✅ 클립보드에 자동 복사되었습니다! GitHub Secret [TG_SESSION]에 바로 Ctrl+V로 붙여넣으세요.")
        except Exception:
            print("※ 클립보드 자동 복사 실패 — 위 문자열을 줄바꿈 없이 한 줄로 복사해 주세요.")


if __name__ == "__main__":
    asyncio.run(main())
