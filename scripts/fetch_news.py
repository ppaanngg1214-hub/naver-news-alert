import html
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote_plus

import requests

KST = timezone(timedelta(hours=9))
ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config.json"
DATA_PATH = ROOT / "data" / "news.json"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    )
}


def clean_text(raw):
    text = re.sub(r"<[^>]+>", "", raw or "")
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    if text.endswith("새 창 열림"):
        text = text[: -len("새 창 열림")].strip()
    return text


def matches_rule(rule, text_lower):
    tokens = [t for t in rule.lower().split() if t]
    if not tokens:
        return False
    return all(tok in text_lower for tok in tokens)


def any_excluded(text_lower, excludes):
    """제외어 판정. 띄어쓰기 차이('kt롤스터' ↔ 'kt 롤스터')까지 같은 단어로 본다."""
    for rule in excludes:
        if matches_rule(rule, text_lower):
            return True
    compact_text = re.sub(r"\s+", "", text_lower)
    if not compact_text:
        return False
    for rule in excludes:
        tokens = [re.sub(r"\s+", "", t) for t in rule.lower().split() if t]
        if tokens and all(tok in compact_text for tok in tokens):
            return True
    return False


# 마침표·물음표·느낌표 같은 문장 종결 부호 뒤의 공백에서만 자른다.
# (소수점 "5.26%" 처럼 부호 뒤에 공백이 없는 경우는 나누지 않는다.)
SENTENCE_BOUNDARY = re.compile(r"(?<=[.!?。？！][\"'”’)\]])\s+|(?<=[.!?。？！])\s+")
# 일부 언론사가 쓰는 "표지.ㅣ본문" 형태의 구분자
SENTENCE_BOUNDARY_PIPE = re.compile(r"(?<=[.!?。？！][\"'”’)\]])\s*[ㅣ｜]\s*|(?<=[.!?。？！])\s*[ㅣ｜]\s*")
CAPTION_HINTS = ("사진=", "자료=", "제공=", "ⓒ", "그래픽=", "이미지입니다", "자료사진", "표지")
# 본문중간 사진설명을 잘라내지 않도록, 캐프션 접두 제거는 문장 앞쪽에 있을 때만 한다.
CAPTION_PREFIX_HINTS = (("이미지입니다", 100), ("사진=", 8), ("자료=", 8), ("제공=", 8), ("그래픽=", 8), ("ⓒ", 8))
QUOTE_CHARS = "\"'“”‘’"
LEAD_TAG = re.compile(r"^(?:\[(?:앵커|리포트|자막|인터뷰|영상)\]\s*)+")
BYLINE_PREFIX = re.compile(r"^.{0,40}?(?:기자|특파원|앵커)\s*[=|｜]\s*")


def strip_matching_quotes(text):
    s = (text or "").strip()
    while len(s) > 1 and s[0] in QUOTE_CHARS and s[-1] == s[0]:
        s = s[1:-1].strip()
    return s


def split_sentences(text):
    """기사 본문·검색 요약을 문장 단위로 나눈다. (한국어 기사 문장 경계 고려)"""
    t = re.sub(r"\s+", " ", text or "").strip()
    if not t:
        return []
    out = []
    for piece in SENTENCE_BOUNDARY_PIPE.split(t):
        for chunk in SENTENCE_BOUNDARY.split(piece):
            chunk = strip_matching_quotes(chunk)
            if chunk:
                out.append(chunk)
    return out


def norm_text(text):
    """문장 비교용 정규화 (공백·부호·따옴표 제거, 소문자)."""
    return re.sub(r"[\s\"'“”‘’·,.\-–—…!?]", "", text or "").lower()


def clean_sentence(sent):
    """요약문에 앞서 붙는 앵커 태그·바이라인·사진 캡션을 걷어낸다."""
    s = (sent or "").strip()
    s = LEAD_TAG.sub("", s).strip()
    s = BYLINE_PREFIX.sub("", s).strip()
    for hint, limit in CAPTION_PREFIX_HINTS:
        idx = s.find(hint)
        if 0 <= idx <= limit:
            rest = s[idx + len(hint):].lstrip(" .·,|ㅣ\"'”’")
            if len(rest) >= 20:
                s = rest
                break
    return re.sub(r"^([A-Za-z]{2,5})\s+\1", r"\1", s).strip()


def find_important_sentence(sentences, importants):
    """중요 키워드 토큰이 모두 들어간 첫 번째 문장을 돌려준다."""
    for sent in sentences:
        low = sent.lower()
        for rule in importants:
            if matches_rule(rule, low):
                return sent
    return ""


def fit_important_sentence(sent, importants, max_len=110):
    """한 줄에 잘려도 중요 키워드가 보이도록, 키워드가 뒤쪽에 있으면 앞 절에서 끊는다."""
    if len(sent) <= max_len:
        return sent
    low = sent.lower()
    positions = [low.find(tok) for rule in importants for tok in rule.lower().split() if tok]
    positions = [p for p in positions if p >= 0]
    if not positions:
        return sent
    pos = min(positions)
    if pos < max_len - 40:
        return sent
    start = 0
    for m in re.finditer(r"(?:,|·|…|\.\.\.)\s*", sent[:pos]):
        start = m.end()
    if start == 0:
        start = max(0, pos - 30)
    chunk = sent[start:].strip()
    if len(chunk) > max_len:
        chunk = chunk[:max_len].rstrip() + "…"
    return ("…" if start > 0 else "") + chunk


def pick_summary_line(sentences, title="", important_sentence=""):
    """기사 대표 요약 한 문장을 고른다. (중요 문장과 겹치면 다음 문장 우선)"""
    key_norm = norm_text(important_sentence)
    title_norm = norm_text(title)
    fallback = ""
    for sent in sentences:
        sent = clean_sentence(sent)
        if len(sent) < 12:
            continue
        if any(hint in sent for hint in CAPTION_HINTS):
            continue
        n = norm_text(sent)
        if not n:
            continue
        if title_norm and n == title_norm and not fallback:
            continue
        if not fallback:
            fallback = sent
        if n != key_norm:
            return sent
    return fallback


def is_important_now(item, importants):
    hay = f"{item.get('title', '')} {item.get('snippet', '')} {item.get('body_preview', '')}".lower()
    return bool(item.get("is_important")) or any(matches_rule(r, hay) for r in importants)


def derive_card_lines(item, importants, body_full=""):
    """중요 문장(1줄)과 요약 문장(1~2줄)을 계산한다.

    body_full 은 상세페이지에서 받은 전체 본문(최대 4000자). 없으면 body_preview(800자)를 쓴다.
    """
    body = body_full or item.get("body_preview") or ""
    snippet = item.get("snippet") or ""
    body_sents = split_sentences(body)
    snip_sents = split_sentences(snippet)
    pool = body_sents or snip_sents

    important_sentence = ""
    if is_important_now(item, importants):
        important_sentence = find_important_sentence(pool, importants)
        if not important_sentence:
            important_sentence = find_important_sentence(snip_sents, importants)
        if important_sentence:
            important_sentence = fit_important_sentence(important_sentence, importants)

    summary_line = pick_summary_line(pool, item.get("title", ""), important_sentence)
    if not summary_line:
        summary_line = pick_summary_line(snip_sents, item.get("title", ""), important_sentence)
    return important_sentence, summary_line


def parse_naver_time(time_text, now_dt):
    t = (time_text or "").strip()
    dt = now_dt
    patterns = [
        (r"^(\d+)\s*초\s*전$", lambda m: now_dt - timedelta(seconds=int(m.group(1)))),
        (r"^(\d+)\s*분\s*전$", lambda m: now_dt - timedelta(minutes=int(m.group(1)))),
        (r"^(\d+)\s*시간\s*전$", lambda m: now_dt - timedelta(hours=int(m.group(1)))),
        (r"^(\d+)\s*일\s*전$", lambda m: now_dt - timedelta(days=int(m.group(1)))),
        (r"^(\d+)\s*주\s*전$", lambda m: now_dt - timedelta(weeks=int(m.group(1)))),
        (r"^(\d+)\s*(?:개월|달)\s*전$", lambda m: now_dt - timedelta(days=30 * int(m.group(1)))),
        (r"^(\d+)\s*년\s*전$", lambda m: now_dt - timedelta(days=365 * int(m.group(1)))),
    ]
    matched = False
    for pat, fn in patterns:
        m = re.match(pat, t)
        if m:
            dt = fn(m)
            matched = True
            break
    if not matched:
        m = re.match(r"^(\d{4})\.(\d{1,2})\.(\d{1,2})\.?$", t)
        if m:
            dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), 0, 0, 0, tzinfo=KST)
    dt = dt.replace(microsecond=0)
    return int(dt.timestamp()), dt.strftime("%Y-%m-%d %H:%M:%S")


def extract_article_body(page_html):
    for pat in (
        r'<article[^>]*id="dic_area"[^>]*>(.*?)</article>',
        r'<div[^>]*id="dic_area"[^>]*>(.*?)</div>',
        r'<div[^>]*id="articeBody"[^>]*>(.*?)</div>',
        r'<div[^>]*id="newsct_article"[^>]*>(.*?)</div>',
    ):
        m = re.search(pat, page_html, re.S)
        if m:
            txt = re.sub(r"<script.*?</script>|<style.*?</style>", " ", m.group(1), flags=re.S)
            return clean_text(txt)[:4000]
    return ""


def enrich(item):
    item.setdefault("body_text", "")
    if "n.news.naver.com" not in item["url"]:
        return item
    try:
        r = requests.get(item["url"], headers=HEADERS, timeout=5)
        if r.status_code != 200:
            return item
        dt_m = re.search(r'data-date-time="(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})"', r.text)
        if dt_m:
            dt_str = dt_m.group(1)
            dt_obj = datetime.strptime(dt_str, "%Y-%m-%d %H:%M:%S").replace(tzinfo=KST)
            item["published_at"] = dt_str
            item["published_ts"] = int(dt_obj.timestamp())
        for pat in (
            r'class="media_end_head_journalist_name[^"]*"[^>]*>([^<]+)<',
            r'class="byline_s[^"]*"[^>]*>([^<]+)<',
            r'class="byline_p[^"]*"[^>]*>(.*?)</p>',
        ):
            rm = re.search(pat, r.text, re.S)
            if rm:
                cand = clean_text(rm.group(1))
                if cand and len(cand) <= 40:
                    item["reporter"] = cand
                    break
        item["body_text"] = extract_article_body(r.text)
    except Exception:
        pass
    return item


def fetch_kw(keyword):
    url = f"https://search.naver.com/search.naver?where=news&query={quote_plus(keyword)}&sort=1"
    resp = requests.get(url, headers=HEADERS, timeout=8)
    if resp.status_code != 200:
        return []
    now_dt = datetime.now(KST)
    chunks = resp.text.split("sds-comps-profile-info-title-text")
    items = []
    for chunk in chunks[1:15]:
        press_m = re.search(r">([^<]+)</span>", chunk)
        press = clean_text(press_m.group(1)) if press_m else ""
        time_m = re.search(
            r"sds-comps-profile-info-subtext.*?<span[^>]*>([^<]+)</span>", chunk, re.S
        )
        time_text = clean_text(time_m.group(1)) if time_m else ""
        pub_ts, pub_at = parse_naver_time(time_text, now_dt)

        nav_m = re.search(r'href="(https://n\.news\.naver\.com/[^"]+)"', chunk)
        nav_url = html.unescape(nav_m.group(1)) if nav_m else ""
        tit_m = re.search(
            r'href="([^"]+)"[^>]*data-heatmap-target="\.tit"[^>]*>(.*?)</a>',
            chunk,
            re.S,
        ) or re.search(
            r'data-heatmap-target="\.tit"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
            chunk,
            re.S,
        )
        if not tit_m:
            continue
        link = nav_url or html.unescape(tit_m.group(1))
        title = clean_text(tit_m.group(2))
        if not title:
            continue
        body_m = re.search(r'data-heatmap-target="\.body"[^>]*>(.*?)</a>', chunk, re.S)
        snippet = clean_text(body_m.group(1)) if body_m else ""
        items.append(
            {
                "keyword": keyword,
                "url": link,
                "title": title,
                "press": press,
                "reporter": "",
                "time_text": time_text,
                "published_ts": pub_ts,
                "published_at": pub_at,
                "snippet": snippet,
            }
        )
    return items


def send_telegram_text(token, chat_id, text):
    try:
        requests.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
            timeout=6,
        )
    except Exception:
        pass


def send_telegram(token, chat_id, item):
    star = "⭐ " if item.get("is_important") else ""
    rep = item["reporter"] if item["reporter"] else "기자 미표기"
    msg = (
        f"{star}[{item['keyword']}] {item['press']} · {rep}\n"
        f"{item['title']}\n"
        f"🕒 {item['published_at']}\n"
        f"{item['url']}"
    )
    try:
        requests.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": msg, "disable_web_page_preview": False},
            timeout=6,
        )
    except Exception:
        pass


def process_telegram_commands(token, chat_id, last_offset, keywords, excludes, importants):
    if not token or not chat_id:
        return last_offset, keywords, excludes, importants, False
    try:
        params = {"timeout": 0}
        if last_offset:
            params["offset"] = last_offset + 1
        r = requests.get(f"https://api.telegram.org/bot{token}/getUpdates", params=params, timeout=6)
        if r.status_code != 200:
            return last_offset, keywords, excludes, importants, False
        updates = r.json().get("result", [])
    except Exception:
        return last_offset, keywords, excludes, importants, False

    admin_raw = os.environ.get("TELEGRAM_ADMIN_IDS", "").strip()
    admin_ids = {x.strip() for x in admin_raw.split(",") if x.strip()}
    changed = False
    max_uid = last_offset

    for u in updates:
        uid = u.get("update_id", 0)
        if uid > max_uid:
            max_uid = uid
        msg = u.get("message") or u.get("edited_message")
        if not msg:
            continue
        if str(msg.get("chat", {}).get("id", "")) != str(chat_id):
            continue
        text = (msg.get("text") or "").strip()
        if not text.startswith("/"):
            continue
        if admin_ids:
            sender_id = str(msg.get("from", {}).get("id", ""))
            if sender_id not in admin_ids:
                send_telegram_text(token, chat_id, "⛔ 관리자만 설정 명령어를 사용할 수 있습니다.")
                continue

        parts = text.split(None, 1)
        cmd = parts[0].split("@")[0].lower()
        arg = parts[1].strip() if len(parts) > 1 else ""
        words = [w.strip() for w in arg.split(",") if w.strip()]

        if cmd in ("/목록", "/설정", "/list"):
            reply = (
                "⚙️ 현재 봇 설정\n"
                f"• 검색 키워드: {', '.join(keywords) or '(없음)'}\n"
                f"• 제외어: {', '.join(excludes) or '(없음)'}\n"
                f"• 중요 키워드: {', '.join(importants) or '(없음)'}"
            )
            send_telegram_text(token, chat_id, reply)
        elif cmd in ("/도움말", "/help"):
            reply = (
                "📌 텔레그램 봇 명령어 안내\n"
                "• /목록 : 현재 키워드·제외어·중요 키워드 확인\n"
                "• /키워드추가 단어1, 단어2\n"
                "• /키워드삭제 단어1\n"
                "• /제외어추가 단어1, 단어2\n"
                "• /제외어삭제 단어1\n"
                "• /중요추가 단어1, 단어2\n"
                "• /중요삭제 단어1"
            )
            send_telegram_text(token, chat_id, reply)
        elif cmd == "/키워드추가" and words:
            added = [w for w in words if w not in keywords]
            keywords.extend(added)
            changed = changed or bool(added)
            send_telegram_text(token, chat_id, f"✅ 검색 키워드 추가: {', '.join(added) if added else '이미 등록됨'}\n현재: {', '.join(keywords)}")
        elif cmd == "/키워드삭제" and words:
            if len([k for k in keywords if k not in words]) == 0:
                send_telegram_text(token, chat_id, "⚠️ 검색 키워드는 최소 1개 이상 있어야 합니다.")
            else:
                keywords = [k for k in keywords if k not in words]
                changed = True
                send_telegram_text(token, chat_id, f"🗑️ 검색 키워드 삭제 완료\n현재: {', '.join(keywords)}")
        elif cmd == "/제외어추가" and words:
            added = [w for w in words if w not in excludes]
            excludes.extend(added)
            changed = changed or bool(added)
            send_telegram_text(token, chat_id, f"✅ 제외어 추가: {', '.join(added) if added else '이미 등록됨'}\n현재: {', '.join(excludes)}")
        elif cmd == "/제외어삭제" and words:
            excludes = [e for e in excludes if e not in words]
            changed = True
            send_telegram_text(token, chat_id, f"🗑️ 제외어 삭제 완료\n현재: {', '.join(excludes) or '(없음)'}")
        elif cmd == "/중요추가" and words:
            added = [w for w in words if w not in importants]
            importants.extend(added)
            changed = changed or bool(added)
            send_telegram_text(token, chat_id, f"⭐ 중요 키워드 추가: {', '.join(added) if added else '이미 등록됨'}\n현재: {', '.join(importants)}")
        elif cmd == "/중요삭제" and words:
            importants = [i for i in importants if i not in words]
            changed = True
            send_telegram_text(token, chat_id, f"🗑️ 중요 키워드 삭제 완료\n현재: {', '.join(importants) or '(없음)'}")

    return max_uid, keywords, excludes, importants, changed


def main():
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    cutoff_dt = datetime.strptime(cfg["cutoff_at"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=KST)
    cutoff_ts = int(cutoff_dt.timestamp())
    cfg_kw = list(cfg.get("keywords", []))
    cfg_ex = [w.strip() for w in cfg.get("excludes", []) if w.strip()]
    cfg_im = [w.strip() for w in cfg.get("importants", []) if w.strip()]

    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    if DATA_PATH.exists():
        existing = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    else:
        existing = {"articles": []}

    prev_snap = existing.get("config_snapshot")
    cur_snap = {"keywords": cfg_kw, "excludes": cfg_ex, "importants": cfg_im}
    if prev_snap is None or cur_snap != prev_snap:
        keywords, excludes, importants = cfg_kw, cfg_ex, cfg_im
    else:
        keywords = list(existing.get("keywords", cfg_kw))
        excludes = list(existing.get("excludes", cfg_ex))
        importants = list(existing.get("importants", cfg_im))

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    last_offset = int(existing.get("tg_update_offset") or 0)
    last_offset, keywords, excludes, importants, _ = process_telegram_commands(
        tg_token, tg_chat, last_offset, keywords, excludes, importants
    )

    # Keep only articles belonging to currently configured keywords
    kw_set = set(keywords)
    # 제외어를 나중에 추가해도 이미 저장된 기사까지 소급해서 걸러 낸다.
    kept_existing = []
    for a in existing.get("articles", []):
        if a.get("keyword") not in kw_set:
            continue
        full_text = f"{a.get('title', '')} {a.get('snippet', '')} {a.get('body_preview', '')}".lower()
        if any_excluded(full_text, excludes):
            continue
        if (a.get("keyword") or "").lower() == "kt" and "kt" not in f"{a.get('title', '')} {a.get('snippet', '')}".lower():
            continue
        kept_existing.append(a)

    # 중요 키워드가 바뀌었을 수 있으므로 기존 기사의 별표 여부도 최신 설정으로 다시 계산
    for a in kept_existing:
        imp_hay = f"{a.get('title', '')} {a.get('snippet', '')} {a.get('body_preview', '')}".lower()
        a["is_important"] = any(matches_rule(im, imp_hay) for im in importants)

    # 이미 수집된 기사(2줄 요약 필드가 없는 기존 데이터)도 현재 중요 키워드 기준으로 보강
    for a in kept_existing:
        needs_summary = not a.get("summary_line")
        needs_important = is_important_now(a, importants) and not a.get("important_sentence")
        if needs_summary or needs_important:
            imp_sent, sum_line = derive_card_lines(a, importants)
            if imp_sent:
                a["important_sentence"] = imp_sent
            if sum_line and needs_summary:
                a["summary_line"] = sum_line

    seen = {f"{a['keyword']}|{a['url']}" for a in kept_existing}
    with ThreadPoolExecutor(max_workers=4) as pool:
        batches = list(pool.map(fetch_kw, keywords))

    candidates = []
    for batch in batches:
        for it in batch:
            if it["published_ts"] < cutoff_ts - 300:
                continue
            quick_text = f"{it['title']} {it['snippet']}".lower()
            if it["keyword"].lower() == "kt" and "kt" not in quick_text:
                continue
            if any_excluded(quick_text, excludes):
                continue
            key = f"{it['keyword']}|{it['url']}"
            if key in seen:
                continue
            candidates.append(it)

    if candidates:
        with ThreadPoolExecutor(max_workers=6) as pool:
            candidates = list(pool.map(enrich, candidates))

    new_articles = []
    for it in candidates:
        body_text = it.pop("body_text", "")
        if it["published_ts"] < cutoff_ts:
            continue
        full_text = f"{it['title']} {it['snippet']} {body_text}".lower()
        if any_excluded(full_text, excludes):
            continue
        key = f"{it['keyword']}|{it['url']}"
        if key in seen:
            continue
        seen.add(key)
        it["is_important"] = any(matches_rule(im, full_text) for im in importants)
        if body_text:
            it["body_preview"] = body_text[:800]
        # 화면용 2줄 요약: 중요 문장(진한 1줄) + 요약 문장(1~2줄)
        important_sentence, summary_line = derive_card_lines(it, importants, body_full=body_text)
        if important_sentence:
            it["important_sentence"] = important_sentence
        if summary_line:
            it["summary_line"] = summary_line
        new_articles.append(it)

    merged = new_articles + kept_existing
    merged.sort(key=lambda x: x.get("published_ts", 0), reverse=True)
    merged = merged[:300]

    payload = {
        "updated_at": datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S"),
        "cutoff_at": cfg["cutoff_at"],
        "tg_update_offset": last_offset,
        "config_snapshot": cur_snap,
        "keywords": keywords,
        "excludes": excludes,
        "importants": importants,
        "articles": merged,
    }
    DATA_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    if tg_token and tg_chat and new_articles:
        for it in reversed(new_articles):
            send_telegram(tg_token, tg_chat, it)

    print(f"Fetched {len(new_articles)} new articles. Total: {len(merged)}")


if __name__ == "__main__":
    main()
