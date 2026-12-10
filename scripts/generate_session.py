"""
최초 1회 로컬(개인 노트북)에서 실행해 Telethon StringSession 문자열을 발급받는 스크립트입니다.
발급된 문자열은 GitHub Repository Secret `TG_SESSION`에 등록하세요.
"""

import asyncio
import os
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


if __name__ == "__main__":
    asyncio.run(main())
