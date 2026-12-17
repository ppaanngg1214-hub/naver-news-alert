export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1) 브라우저에서 /setup 접속 시 텔레그램 웹훅 자동 등록
    if (request.method === "GET" && url.pathname === "/setup") {
      const webhookUrl = `${url.origin}/webhook`;
      const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook?url=${encodeURIComponent(webhookUrl)}`);
      const res = await r.json();
      return new Response(JSON.stringify(res, null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    if (request.method !== "POST") {
      return new Response("OK", { status: 200 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const msg = update.message || update.edited_message;
    if (!msg || !msg.text) return new Response("OK");

    const chatId = String(msg.chat?.id || "");
    if (env.TELEGRAM_CHAT_ID && chatId !== String(env.TELEGRAM_CHAT_ID)) {
      return new Response("OK");
    }

    const text = msg.text.trim();
    if (!text.startsWith("/")) return new Response("OK");

    if (env.TELEGRAM_ADMIN_IDS) {
      const admins = env.TELEGRAM_ADMIN_IDS.split(",").map((s) => s.trim()).filter(Boolean);
      const senderId = String(msg.from?.id || "");
      if (admins.length && !admins.includes(senderId)) {
        await sendTg(env.TELEGRAM_BOT_TOKEN, chatId, "⛔ 관리자만 설정 명령어를 사용할 수 있습니다.");
        return new Response("OK");
      }
    }

    const parts = text.split(/\s+/);
    const cmd = parts[0].split("@")[0].toLowerCase();
    const arg = text.slice(parts[0].length).trim();
    const words = arg.split(",").map((s) => s.trim()).filter(Boolean);

    const repo = "ppaanngg1214-hub/naver-news-alert";
    const ghHeaders = {
      Authorization: `Bearer ${env.GITHUB_PAT}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "naver-news-cf-worker",
    };

    try {
      const getR = await fetch(`https://api.github.com/repos/${repo}/contents/config.json`, { headers: ghHeaders });
      if (!getR.ok) throw new Error("GitHub config.json 조회 실패");
      const fileData = await getR.json();
      const cfg = JSON.parse(decodeURIComponent(escape(atob(fileData.content.replace(/\n/g, "")))));

      let keywords = cfg.keywords || [];
      let excludes = cfg.excludes || [];
      let importants = cfg.importants || [];
      let changed = false;
      let reply = "";

      if (cmd === "/목록" || cmd === "/설정" || cmd === "/list") {
        reply =
          "⚙️ 현재 봇 설정\n" +
          `• 검색 키워드: ${keywords.join(", ") || "(없음)"}\n` +
          `• 제외어: ${excludes.join(", ") || "(없음)"}\n` +
          `• 중요 키워드: ${importants.join(", ") || "(없음)"}`;
      } else if (cmd === "/도움말" || cmd === "/help") {
        reply =
          "📌 텔레그램 봇 명령어 안내 (즉시 반영)\n" +
          "• /목록 : 현재 키워드·제외어·중요 키워드 확인\n" +
          "• /키워드추가 단어1, 단어2\n" +
          "• /키워드삭제 단어1\n" +
          "• /제외어추가 단어1, 단어2\n" +
          "• /제외어삭제 단어1\n" +
          "• /중요추가 단어1, 단어2\n" +
          "• /중요삭제 단어1";
      } else if (cmd === "/키워드추가" && words.length) {
        const added = words.filter((w) => !keywords.includes(w));
        keywords.push(...added);
        changed = added.length > 0;
        reply = `✅ 검색 키워드 추가: ${added.join(", ") || "이미 등록됨"}\n현재: ${keywords.join(", ")}`;
      } else if (cmd === "/키워드삭제" && words.length) {
        const next = keywords.filter((k) => !words.includes(k));
        if (!next.length) {
          reply = "⚠️ 검색 키워드는 최소 1개 이상 있어야 합니다.";
        } else {
          keywords = next;
          changed = true;
          reply = `🗑️ 검색 키워드 삭제 완료\n현재: ${keywords.join(", ")}`;
        }
      } else if (cmd === "/제외어추가" && words.length) {
        const added = words.filter((w) => !excludes.includes(w));
        excludes.push(...added);
        changed = added.length > 0;
        reply = `✅ 제외어 추가: ${added.join(", ") || "이미 등록됨"}\n현재: ${excludes.join(", ")}`;
      } else if (cmd === "/제외어삭제" && words.length) {
        excludes = excludes.filter((e) => !words.includes(e));
        changed = true;
        reply = `🗑️ 제외어 삭제 완료\n현재: ${excludes.join(", ") || "(없음)"}`;
      } else if (cmd === "/중요추가" && words.length) {
        const added = words.filter((w) => !importants.includes(w));
        importants.push(...added);
        changed = added.length > 0;
        reply = `⭐ 중요 키워드 추가: ${added.join(", ") || "이미 등록됨"}\n현재: ${importants.join(", ")}`;
      } else if (cmd === "/중요삭제" && words.length) {
        importants = importants.filter((i) => !words.includes(i));
        changed = true;
        reply = `🗑️ 중요 키워드 삭제 완료\n현재: ${importants.join(", ") || "(없음)"}`;
      }

      if (changed) {
        const nextCfg = { ...cfg, keywords, excludes, importants };
        const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(nextCfg, null, 2) + "\n")));
        const putR = await fetch(`https://api.github.com/repos/${repo}/contents/config.json`, {
          method: "PUT",
          headers: { ...ghHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Update config.json from Telegram command",
            content: b64,
            sha: fileData.sha,
          }),
        });
        if (!putR.ok) throw new Error("GitHub config.json 저장 실패");

        await fetch(`https://api.github.com/repos/${repo}/actions/workflows/news-bot.yml/dispatches`, {
          method: "POST",
          headers: { ...ghHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ ref: "main" }),
        });
      }

      if (reply) {
        await sendTg(env.TELEGRAM_BOT_TOKEN, chatId, reply);
      }
    } catch (err) {
      await sendTg(env.TELEGRAM_BOT_TOKEN, chatId, `❌ 처리 중 오류: ${err.message}`);
    }

    return new Response("OK");
  },
};

async function sendTg(token, chatId, text) {
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
}
