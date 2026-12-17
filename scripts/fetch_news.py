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
    kept_existing = [a for a in existing.get("articles", []) if a.get("keyword") in kw_set]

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
            if any(matches_rule(ex, quick_text) for ex in excludes):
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
        if any(matches_rule(ex, full_text) for ex in excludes):
            continue
        key = f"{it['keyword']}|{it['url']}"
        if key in seen:
            continue
        seen.add(key)
        it["is_important"] = any(matches_rule(im, full_text) for im in importants)
        if body_text:
            it["body_preview"] = body_text[:800]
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
