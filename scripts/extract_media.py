"""
Tier 0(R&R) 및 Tier 1(핵심 채권·FX·매크로) 방에 첨부된
PDF 리포트와 차트/표 이미지를 분석해 텍스트 인사이트로 변환합니다.
원본 미디어 파일은 메모리에서만 처리하고 저장소에 남기지 않습니다.
"""

from __future__ import annotations

import io
import os
import re
import time

from google import genai
from google.genai import types

try:
    from pypdf import PdfReader
except Exception:
    PdfReader = None  # type: ignore[assignment]

WHITESPACE_RE = re.compile(r"[ \t]+")
MULTILINE_RE = re.compile(r"\n{3,}")
RETRY_SEC_RE = re.compile(r"retry in\s+(\d+(?:\.\d+)?)s", re.IGNORECASE)
DEFAULT_MEDIA_MODEL = "gemini-3.5-flash-lite"


def create_media_gemini_client() -> tuple[genai.Client | None, str]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return None, DEFAULT_MEDIA_MODEL
    model = (
        os.environ.get("GEMINI_MEDIA_MODEL", "").strip()
        or os.environ.get("GEMINI_MODEL", "").strip()
        or DEFAULT_MEDIA_MODEL
    )
    return genai.Client(api_key=api_key), model


def _clean_extracted_text(raw: str) -> str:
    text = WHITESPACE_RE.sub(" ", raw)
    text = MULTILINE_RE.sub("\n\n", text)
    return text.strip()


def _call_gemini_with_retry(client: genai.Client, model_name: str, contents: object) -> str:
    for attempt in range(3):
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(temperature=0.15),
            )
            time.sleep(2.5)
            return (resp.text or "").strip()
        except Exception as exc:
            err_msg = str(exc)
            if any(code in err_msg for code in ("404", "NOT_FOUND", "401", "403", "API_KEY_INVALID")):
                raise
            is_rate = "429" in err_msg or "RESOURCE_EXHAUSTED" in err_msg
            m = RETRY_SEC_RE.search(err_msg)
            wait_sec = (float(m.group(1)) + 2.0) if m else (20.0 if is_rate else 5.0)
            wait_sec = min(wait_sec, 45.0)
            print(f"[경고] 미디어 Gemini 호출 실패 (시도 {attempt + 1}/3, {wait_sec:.0f}초 대기): {exc}", flush=True)
            if attempt < 2:
                time.sleep(wait_sec)
    return ""


def extract_pdf_text_fast(pdf_bytes: bytes, max_pages: int = 16) -> str:
    if PdfReader is None:
        return ""
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
        pages = reader.pages[:max_pages]
        chunks: list[str] = []
        for idx, page in enumerate(pages, start=1):
            try:
                page_txt = page.extract_text() or ""
            except Exception:
                page_txt = ""
            page_txt = _clean_extracted_text(page_txt)
            if page_txt:
                chunks.append(f"[p.{idx}] {page_txt}")
        return "\n".join(chunks).strip()
    except Exception:
        return ""


def summarize_pdf_bytes(
    pdf_bytes: bytes,
    filename: str,
    room_name: str,
    client: genai.Client | None,
    model_name: str,
    max_pages: int = 16,
) -> str:
    extracted = extract_pdf_text_fast(pdf_bytes, max_pages=max_pages)

    prompt_header = (
        f"당신은 채권·금리·FX·매크로 전문 애널리스트입니다. "
        f"'{room_name}' 방에 첨부된 PDF 리포트('{filename}')의 핵심을 한국어로 5~7줄 불릿(-)으로 요약하세요.\n"
        "반드시 포함: 1) 리포트 제목/하우스 핵심 콜(방향성) 2) 금리·환율·지표 핵심 수치/타겟 레인지 "
        "3) 주요 근거·차트 시사점 4) 기존 뷰 대비 변화나 리스크 요인.\n"
        "인사말 없이 핵심 팩트만 출력하세요."
    )

    if client is not None:
        try:
            if len(extracted) >= 350:
                snippet = extracted[:20000]
                summary = _call_gemini_with_retry(
                    client,
                    model_name,
                    f"{prompt_header}\n\n[PDF 추출 텍스트]\n{snippet}",
                )
                if summary:
                    return f"[PDF 리포트 분석: {filename}]\n{summary[:2000]}"
            elif len(pdf_bytes) <= 10 * 1024 * 1024:
                summary = _call_gemini_with_retry(
                    client,
                    model_name,
                    [
                        prompt_header,
                        types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"),
                    ],
                )
                if summary:
                    return f"[PDF 리포트 분석(스캔본): {filename}]\n{summary[:2000]}"
        except Exception as exc:
            print(f"[경고] PDF Gemini 요약 실패 ({filename}): {exc}", flush=True)

    if extracted:
        return f"[PDF 원문 발췌: {filename}]\n{extracted[:1800]}"
    return ""


def summarize_image_bytes(
    image_bytes: bytes,
    mime_type: str,
    room_name: str,
    caption_hint: str,
    client: genai.Client | None,
    model_name: str,
) -> str:
    if client is None or not image_bytes:
        return ""

    hint = f"\n동반 메시지: {caption_hint[:300]}" if caption_hint else ""
    prompt = (
        f"당신은 채권·금리·FX·매크로 리서치 애널리스트입니다. "
        f"'{room_name}' 방에 올라온 이미지가 금융 차트, 통계 표, 리서치 슬라이드인지 확인하세요.{hint}\n"
        "- 투자·매크로·금리·FX·시장 데이터가 없는 단순 광고/배너/인사/밈 이미지라면 정확히 'SKIP'만 출력하세요.\n"
        "- 차트/표/리서치 이미지라면 3~4줄 불릿(-)으로 핵심만 한국어 정리하세요:\n"
        "  • 차트/표 제목 및 측정 변수\n"
        "  • 최신 수치·레벨·추세 또는 변곡점\n"
        "  • 매크로·금리·FX 관점의 시사점"
    )

    try:
        out = _call_gemini_with_retry(
            client,
            model_name,
            [
                prompt,
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type or "image/jpeg"),
            ],
        )
        if not out or out.upper().startswith("SKIP"):
            return ""
        return f"[첨부 차트/이미지 분석]\n{out[:1100]}"
    except Exception as exc:
        print(f"[경고] 이미지 Gemini 분석 실패 ({room_name}): {exc}", flush=True)
        return ""
