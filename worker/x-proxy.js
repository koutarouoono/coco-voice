// ココと話す：Xを見るための中継役（Cloudflare Workers）
//
// 「設定」→「変数とシークレット」に、次の2つをシークレットとして入れる
//   X_BEARER_TOKEN : X APIのBearer Token
//   APP_PASSWORD   : アプリと決めた合言葉
//
// できること：
//   POST /user-posts  { "username": "xxx", "count": 10 }
//     → プロフィールと最近のポスト（リポスト・返信は除く）を返す
//   POST /search      { "query": "検索ワード", "count": 10 }
//     → 最近7日間のポストをキーワードで探して返す（リポストは除く）

const ALLOWED_ORIGIN = "https://koutarouoono.github.io";
const MAX_COUNT = 20;

const corsHeaders = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-coco-pass",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
};

const json = (status, body) => new Response(JSON.stringify(body), {
    status: status,
    headers: Object.assign({ "content-type": "application/json; charset=utf-8" }, corsHeaders)
});

// 合言葉を、かかる時間で中身が推測されない方法で比べる
const samePassword = async (given, expected) => {
    if (!given || !expected) {
        return false;
    }
    const enc = new TextEncoder();
    const a = await crypto.subtle.digest("SHA-256", enc.encode(given));
    const b = await crypto.subtle.digest("SHA-256", enc.encode(expected));
    return crypto.subtle.timingSafeEqual(a, b);
};

const callX = async (env, path) => {
    const res = await fetch("https://api.x.com/2" + path, {
        headers: { "Authorization": "Bearer " + env.X_BEARER_TOKEN }
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body: body };
};

const userPosts = async (env, username, count) => {
    const name = String(username || "").replace(/^@/, "").trim();
    if (!/^[A-Za-z0-9_]{1,15}$/.test(name)) {
        return json(400, { error: "ユーザー名の形がおかしい", username: name });
    }
    const n = Math.min(MAX_COUNT, Math.max(5, parseInt(count, 10) || 10));

    const u = await callX(env, "/users/by/username/" + name
        + "?user.fields=description,created_at,public_metrics,verified,location,url");
    if (!u.ok || !u.body.data) {
        return json(u.status === 200 ? 404 : u.status, { error: "アカウントが見つからない", detail: u.body });
    }
    const user = u.body.data;

    const t = await callX(env, "/users/" + user.id + "/tweets?max_results=" + n
        + "&exclude=retweets,replies&tweet.fields=created_at,public_metrics");
    if (!t.ok) {
        return json(t.status, { error: "ポストを取れなかった", detail: t.body });
    }

    const m = user.public_metrics || {};
    return json(200, {
        user: {
            name: user.name,
            username: user.username,
            description: user.description,
            location: user.location,
            created_at: user.created_at,
            followers: m.followers_count,
            following: m.following_count,
            posts: m.tweet_count
        },
        posts: (t.body.data || []).map((p) => ({
            created_at: p.created_at,
            text: p.text,
            likes: p.public_metrics ? p.public_metrics.like_count : undefined,
            reposts: p.public_metrics ? p.public_metrics.retweet_count : undefined,
            replies: p.public_metrics ? p.public_metrics.reply_count : undefined
        }))
    });
};

// キーワードで最近7日間のポストを探す（リポストは除く）
const searchPosts = async (env, query, count) => {
    const q = String(query || "").trim();
    if (!q || q.length > 400) {
        return json(400, { error: "検索ワードが空か長すぎる" });
    }
    const n = Math.min(MAX_COUNT, Math.max(10, parseInt(count, 10) || 10));
    const fullQuery = /-is:retweet/.test(q) ? q : q + " -is:retweet";

    const t = await callX(env, "/tweets/search/recent?max_results=" + n
        + "&query=" + encodeURIComponent(fullQuery)
        + "&tweet.fields=created_at,public_metrics,author_id"
        + "&expansions=author_id&user.fields=username,name");
    if (!t.ok) {
        return json(t.status, { error: "検索できなかった", detail: t.body });
    }

    const users = {};
    for (const u of (t.body.includes && t.body.includes.users) || []) {
        users[u.id] = u;
    }
    return json(200, {
        query: fullQuery,
        posts: (t.body.data || []).map((p) => {
            const u = users[p.author_id] || {};
            return {
                author: u.name,
                username: u.username,
                created_at: p.created_at,
                text: p.text,
                likes: p.public_metrics ? p.public_metrics.like_count : undefined,
                reposts: p.public_metrics ? p.public_metrics.retweet_count : undefined
            };
        })
    });
};

export default {
    async fetch(request, env) {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeaders });
        }
        if (request.method !== "POST") {
            return json(405, { error: "POSTだけ受けつけるよ" });
        }
        if (!(await samePassword(request.headers.get("x-coco-pass"), env.APP_PASSWORD))) {
            return json(401, { error: "合言葉がちがう" });
        }
        const path = new URL(request.url).pathname;
        const body = await request.json().catch(() => ({}));
        if (path === "/user-posts") {
            return userPosts(env, body.username, body.count);
        }
        if (path === "/search") {
            return searchPosts(env, body.query, body.count);
        }
        return json(404, { error: "そんな道はないよ" });
    }
};
