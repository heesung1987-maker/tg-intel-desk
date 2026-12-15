"""
수집된 텔레그램 대화 내용을 티어(Tier 0~3)별로 Gemini API로 분석하여
매크로·금리·FX 중심의 트리 구조로 병합·요약하고 대시보드용 JSON을 생성합니다.
(중복 제거·병합 엔진 + L1/L2 표준화 + 무료 티어 속도 조절 + PDF/차트 미디어 태그 반영)
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types

KST = timezone(timedelta(hours=9))
ROOT_DIR = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT_DIR / "config" / "watchlist.json"

DEFAULT_MODEL = "gemini-3.5-flash-lite"
MAX_BATCH_CHARS = 70000
TIER1_BATCH_CHARS = 45000
RNR_BATCH_CHARS = 35000
RNR_BATCH_MAX_MSGS = 25
BATCH_PACE_SEC = 5.0
RNR_L1_ID = "rnr"
RETRY_SEC_RE = re.compile(r"retry in\s+(\d+(?:\.\d+)?)s", re.IGNORECASE)
RNR_WEEK_TAG_RE = re.compile(
    r"(\d{1,2}\s*월\s*\d{1,2}(?:\s*[-~]\s*\d{1,2})?\s*주차|\bW\d{1,2}\b)",
    re.IGNORECASE,
)

TIER_PRIORITY = {"tier0": 0, "tier05": 1, "tier1": 2, "tier2": 3, "tier3": 4}
IMPORTANCE_PRIORITY = {"high": 0, "medium": 1, "low": 2}

VALID_STANCES = {
    "dovish_rates_down",
    "hawkish_rates_up",
    "steepener",
    "flattener",
    "usd_bull",
    "usd_bear",
    "neutral",
}

LEGACY_L1_REMAP = {
    "policy": ("macro", "거시지표·재정·지정학"),
    "crypto": ("cross-asset", "원자재·크로스에셋"),
    "sector": ("equity-sector", "기업·섹터·기타"),
    "equity": ("equity-sector", "기업·섹터·기타"),
    "tech": ("equity-sector", "기업·섹터·기타"),
    "general": ("equity-sector", "기업·섹터·기타"),
}

# 표준 L2 중분류 매핑 (파편화된 중분류 자동 통합)
CANONICAL_L2_RULES: dict[str, list[tuple[re.Pattern[str], str, str]]] = {
    "central-bank": [
        (re.compile(r"(?<![가-힣])한은|한국은행|금통위|\bbok\b", re.I), "cb-bok", "한국은행·금통위"),
        (re.compile(r"유동성|rmp|단기채|단기자금|레포|(?<![a-z])qt(?![a-z])|(?<![a-z])qe(?![a-z])|바젤|은행\s*자본|자본\s*규제", re.I), "cb-liquidity", "유동성·RMP·은행규제"),
        (re.compile(r"\bboj\b|일본은행|\becb\b|유럽중앙|\bboe\b|영란은행|\bpboc\b|인민은행|중국\s*통화|글로벌\s*중앙", re.I), "cb-global", "BOJ·ECB·글로벌 중앙은행"),
        (re.compile(r"연준|fomc|파월|점도표|월러|굴스비|기준금리|통화정책|금리", re.I), "cb-fed", "연준·FOMC"),
    ],
    "rates": [
        (re.compile(r"국고채|\bktb\b|국내\s*채권|원화채|wgbi|국채선물", re.I), "rates-ktb", "국고채(KTB)·국내 채권"),
        (re.compile(r"커브|장단기|텀프리미엄|스티프|플래트|입찰|발행", re.I), "rates-curve", "커브·텀프리미엄·입찰"),
        (re.compile(r"크레딧|회사채|하이일드|스왑|\birs\b|\bcrs\b|신용\s*스프레드", re.I), "rates-credit", "크레딧·스왑"),
        (re.compile(r"미국채|\bust\b|\bjgb\b|분트|\bbund\b|길트|금리|채권|국채", re.I), "rates-ust", "미국채(UST)·글로벌 금리"),
    ],
    "fx": [
        (re.compile(r"원달러|원/달러|usdkrw|원화|외환당국|국민연금|환헤지|야간.*원화", re.I), "fx-krw", "원/달러(USD/KRW)·외환수급"),
        (re.compile(r"달러|dxy|엔화|엔달러|usdjpy|유로|위안|환율|외환", re.I), "fx-major", "달러(DXY)·엔화·주요통화"),
    ],
    "macro": [
        (re.compile(r"물가|cpi|pce|ppi|인플레|고용|실업률|nfp|임금|지표|수출|pmi|ism", re.I), "macro-data", "물가·고용·거시지표"),
        (re.compile(r"재정|예산|셧다운|관세|무역|수출\s*통제|ndaa|국방수권법", re.I), "macro-fiscal", "재정·관세·무역"),
        (re.compile(r"정치|지정학|트럼프|군사|중동|러시아|우크라|선거|사법", re.I), "macro-geo", "정치·지정학"),
    ],
    "cross-asset": [
        (re.compile(r"비트코인|가상자산|크립토|디지털자산|암호화폐|pqc", re.I), "cross-crypto", "크립토·디지털자산"),
        (re.compile(r"유가|\bwti\b|브렌트|원자재|금값|국제금|금\s*가격|귀금속|\bgold\b|구리|원유", re.I), "cross-commodity", "원자재(유가·금·구리)"),
        (re.compile(r"증시|주식|나스닥|s&p|변동성|\bvix\b|\bmove\b|리스크", re.I), "cross-equity", "주식·변동성·리스크심리"),
    ],
    "equity-sector": [
        (re.compile(r"ai\s*인프라|데이터센터|엔스케일|네오클라우드|반도체|메모리|hbm|엔비디아|브로드컴|마이크론|삼성전자|하이닉스", re.I), "eq-semi-ai", "반도체·AI 인프라"),
        (re.compile(r"ai\s*모델|에이전트|구글|앤트로픽|오픈ai|빅테크|사이버보안|양자", re.I), "eq-tech", "빅테크·AI 서비스·보안"),
        (re.compile(r"로봇|휴머노이드|조선|방산|바이오|제약|전력|자동차|2차전지", re.I), "eq-industry", "산업·섹터"),
    ],
}

CANONICAL_L2_DEFAULTS: dict[str, tuple[str, str]] = {
    "central-bank": ("cb-fed", "연준·FOMC"),
    "rates": ("rates-ust", "미국채(UST)·글로벌 금리"),
    "fx": ("fx-major", "달러(DXY)·엔화·주요통화"),
    "macro": ("macro-outlook", "거시경제 전망"),
    "cross-asset": ("cross-equity", "주식·변동성·리스크심리"),
    "equity-sector": ("eq-general", "개별기업·기타"),
}

# 중복 탐지용 불용어 및 동의어 정규화
DEDUP_STOPWORDS = {
    "및", "등", "대한", "관련", "위한", "따른", "통한", "대비", "전망", "우려", "지속",
    "가능성", "시사", "발표", "예고", "부합", "기록", "유지", "확대", "축소", "변화",
    "이슈", "시장", "동향", "분석", "요약", "주요", "최근", "올해", "이번", "확산",
    "미국", "한국", "글로벌", "국내", "해외", "기준", "수준", "영향", "배경", "현황",
    "속", "중", "후", "전", "위", "것", "수", "더", "그", "이", "내", "외", "진행", "개시",
}

DEDUP_SYNONYMS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"미\s*연준|연방준비제도|fed\b", re.I), "연준"),
    (re.compile(r"예상치"), "예상"),
    (re.compile(r"단기\s*국채|단기채"), "단기채"),
    (re.compile(r"달러\s*인덱스|dxy\b", re.I), "달러인덱스"),
    (re.compile(r"원\s*/\s*달러|원달러|usdkrw", re.I), "원달러"),
    (re.compile(r"엔\s*/\s*달러|엔달러|usdjpy", re.I), "엔달러"),
    (re.compile(r"미국채|미\s*국채|ust\b", re.I), "미국채"),
    (re.compile(r"국고채|ktb\b", re.I), "국고채"),
    (re.compile(r"건설\s*중단|공사\s*중단|공사\s*지연"), "공사중단"),
    (re.compile(r"자금\s*조달|자금난|돈줄"), "자금조달"),
    (re.compile(r"nscale|엔스케일", re.I), "엔스케일"),
    (re.compile(r"근원\s*물가|근원\s*cpi|코어\s*cpi", re.I), "근원물가"),
    (re.compile(r"2027년|내년"), "내년"),
    (re.compile(r"금리\s*인상"), "금리인상"),
    (re.compile(r"금리\s*인하"), "금리인하"),
    (re.compile(r"유가|wti|브렌트유", re.I), "국제유가"),
    (re.compile(r"국방수권법|ndaa", re.I), "ndaa"),
    (re.compile(r"자본\s*규제|자본\s*요건"), "자본규제"),
    (re.compile(r"바젤\s*iii|바젤\s*3|basel", re.I), "바젤3"),
    (re.compile(r"대형\s*은행"), "대형은행"),
    (re.compile(r"장단기\s*금리차|장단기\s*커브"), "장단기커브"),
    (re.compile(r"실적\s*호조|어닝\s*서프라이즈|호실적"), "호실적"),
    (re.compile(r"셧다운\s*방지|셧다운\s*회피"), "셧다운회피"),
    (re.compile(r"21개월\s*만에|21개월래"), "21개월"),
]

CENTRAL_BANK_L2_RE = re.compile(r"연준|fomc|통화정책|금통위|boj|ecb|점도표|기준금리", re.I)


def load_watchlist() -> dict[str, Any]:
    if WATCHLIST_PATH.exists():
        try:
            return json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print("[경고] watchlist.json 파싱 실패. 기본 빈 목록을 사용합니다.", flush=True)
    return {"assets": []}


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


def canonicalize_l1_l2(
    l1_id: str,
    l2_label: str,
    title: str,
    seed_label_map: dict[str, str],
) -> tuple[str, str, str, str]:
    """
    잘못 배치된 L1(예: macro 안에 들어간 FOMC)을 바로잡고,
    파편화된 L2 중분류명을 표준 중분류로 통합합니다.
    """
    if l1_id == RNR_L1_ID:
        clean_l2 = (l2_label or "주간 정리").strip()
        return l1_id, "R&R", slugify(f"rnr-{clean_l2}"), clean_l2

    if l1_id in LEGACY_L1_REMAP and l1_id not in seed_label_map:
        l1_id, _ = LEGACY_L1_REMAP[l1_id]

    # macro 안에 들어간 연준/FOMC/통화정책 항목은 central-bank로 재정렬
    if l1_id == "macro" and CENTRAL_BANK_L2_RE.search(l2_label or ""):
        l1_id = "central-bank"

    if l1_id not in seed_label_map:
        l1_id = "equity-sector" if "equity-sector" in seed_label_map else next(iter(seed_label_map), "macro")

    l1_label = seed_label_map.get(l1_id, l1_id)
    probe = f"{l2_label or ''} {title or ''}"

    for pat, cid, clabel in CANONICAL_L2_RULES.get(l1_id, []):
        if pat.search(probe):
            return l1_id, l1_label, cid, clabel

    def_id, def_lbl = CANONICAL_L2_DEFAULTS.get(l1_id, (slugify(l2_label or "general"), l2_label or "일반"))
    return l1_id, l1_label, def_id, def_lbl


# ===== 중복 탐지 및 스마트 병합 유틸리티 =====
def _apply_synonyms(text: str) -> str:
    s = (text or "").lower()
    for pat, repl in DEDUP_SYNONYMS:
        s = pat.sub(repl, s)
    return s


def _norm_text(text: str) -> str:
    s = _apply_synonyms(text)
    s = re.sub(r"[^가-힣a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _content_tokens(text: str) -> set[str]:
    cleaned: set[str] = set()
    for w in re.findall(r"[가-힣a-z0-9]{2,}", _apply_synonyms(text)):
        if len(w) >= 3:
            w = re.sub(r"(에서|으로|에게|까지|부터|에도|에는|은|는|이|가|을|를|의|와|과|도|로|서)$", "", w)
        if len(w) >= 2 and w not in DEDUP_STOPWORDS:
            cleaned.add(w)
    return cleaned


def _char_bigrams(norm_str: str) -> set[str]:
    compact = re.sub(r"\s+", "", norm_str)
    if len(compact) < 2:
        return set()
    return {compact[i : i + 2] for i in range(len(compact) - 1)}


def _dice(a: set[str], b: set[str]) -> float:
    return (2.0 * len(a & b) / (len(a) + len(b))) if (a and b) else 0.0


def _overlap_coeff(a: set[str], b: set[str]) -> float:
    return (len(a & b) / min(len(a), len(b))) if (a and b) else 0.0


def _parse_ordinal(date_str: str) -> int | None:
    try:
        return datetime.strptime(date_str[:10], "%Y-%m-%d").toordinal()
    except Exception:
        return None


def _featurize_item(item: dict[str, Any], l1_id: str) -> dict[str, Any]:
    nt = _norm_text(item.get("title", ""))
    return {
        "l1": l1_id,
        "ord": _parse_ordinal(item.get("date", "")),
        "nt": nt,
        "tt": _content_tokens(item.get("title", "")),
        "tb": _char_bigrams(nt),
        "st": _content_tokens(f"{item.get('title', '')} {item.get('summary', '')}"),
        "links": {s.get("link") for s in (item.get("sources") or []) if isinstance(s, dict) and s.get("link")},
    }


def _is_duplicate_pair(fa: dict[str, Any], fb: dict[str, Any], conservative: bool = False) -> tuple[bool, float]:
    if fa["ord"] and fb["ord"] and abs(fa["ord"] - fb["ord"]) > 3:
        return False, 0.0
    if fa["nt"] and fa["nt"] == fb["nt"]:
        return True, 1.0

    ta, tb = fa["tt"], fb["tt"]
    common_t = len(ta & tb)
    t_dice = _dice(fa["tb"], fb["tb"])
    t_jac = (common_t / len(ta | tb)) if (ta | tb) else 0.0
    t_ov = _overlap_coeff(ta, tb)

    sa, sb = fa["st"], fb["st"]
    s_jac = (len(sa & sb) / len(sa | sb)) if (sa | sb) else 0.0
    shared_link = bool(fa["links"] & fb["links"])
    same_l1 = fa["l1"] == fb["l1"]

    if conservative:
        if t_dice >= 0.68 and common_t >= 2:
            return True, t_dice
        if t_jac >= 0.58 and common_t >= 3:
            return True, t_jac
        return False, 0.0

    if t_dice >= 0.50 and common_t >= 2:
        return True, t_dice
    if same_l1 and t_dice >= 0.45 and common_t >= 2 and s_jac >= 0.18:
        return True, t_dice
    if t_jac >= 0.42 and common_t >= 2:
        return True, t_jac
    if t_ov >= 0.65 and common_t >= 2 and (t_dice >= 0.36 or s_jac >= 0.24):
        return True, (t_ov + max(t_dice, s_jac)) / 2.0
    if s_jac >= 0.35 and (t_dice >= 0.30 or common_t >= 2):
        return True, s_jac
    if shared_link and (t_dice >= 0.30 or s_jac >= 0.24):
        return True, 0.85
    return False, 0.0


def _merge_item_into(survivor: dict[str, Any], dup: dict[str, Any]) -> None:
    """중복 항목(dup)의 출처·불릿·태그·자산·메타 정보를 대표 항목(survivor)에 병합합니다."""
    # 1) 출처 병합 (중복 방 제거)
    seen_rooms = {
        (str(s.get("room_id") or ""), str(s.get("room_name") or ""))
        for s in (survivor.get("sources") or [])
        if isinstance(s, dict)
    }
    for s in dup.get("sources") or []:
        if not isinstance(s, dict):
            continue
        key = (str(s.get("room_id") or ""), str(s.get("room_name") or ""))
        if key not in seen_rooms:
            survivor.setdefault("sources", []).append(s)
            seen_rooms.add(key)

    # 2) 불릿 병합 (내용 중복 불릿 제외, 최대 7개)
    existing_bullets = list(survivor.get("bullets") or [])
    existing_b_toks = [_content_tokens(b) for b in existing_bullets]
    for b in dup.get("bullets") or []:
        if len(existing_bullets) >= 7:
            break
        bt = _content_tokens(b)
        if any(_dice(bt, ebt) >= 0.55 for ebt in existing_b_toks if ebt):
            continue
        existing_bullets.append(b)
        existing_b_toks.append(bt)
    survivor["bullets"] = existing_bullets

    # 3) 태그·자산 병합
    survivor["assets"] = list(dict.fromkeys((survivor.get("assets") or []) + (dup.get("assets") or [])))
    survivor["tags"] = list(dict.fromkeys((survivor.get("tags") or []) + (dup.get("tags") or [])))[:8]

    # 4) 더 높은 티어·중요도·최신 날짜·Delta/Media 플래그 유지
    if TIER_PRIORITY.get(dup.get("tier", "tier3"), 4) < TIER_PRIORITY.get(survivor.get("tier", "tier3"), 4):
        survivor["tier"] = dup["tier"]
    if IMPORTANCE_PRIORITY.get(dup.get("importance", "medium"), 1) < IMPORTANCE_PRIORITY.get(survivor.get("importance", "medium"), 1):
        survivor["importance"] = dup["importance"]
    if (dup.get("date") or "") > (survivor.get("date") or ""):
        survivor["date"] = dup["date"]
    if dup.get("is_new"):
        survivor["is_new"] = True
    if dup.get("has_media"):
        survivor["has_media"] = True
    if dup.get("is_delta"):
        survivor["is_delta"] = True
        if not survivor.get("delta_note") and dup.get("delta_note"):
            survivor["delta_note"] = dup["delta_note"]
    if survivor.get("stance", "neutral") == "neutral" and dup.get("stance", "neutral") != "neutral":
        survivor["stance"] = dup["stance"]


def deduplicate_records(
    records: list[dict[str, Any]],
    conservative: bool = False,
) -> tuple[list[dict[str, Any]], int]:
    """
    레코드 리스트(각 원소는 {'l1_id', 'l1_label', 'l2_id', 'l2_label', 'item'})에서
    중복을 탐지해 우선순위가 높은 대표 항목으로 병합합니다.
    """
    ranked = sorted(
        records,
        key=lambda r: (
            TIER_PRIORITY.get(r["item"].get("tier", "tier3"), 4),
            0 if r["item"].get("has_media") else 1,
            -len(r["item"].get("sources") or []),
            -len(r["item"].get("bullets") or []),
            -len(r["item"].get("summary") or ""),
            -(_parse_ordinal(r["item"].get("date", "")) or 0),
        ),
    )

    kept_recs: list[dict[str, Any]] = []
    kept_feats: list[dict[str, Any]] = []
    merged_count = 0

    for rec in ranked:
        feat = _featurize_item(rec["item"], rec["l1_id"])
        best_idx = None
        best_score = 0.0
        for idx, kf in enumerate(kept_feats):
            is_dup, sc = _is_duplicate_pair(kf, feat, conservative=conservative)
            if is_dup and sc > best_score:
                best_score = sc
                best_idx = idx

        if best_idx is not None:
            _merge_item_into(kept_recs[best_idx]["item"], rec["item"])
            # 병합 후 새 링크/정보 반영
            kept_feats[best_idx]["links"] |= feat["links"]
            merged_count += 1
        else:
            kept_recs.append(rec)
            kept_feats.append(feat)

    return kept_recs, merged_count


def match_watchlist_assets(text: str, watchlist: dict[str, Any]) -> list[str]:
    lower = (text or "").lower()
    matched: list[str] = []
    for asset in watchlist.get("assets", []):
        aid = asset.get("id", "")
        if not aid:
            continue
        aliases = asset.get("aliases", [])
        if any(str(a).lower() in lower for a in aliases if a):
            matched.append(aid)
    return matched


def infer_tier_from_sources(
    sources: list[dict[str, Any]],
    room_tier_map: dict[str, str],
    config: dict[str, Any],
) -> str:
    tiers_cfg = config.get("tiers", {})
    t05_ids = {str(x) for x in tiers_cfg.get("tier05_ids", [])}
    t1_ids = {str(x) for x in tiers_cfg.get("tier1_ids", [])}
    t2_ids = {str(x) for x in tiers_cfg.get("tier2_ids", [])}
    t05_pats = [p.lower() for p in tiers_cfg.get("tier05_name_patterns", []) if p]
    t1_pats = [p.lower() for p in tiers_cfg.get("tier1_name_patterns", []) if p]
    t2_pats = [p.lower() for p in tiers_cfg.get("tier2_name_patterns", []) if p]

    best = "tier3"
    for s in sources:
        rid = str(s.get("room_id") or "")
        rname = str(s.get("room_name") or "").lower()
        if rid in t05_ids or any(p in rname for p in t05_pats):
            t = "tier05"
            s["tier"] = "tier05"
        else:
            t = room_tier_map.get(rid) or s.get("tier")
            if not t:
                if rid in t1_ids or any(p in rname for p in t1_pats):
                    t = "tier1"
                elif rid in t2_ids or any(p in rname for p in t2_pats):
                    t = "tier2"
                else:
                    t = "tier3"
            s["tier"] = t
        if TIER_PRIORITY.get(t, 4) < TIER_PRIORITY.get(best, 4):
            best = t
    return best


def extract_taxonomy_summary(seed_categories: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for seed in seed_categories:
        sid = seed["id"]
        if sid == RNR_L1_ID:
            continue
        l2_choices = [lbl for _, _, lbl in CANONICAL_L2_RULES.get(sid, [])]
        def_lbl = CANONICAL_L2_DEFAULTS.get(sid, ("", ""))[1]
        if def_lbl and def_lbl not in l2_choices:
            l2_choices.append(def_lbl)
        lines.append(f"- {seed['label']} ({sid}): {', '.join(l2_choices)}")
    return "\n".join(lines)


def extract_recent_titles_hint(existing_tree: list[dict[str, Any]], max_titles: int = 55) -> str:
    cutoff = (datetime.now(KST) - timedelta(days=3)).strftime("%Y-%m-%d")
    titles: list[tuple[str, str]] = []
    for l1 in existing_tree:
        if l1.get("id") == RNR_L1_ID:
            continue
        for l2 in l1.get("children", []):
            for it in l2.get("items", []):
                d = str(it.get("date") or "")
                if d >= cutoff and it.get("title"):
                    titles.append((d, str(it["title"]).strip()))
    titles.sort(reverse=True)
    seen: set[str] = set()
    out: list[str] = []
    for d, t in titles:
        if t in seen:
            continue
        seen.add(t)
        out.append(f"- [{d}] {t}")
        if len(out) >= max_titles:
            break
    return "\n".join(out)


def build_batches(rooms: list[dict[str, Any]], max_chars: int = MAX_BATCH_CHARS) -> list[list[dict[str, Any]]]:
    batches: list[list[dict[str, Any]]] = []
    current_batch: list[dict[str, Any]] = []
    current_size = 0

    for room in rooms:
        header = f"=== 방 이름: {room['name']} (유형: {room['type']}, 티어: {room.get('tier', 'tier3')}, ID: {room['id']}) ===\n"
        chunk_msgs: list[dict[str, Any]] = []
        chunk_size = len(header)

        for msg in room["messages"]:
            entry_len = len(msg["text"]) + 70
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
        tier_label = room.get("tier", "tier3").upper()
        parts.append(f"### 방: {room['name']} | 티어: {tier_label} | 유형: {room['type']} | ID: {room['id']}")
        for m in room["messages"]:
            link_part = f" | 링크: {m['link']}" if m.get("link") else ""
            media_part = f" | 첨부:{m['media_kind'].upper()}" if m.get("media_kind") else ""
            parts.append(f"[{m['date']} #{m['id']}{media_part}{link_part}]\n{m['text']}")
        parts.append("")
    return "\n".join(parts)


def parse_json_response(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return json.loads(text)


def format_watchlist_hint(watchlist: dict[str, Any]) -> str:
    return ", ".join(
        f"{a['id']}({a['label']})" for a in watchlist.get("assets", []) if a.get("id")
    )


def call_gemini_extract(
    client: genai.Client,
    model_name: str,
    taxonomy_text: str,
    watchlist_hint: str,
    batch_text: str,
    tier_mode: str = "tier2",
    recent_titles_hint: str = "",
) -> list[dict[str, Any]]:
    if tier_mode == "tier05":
        role_note = (
            "이 배치는 **Tier 0.5 사용자가 최우선으로 신뢰하는 핵심 매크로·시장 오피니언 리더 방**의 메시지(PDF·차트 분석 포함)입니다. "
            "단순 뉴스 요약보다 저자 특유의 독창적 프레임워크, 내러티브 변화, 시장 컨센서스 대비 차별화된 시각, 리스크 시나리오, 금리·FX·자산배분 함의를 **누락 없이 깊이 있게** 추출하세요."
        )
    elif tier_mode == "tier1":
        role_note = (
            "이 배치는 **Tier 1 핵심 채권·금리·FX·매크로 애널리스트 방**의 메시지(PDF 리포트·차트 분석 포함)입니다. "
            "하우스별 뷰, 금리/환율 타겟 레인지, 커브 방향, 국채 수급, 정책 경로 판단을 **정밀하게** 추출하세요."
        )
    elif tier_mode == "tier3":
        role_note = (
            "이 배치는 **Tier 3 일반 시황/주식 방** 중 매크로·금리·FX 키워드가 감지된 메시지입니다. "
            "이미 알려진 뉴스의 단순 반복 전달은 제외하고, 새로운 수치·특이 수급·중요 시장 반응만 간결하게 압축하세요."
        )
    else:
        role_note = (
            "이 배치는 **Tier 2 글로벌 매크로·외신·투자전략 방**입니다. 금리·FX·중앙은행·거시지표·크로스에셋 관점의 가치 있는 인사이트를 정리하세요."
        )

    dedup_block = (
        f"\n[이미 등록된 최근 3일 이슈 — 중복 생성 방지]\n"
        f"아래 목록과 사실상 같은 뉴스의 단순 재인용은 새 항목으로 만들지 마세요. "
        f"(단, 기존과 다른 새로운 수치·하우스 타겟 콜·반대 시각이 있을 때만 추출)\n{recent_titles_hint}\n"
        if recent_titles_hint
        else ""
    )

    prompt = f"""당신은 매크로 · 금리(채권) · FX(외환) 전문 FICC 리서치 애널리스트입니다.
{role_note}

[공통 규칙]
1. 단순 인사, 잡담, 광고, 중복 스팸은 제외하세요.
2. **배치 안에서 여러 방이 같은 사건/지표를 언급했다면 반드시 1개 항목으로 통합**하고 `sources` 배열에 출처 방을 모두 넣으세요.
3. 반드시 아래 [표준 트리 분류]의 `l1_id`와 `l2_label`을 그대로 사용하세요. 새로운 중분류를 임의로 만들지 마세요.
4. FICC 방향성(`stance`)을 정확히 태깅하세요:
   - `"dovish_rates_down"`, `"hawkish_rates_up"`, `"steepener"`, `"flattener"`, `"usd_bull"`, `"usd_bear"`, `"neutral"`
5. `assets`에는 관련된 Watchlist ID를 모두 넣으세요: [{watchlist_hint}]
6. `is_delta`: 기존 컨센서스 대비 **새로운 팩트·가이던스 수정·타겟 변경·분위기 반전**이 있으면 `true`, `delta_note`에 한 줄 기재.
7. `[PDF 리포트 분석]` 또는 `[첨부 차트/이미지 분석]`이 포함된 경우 핵심 수치·레인지·콜을 반드시 보존하세요.

[표준 트리 분류]
{taxonomy_text}
{dedup_block}
[출력 JSON 스키마]
반드시 아래 JSON 형식만 반환하세요:
{{
  "items": [
    {{
      "l1_id": "central-bank | rates | fx | macro | cross-asset | equity-sector",
      "l1_label": "L1 대분류 한글명",
      "l2_id": "영문/한글 슬러그",
      "l2_label": "표준 L2 중분류명",
      "title": "핵심 제목 (38자 내외)",
      "summary": "2~3문장 핵심 요약",
      "bullets": ["핵심 수치/논거/시사점 1", "핵심 수치/논거/시사점 2"],
      "importance": "high | medium | low",
      "stance": "dovish_rates_down | hawkish_rates_up | steepener | flattener | usd_bull | usd_bear | neutral",
      "assets": ["ust-10y", "usdkrw"],
      "is_delta": false,
      "delta_note": "",
      "tags": ["태그1", "태그2", "태그3"],
      "date": "YYYY-MM-DD",
      "sources": [
        {{
          "room_id": "방 ID 문자열",
          "room_name": "방 이름",
          "room_type": "channel | group | user",
          "excerpt": "원문 핵심 발췌 (180자 이내)",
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
            retry_m = RETRY_SEC_RE.search(err_msg)
            if retry_m:
                wait_sec = min(int(float(retry_m.group(1))) + 3, 65)
            else:
                wait_sec = (22 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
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
    watchlist_hint: str,
) -> list[dict[str, Any]]:
    room_name = rnr_room["name"]
    room_id = rnr_room["id"]
    room_type = rnr_room["type"]

    chunk_text = format_batch_for_prompt(
        [{"id": room_id, "name": room_name, "type": room_type, "tier": "tier0", "messages": chunk_messages}]
    )
    existing_l2_hint = (
        ", ".join(existing_l2_labels)
        if existing_l2_labels
        else "매크로·통화정책, 금리·채권, 외환·FX, 섹터·종목, 리포트·차트, 기타 메모"
    )

    prompt = f"""당신은 매크로 · 금리 · FX 전문 리서치 애널리스트입니다.
아래는 사용자가 매주 빠짐없이 확인하는 핵심 주간 채널 **'{room_name}' (R&R)**의 메시지 목록입니다.

[핵심 규칙 - 누락 금지]
1. **임의로 몇 개만 고르거나 내용을 생략하지 마세요.** 단순 공지/인사만 빼고, **실질적 정보가 담긴 모든 메시지·PDF 리포트 분석·차트 분석·코멘트를 빠짐없이** 항목으로 정리하세요.
2. 하나의 글이 연속 메시지로 나뉜 경우에만 하나로 묶고, 서로 다른 주제·종목·이슈는 각각 별도 항목으로 만드세요.
3. 모든 항목의 `l1_id`는 반드시 `"rnr"`, `l1_label`은 반드시 `"R&R"`로 설정하세요.
4. `l2_label`은 간결한 한국어 중분류로 지정하고 가능하면 기존 중분류({existing_l2_hint})를 일관되게 재사용하세요.
5. `stance` (`dovish_rates_down`, `hawkish_rates_up`, `steepener`, `flattener`, `usd_bull`, `usd_bear`, `neutral`)와 `assets` ([{watchlist_hint}])를 함께 태깅하세요.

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
      "stance": "neutral",
      "assets": [],
      "is_delta": false,
      "delta_note": "",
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
            retry_m = RETRY_SEC_RE.search(err_msg)
            if retry_m:
                wait_sec = min(int(float(retry_m.group(1))) + 3, 65)
            else:
                wait_sec = (22 * (attempt + 1)) if is_rate_limit else (4 * (attempt + 1))
            print(f"[경고] R&R Gemini 호출 실패 (시도 {attempt + 1}/4, {wait_sec}초 대기): {exc}", flush=True)
            if attempt < 3:
                time.sleep(wait_sec)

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
                "stance": "neutral",
                "assets": [],
                "is_delta": False,
                "delta_note": "",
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

    sorted_brief_items = sorted(
        [it for it in new_items if it.get("title")],
        key=lambda x: (TIER_PRIORITY.get(x.get("tier", "tier3"), 4), -(1 if x.get("is_delta") else 0)),
    )
    compact = [
        {
            "tier": it.get("tier", "tier3"),
            "category": f"{it.get('l1_label', '기타')} > {it.get('l2_label', '일반')}",
            "importance": it.get("importance", "medium"),
            "stance": it.get("stance", "neutral"),
            "is_delta": bool(it.get("is_delta", False)),
            "title": it.get("title", ""),
            "summary": it.get("summary", ""),
            "rooms": [s.get("room_name", "") for s in (it.get("sources") or []) if isinstance(s, dict)],
        }
        for it in sorted_brief_items[:45]
    ]
    if not compact:
        return []

    prompt = f"""아래는 방금 수집·정리된 시장 인사이트 목록입니다.
사용자의 메인 관심사는 **매크로 · 금리(채권) · FX(외환)**입니다.
Tier 0(R&R), Tier 0.5(핵심 오피니언), Tier 1(핵심 채권·매크로 하우스) 채널을 최우선으로 반영해 **오늘의 FICC 핵심 브리핑 4~5줄**을 작성하세요.
각 줄은 한 문장으로 간결하게 핵심 수치·방향성·뷰 변화(Delta)를 담아주세요.

반드시 JSON 형식으로만 반환:
{{"brief": ["문장 1", "문장 2", "문장 3", "문장 4"]}}

[신규 인사이트]
{json.dumps(compact, ensure_ascii=False)}
"""
    try:
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.25,
            ),
        )
        parsed = parse_json_response(response.text)
        brief = parsed.get("brief", [])
        if isinstance(brief, list):
            return [str(x).strip() for x in brief if str(x).strip()][:5]
    except Exception as exc:
        print(f"[경고] Daily Brief 생성 실패 (자동 폴백 사용): {exc}", flush=True)

    ranked = sorted(new_items, key=lambda x: IMPORTANCE_PRIORITY.get(x.get("importance", "medium"), 1))
    return [f"[{x.get('l2_label', '일반')}] {x.get('title', '')}" for x in ranked[:4] if x.get("title")]


def make_item_id(l1_id: str, l2_id: str, date_str: str, title: str) -> str:
    raw = f"{l1_id}|{l2_id}|{date_str}|{title.strip().lower()}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]
    return f"it-{date_str.replace('-', '')}-{digest}"


def _normalize_item_fields(
    raw: dict[str, Any],
    l1_id: str,
    l2_id: str,
    now_iso: str,
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
    default_source: dict[str, Any] | None = None,
    forced_tier: str | None = None,
) -> dict[str, Any] | None:
    title = str(raw.get("title") or "").strip()
    summary = str(raw.get("summary") or "").strip()
    if not title or not summary:
        return None

    date_str = str(raw.get("date") or datetime.now(KST).strftime("%Y-%m-%d"))[:10]
    item_id = make_item_id(l1_id, l2_id, date_str, title)

    importance = str(raw.get("importance") or "medium").lower()
    if importance not in {"high", "medium", "low"}:
        importance = "medium"

    stance = str(raw.get("stance") or "neutral").lower().strip()
    if stance not in VALID_STANCES:
        stance = "neutral"

    bullets = [str(b).strip() for b in (raw.get("bullets") or []) if str(b).strip()][:8]
    tags = [str(t).strip().lstrip("#") for t in (raw.get("tags") or []) if str(t).strip()][:8]

    sources_clean = []
    for s in raw.get("sources") or []:
        if not isinstance(s, dict):
            continue
        r_name = str(s.get("room_name") or (default_source or {}).get("room_name") or "").strip()
        if not r_name:
            continue
        r_id = str(s.get("room_id") or (default_source or {}).get("room_id") or "")
        r_tier = forced_tier or s.get("tier") or room_tier_map.get(r_id) or "tier3"
        sources_clean.append(
            {
                "room_id": r_id,
                "room_name": r_name,
                "room_type": str(s.get("room_type") or (default_source or {}).get("room_type") or "channel"),
                "tier": r_tier,
                "excerpt": str(s.get("excerpt") or "").strip()[:240],
                "link": s.get("link") or None,
            }
        )
    if not sources_clean and default_source:
        sources_clean.append(dict(default_source))

    tier = forced_tier or infer_tier_from_sources(sources_clean, room_tier_map, config)

    valid_asset_ids = {a["id"] for a in watchlist.get("assets", []) if a.get("id")}
    llm_assets = [str(a).strip() for a in (raw.get("assets") or []) if str(a).strip() in valid_asset_ids]
    full_text = " ".join([title, summary, " ".join(bullets), " ".join(tags)])
    alias_assets = match_watchlist_assets(full_text, watchlist)
    merged_assets = list(dict.fromkeys(llm_assets + alias_assets))

    is_delta = bool(raw.get("is_delta", False))
    delta_note = str(raw.get("delta_note") or "").strip()[:180]
    has_pdf = "[PDF" in full_text or any("[PDF" in (s.get("excerpt") or "") for s in sources_clean)
    has_chart = "[첨부 차트" in full_text or any("[첨부 차트" in (s.get("excerpt") or "") for s in sources_clean)
    has_media = has_pdf or has_chart

    if has_pdf and "PDF리포트" not in tags and len(tags) < 8:
        tags.append("PDF리포트")
    if has_chart and "차트분석" not in tags and len(tags) < 8:
        tags.append("차트분석")

    asset_label_map = {a["id"]: a["label"] for a in watchlist.get("assets", []) if a.get("id")}
    for aid in merged_assets[:3]:
        lbl = asset_label_map.get(aid)
        if lbl and lbl not in tags and len(tags) < 8:
            tags.append(lbl)

    return {
        "id": item_id,
        "title": title,
        "summary": summary,
        "bullets": bullets,
        "importance": importance,
        "tier": tier,
        "stance": stance,
        "assets": merged_assets,
        "is_delta": is_delta,
        "delta_note": delta_note,
        "has_media": has_media,
        "tags": tags,
        "date": date_str,
        "added_at": now_iso,
        "is_new": True,
        "sources": sources_clean,
    }


def build_rnr_l1_node(
    rnr_room: dict[str, Any],
    rnr_raw_items: list[dict[str, Any]],
    prev_rnr_item_ids: set[str],
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
) -> tuple[dict[str, Any], int]:
    now_iso = datetime.now(KST).isoformat()
    l1_label = format_rnr_l1_label(rnr_room["name"])

    default_src = {
        "room_id": rnr_room["id"],
        "room_name": rnr_room["name"],
        "room_type": rnr_room["type"],
        "tier": "tier0",
        "excerpt": "",
        "link": None,
    }

    rnr_records: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for raw in rnr_raw_items:
        l2_label = str(raw.get("l2_label") or "주간 정리").strip()
        l2_id = slugify(str(raw.get("l2_id") or f"rnr-{l2_label}"))
        item_obj = _normalize_item_fields(
            raw=raw,
            l1_id=RNR_L1_ID,
            l2_id=l2_id,
            now_iso=now_iso,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
            default_source=default_src,
            forced_tier="tier0",
        )
        if not item_obj or item_obj["id"] in seen_ids:
            continue
        seen_ids.add(item_obj["id"])
        item_obj["is_new"] = item_obj["id"] not in prev_rnr_item_ids
        rnr_records.append(
            {
                "l1_id": RNR_L1_ID,
                "l1_label": l1_label,
                "l2_id": l2_id,
                "l2_label": l2_label,
                "item": item_obj,
            }
        )

    # R&R 내부 보수적 중복 제거 (R&R 내용 누락 방지)
    deduped_rnr, _ = deduplicate_records(rnr_records, conservative=True)

    l1_node: dict[str, Any] = {"id": RNR_L1_ID, "label": l1_label, "children": []}
    new_count = 0
    for rec in deduped_rnr:
        item_obj = rec["item"]
        if item_obj.get("is_new"):
            new_count += 1
        l2_node = next(
            (c for c in l1_node["children"] if c["id"] == rec["l2_id"] or c["label"] == rec["l2_label"]),
            None,
        )
        if l2_node is None:
            l2_node = {"id": rec["l2_id"], "label": rec["l2_label"], "items": []}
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
    room_tier_map: dict[str, str],
    config: dict[str, Any],
    watchlist: dict[str, Any],
    rnr_node: dict[str, Any] | None = None,
    rnr_room_id: str | None = None,
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    seed_label_map = {s["id"]: s["label"] for s in seed_categories}
    general_records: list[dict[str, Any]] = []
    preserved_rnr_node: dict[str, Any] | None = None
    existing_item_ids: set[str] = set()

    # 1) 기존 트리 항목을 표준 L1/L2로 정규화하며 수집
    for l1 in existing_tree:
        if l1["id"] == RNR_L1_ID:
            if rnr_node is None:
                preserved_rnr_node = l1
                for l2 in preserved_rnr_node.get("children", []):
                    for it in l2.get("items", []):
                        it["is_new"] = False
            continue

        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                if rnr_node is not None and rnr_room_id:
                    srcs = item.get("sources") or []
                    if srcs and all(str(s.get("room_id")) == str(rnr_room_id) for s in srcs):
                        continue
                item_copy = dict(item)
                item_copy["is_new"] = False
                if item_copy.get("tier") != "tier0" and (item_copy.get("sources") or []):
                    item_copy["sources"] = [dict(s) for s in (item_copy.get("sources") or []) if isinstance(s, dict)]
                    item_copy["tier"] = infer_tier_from_sources(
                        item_copy["sources"], room_tier_map, config
                    )
                elif not item_copy.get("tier"):
                    item_copy["tier"] = "tier3"
                if "assets" not in item_copy:
                    txt = " ".join(
                        [
                            item_copy.get("title", ""),
                            item_copy.get("summary", ""),
                            " ".join(item_copy.get("bullets") or []),
                            " ".join(item_copy.get("tags") or []),
                        ]
                    )
                    item_copy["assets"] = match_watchlist_assets(txt, watchlist)
                item_copy.setdefault("stance", "neutral")
                item_copy.setdefault("is_delta", False)
                item_copy.setdefault("delta_note", "")

                c_l1_id, c_l1_lbl, c_l2_id, c_l2_lbl = canonicalize_l1_l2(
                    l1["id"], l2["label"], item_copy.get("title", ""), seed_label_map
                )
                general_records.append(
                    {
                        "l1_id": c_l1_id,
                        "l1_label": c_l1_lbl,
                        "l2_id": c_l2_id,
                        "l2_label": c_l2_lbl,
                        "item": item_copy,
                    }
                )
                existing_item_ids.add(item_copy["id"])

    # 2) 신규 추출 항목 정규화 및 추가
    now_iso = datetime.now(KST).isoformat()
    added_records: list[dict[str, Any]] = []

    for raw in new_items:
        raw_l1_id = slugify(str(raw.get("l1_id") or "equity-sector"))
        if raw_l1_id == RNR_L1_ID:
            raw_l1_id = "macro"
        c_l1_id, c_l1_lbl, c_l2_id, c_l2_lbl = canonicalize_l1_l2(
            raw_l1_id, str(raw.get("l2_label") or ""), str(raw.get("title") or ""), seed_label_map
        )
        item_obj = _normalize_item_fields(
            raw=raw,
            l1_id=c_l1_id,
            l2_id=c_l2_id,
            now_iso=now_iso,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        if not item_obj or item_obj["id"] in existing_item_ids:
            continue
        existing_item_ids.add(item_obj["id"])
        general_records.append(
            {
                "l1_id": c_l1_id,
                "l1_label": c_l1_lbl,
                "l2_id": c_l2_id,
                "l2_label": c_l2_lbl,
                "item": item_obj,
            }
        )
        added_records.append({**item_obj, "l1_id": c_l1_id, "l1_label": c_l1_lbl, "l2_label": c_l2_lbl})

    # 3) 전체 일반 항목(기존+신규) 통합 중복 제거 & 다중 출처 병합
    before_cnt = len(general_records)
    deduped_general, merged_dups = deduplicate_records(general_records, conservative=False)
    if merged_dups > 0:
        print(
            f"[중복 정리] 일반 항목 {before_cnt}건 -> {len(deduped_general)}건 (중복 {merged_dups}건 출처·불릿 통합)",
            flush=True,
        )

    # 4) 트리 재조립
    l1_map: dict[str, dict[str, Any]] = {}
    new_general_count = 0
    for rec in deduped_general:
        item_obj = rec["item"]
        if item_obj.get("is_new"):
            new_general_count += 1
        l1_node = l1_map.setdefault(
            rec["l1_id"],
            {"id": rec["l1_id"], "label": rec["l1_label"], "children": []},
        )
        l2_node = next(
            (c for c in l1_node["children"] if c["id"] == rec["l2_id"] or c["label"] == rec["l2_label"]),
            None,
        )
        if l2_node is None:
            l2_node = {"id": rec["l2_id"], "label": rec["l2_label"], "items": []}
            l1_node["children"].append(l2_node)
        l2_node["items"].append(item_obj)

    active_rnr = rnr_node if (rnr_node is not None and rnr_node.get("children")) else preserved_rnr_node
    if active_rnr is not None and active_rnr.get("children"):
        l1_map[RNR_L1_ID] = active_rnr
        if rnr_node is not None:
            for l2 in rnr_node["children"]:
                for it in l2["items"]:
                    if it.get("is_new"):
                        added_records.append(
                            {**it, "l1_id": RNR_L1_ID, "l1_label": rnr_node["label"], "l2_label": l2["label"]}
                        )

    seed_order = {RNR_L1_ID: -1}
    for idx, s in enumerate(seed_categories):
        seed_order[s["id"]] = idx

    merged_tree = sorted(
        l1_map.values(),
        key=lambda n: (seed_order.get(n["id"], 999), n["label"]),
    )

    for l1 in merged_tree:
        for l2 in l1["children"]:
            l2["items"].sort(
                key=lambda x: (
                    x.get("date", ""),
                    -TIER_PRIORITY.get(x.get("tier", "tier3"), 4),
                    len(x.get("sources") or []),
                    x.get("added_at", ""),
                ),
                reverse=True,
            )
        l1["children"].sort(key=lambda c: len(c["items"]), reverse=True)

    return merged_tree, new_general_count, added_records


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
            "tier": d.get("tier", "tier3"),
            "item_count": 0,
            "new_count": 0,
        }

    total_items = 0
    high_items = 0
    tier1_items = 0
    delta_items = 0
    total_l2 = 0

    for l1 in tree:
        total_l2 += len(l1.get("children", []))
        for l2 in l1.get("children", []):
            for item in l2.get("items", []):
                total_items += 1
                if item.get("importance") == "high":
                    high_items += 1
                if item.get("tier") in {"tier0", "tier05", "tier1"}:
                    tier1_items += 1
                if item.get("is_delta"):
                    delta_items += 1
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
                            "tier": src.get("tier", "tier3"),
                            "item_count": 0,
                            "new_count": 0,
                        },
                    )
                    entry["item_count"] += 1
                    if item.get("is_new"):
                        entry["new_count"] += 1

    rooms_index = sorted(
        room_counts.values(),
        key=lambda r: (TIER_PRIORITY.get(r.get("tier", "tier3"), 4), -r["item_count"], r["name"]),
    )

    stats = {
        "total_categories": len(tree),
        "total_subcategories": total_l2,
        "total_items": total_items,
        "new_items": new_items_count,
        "high_items": high_items,
        "tier1_items": tier1_items,
        "delta_items": delta_items,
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

    fast_model = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    deep_model = os.environ.get("GEMINI_DEEP_MODEL", "").strip() or fast_model
    seed_categories = config.get("seed_categories", [])
    watchlist = load_watchlist()
    watchlist_hint = format_watchlist_hint(watchlist)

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
    room_tier_map = {d["id"]: d.get("tier", "tier3") for d in scanned_dialogs}

    if not rooms_with_msgs and not rnr_has_msgs:
        print("[정보] 신규 메시지는 없지만 기존 트리 중복 정리 및 L2 표준화를 수행합니다.", flush=True)
        migrated_tree, _, _ = merge_items_into_tree(
            existing_tree=existing_tree,
            new_items=[],
            seed_categories=seed_categories,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        rooms_index, stats = rebuild_rooms_index_and_stats(migrated_tree, scanned_dialogs, 0)
        return {
            "is_sample": False,
            "updated_at": prev_updated_at or now_iso,
            "last_checked_at": now_iso,
            "sync_mode": collected.get("mode", "incremental"),
            "stats": stats,
            "daily_brief": existing_brief,
            "tree": migrated_tree,
            "rooms_index": rooms_index,
        }

    client = genai.Client(api_key=api_key)
    extracted_items: list[dict[str, Any]] = []
    taxonomy_text = extract_taxonomy_summary(seed_categories)
    recent_titles_hint = extract_recent_titles_hint(existing_tree)

    for tier_key, batch_limit, use_model in (
        ("tier05", TIER1_BATCH_CHARS, deep_model),
        ("tier1", TIER1_BATCH_CHARS, deep_model),
        ("tier2", MAX_BATCH_CHARS, fast_model),
        ("tier3", MAX_BATCH_CHARS, fast_model),
    ):
        tier_rooms = [r for r in rooms_with_msgs if r.get("tier", "tier3") == tier_key]
        if not tier_rooms:
            continue
        batches = build_batches(tier_rooms, max_chars=batch_limit)
        print(
            f"[AI 분석 시작] {tier_key.upper()} | 모델={use_model} | 방={len(tier_rooms)}개 | 배치={len(batches)}개",
            flush=True,
        )
        for idx, batch in enumerate(batches, start=1):
            print(f"  - {tier_key.upper()} 배치 {idx}/{len(batches)} 처리 중...", flush=True)
            batch_text = format_batch_for_prompt(batch)
            items = call_gemini_extract(
                client=client,
                model_name=use_model,
                taxonomy_text=taxonomy_text,
                watchlist_hint=watchlist_hint,
                batch_text=batch_text,
                tier_mode=tier_key,
                recent_titles_hint=recent_titles_hint,
            )
            extracted_items.extend(items)
            # 이번 실행 내 선행 티어에서 추출된 제목도 후속 배치 중복 방지 힌트에 추가
            for it in items[:15]:
                t = str(it.get("title") or "").strip()
                if t and t not in recent_titles_hint:
                    recent_titles_hint = f"- [{it.get('date', '')}] {t}\n" + recent_titles_hint
            time.sleep(BATCH_PACE_SEC)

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
                model_name=deep_model,
                rnr_room=rnr_room,
                chunk_messages=chunk,
                existing_l2_labels=seen_rnr_l2,
                watchlist_hint=watchlist_hint,
            )
            for it in chunk_items:
                lbl = str(it.get("l2_label") or "").strip()
                if lbl and lbl not in seen_rnr_l2:
                    seen_rnr_l2.append(lbl)
            rnr_extracted.extend(chunk_items)
            time.sleep(BATCH_PACE_SEC)

        rnr_node, rnr_new_count = build_rnr_l1_node(
            rnr_room=rnr_room,
            rnr_raw_items=rnr_extracted,
            prev_rnr_item_ids=prev_rnr_ids,
            room_tier_map=room_tier_map,
            config=config,
            watchlist=watchlist,
        )
        rnr_total = sum(len(c["items"]) for c in rnr_node["children"])
        print(
            f"[R&R AI 분석 완료] '{rnr_node['label']}' 총 {rnr_total}건 (중분류 {len(rnr_node['children'])}개)",
            flush=True,
        )

    merged_tree, added_count, added_records = merge_items_into_tree(
        existing_tree=existing_tree,
        new_items=extracted_items,
        seed_categories=seed_categories,
        room_tier_map=room_tier_map,
        config=config,
        watchlist=watchlist,
        rnr_node=rnr_node,
        rnr_room_id=rnr_room["id"] if rnr_room else None,
    )

    total_new_count = added_count + rnr_new_count
    brief_source_items = added_records or extracted_items

    daily_brief = (
        call_gemini_daily_brief(client, fast_model, brief_source_items)
        if total_new_count > 0 and brief_source_items
        else existing_brief
    )
    rooms_index, stats = rebuild_rooms_index_and_stats(
        merged_tree, scanned_dialogs, total_new_count
    )

    print(
        f"[AI 분석 완료] 신규 인사이트 {total_new_count}건 추가 (누적 {stats['total_items']}건, Tier0/1={stats['tier1_items']}건)",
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
