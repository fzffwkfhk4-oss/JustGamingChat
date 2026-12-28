#!/usr/bin/env node
// Multi Chat local server. No npm packages needed, Node 18 or newer.
//   node server.js            then open http://localhost:3000/
//
// What it does for the page:
//   * YouTube chat with NO API key: reads the same data YouTube's own chat popout uses.
//   * Kick by channel name: looks up the chatroom ID for you (Kick blocks browsers from doing it).
// Nothing is sent anywhere except to youtube.com and kick.com, from your own PC.

"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = /^(1|true|yes)$/i.test(process.env.PUBLIC || "");   // PUBLIC=1: running on a web host for other people
const HOST = process.env.HOST || (PUBLIC ? "0.0.0.0" : "127.0.0.1");   // default: this PC only
// Limits that only apply in PUBLIC mode, so one visitor cannot use up the whole server.
const MAX_STREAMS_IP = Number(process.env.MAX_STREAMS_PER_IP) || 12;    // open chat streams per visitor
const MAX_STREAMS_ALL = Number(process.env.MAX_STREAMS_TOTAL) || 300;   // open chat streams on the whole server
const MAX_LOOKUPS_IP = Number(process.env.MAX_LOOKUPS_PER_MIN) || 30;   // Kick name lookups per visitor per minute
const TOKEN = process.env.ACCESS_TOKEN || "";                           // optional: require ?token=... on stream/lookup calls
const YT_ORIGIN = process.env.YT_ORIGIN || "https://www.youtube.com";
const YT_POLL_MS = Math.max(300, Number(process.env.YT_POLL_MS) || 1000);   // how often to ask YouTube for new chat
const KICK_ORIGIN = process.env.KICK_ORIGIN || "https://kick.com";
const PACKAGED = !!process.pkg;                                          // running as the single-file app (.exe / Mac app)
const DATA_DIR = process.env.JGC_DATA || (PACKAGED ? path.join(require("os").homedir(), ".justgamingchat") : __dirname);   // JGC_DATA: set by the desktop app   // the app's own folder is read-only
const CACHE_FILE = path.join(DATA_DIR, "kick-cache.json");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

// ------------------------------------------------------------------ YouTube
// YouTube's chat popout (youtube.com/live_chat?v=ID) loads messages from an internal endpoint,
// youtubei/v1/live_chat/get_live_chat. We do what that page does. This is unofficial, so if YouTube
// changes it this part may need an update.

function ytHeaders(extra) {
  return Object.assign({ "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Cookie: "SOCS=CAI; CONSENT=YES+1" }, extra || {});
}
const TYPO_MSG = "Did you type this right? Type the channel and try again...";
function typoErr(keepTrying) { const e = new Error(TYPO_MSG); e.typo = true; e.keepTrying = !!keepTrying; return e; }
const YT_BACKLOG = process.env.YT_BACKLOG === undefined ? 5 : Math.max(0, Number(process.env.YT_BACKLOG) || 0);   // old messages shown on connect
const ytRecent = [];   // last YouTube problems, shown in /api/diag to find out why a first try fails
function ytNote(msg) { ytRecent.push(new Date().toISOString().slice(11, 19) + " " + String(msg).slice(0, 140)); if (ytRecent.length > 25) ytRecent.shift(); }
// One request to YouTube, tried up to 3 times when it fails for a passing reason (network error, 429, 5xx, consent page).
async function ytFetchText(url, what) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: ytHeaders(), redirect: "follow", signal: AbortSignal.timeout(12000) });
      if (r.status === 404) throw typoErr(false);
      if (r.ok) return { text: await r.text(), url: r.url };
      last = new Error("YouTube answered HTTP " + r.status);
      ytNote(what + " HTTP " + r.status + " (try " + (i + 1) + ")");
    } catch (e) {
      if (e.typo) throw e;
      last = e; ytNote(what + " " + (e.name === "TimeoutError" ? "timed out" : e.message) + " (try " + (i + 1) + ")");
    }
    await new Promise((ok) => setTimeout(ok, 350 * (i + 1)));
  }
  throw last;
}
async function ytGet(url) { return (await ytFetchText(url, url.replace(YT_ORIGIN, "").slice(0, 40))).text; }
// Accepts: 11-char video ID, any youtube URL, @handle, or a UC... channel ID. Returns { videoId } or { live: path }.
function parseYtInput(input) {
  const s = String(input || "").trim();
  if (/^[\w-]{11}$/.test(s) && !/^UC/.test(s)) return { videoId: s };
  if (/^@[\w.-]+$/.test(s)) return { live: "/" + s + "/live" };
  if (/^[\w.-]{2,40}$/.test(s) && !/^UC[\w-]{22}$/.test(s)) return { live: "/@" + s + "/live" };      // plain channel name
  if (/^UC[\w-]{22}$/.test(s)) return { live: "/channel/" + s + "/live" };
  try {
    const u = new URL(s), v = u.searchParams.get("v");
    if (v && /^[\w-]{11}$/.test(v)) return { videoId: v };
    let m = /^\/(?:live|embed|shorts|v)\/([\w-]{11})(?:\/|$)/.exec(u.pathname);
    if (m) return { videoId: m[1] };
    if (u.hostname === "youtu.be" && /^[\w-]{11}$/.test(u.pathname.slice(1, 12))) return { videoId: u.pathname.slice(1, 12) };
    m = /^\/(@[\w.-]+|channel\/UC[\w-]{22}|c\/[\w.-]+|user\/[\w.-]+)/.exec(u.pathname);
    if (m) return { live: "/" + m[1] + "/live" };
    m = /^\/([\w.-]{2,40})\/?(?:live|streams|featured|videos)?\/?$/.exec(u.pathname);          // old style youtube.com/ChannelName
    if (m && !/^(watch|results|feed|playlist|shorts|live|embed|channel|c|user)$/.test(m[1])) return { live: "/@" + m[1] + "/live" };
  } catch (e) { /* not a URL */ }
  return null;
}
function matchFirst(text, re) { const m = re.exec(text); return m ? m[1] : null; }

// Pull the JSON object that follows `marker` out of the page by counting braces (string-aware).
function extractJson(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) { try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; } }
  }
  return null;
}

const LIVE_FLAG = /"isLiveNow"\s*:\s*true|"isLive"\s*:\s*true|BADGE_STYLE_TYPE_LIVE_NOW|liveStreamabilityRenderer/;
// Videos in a page that carry a LIVE marker close to their id (running streams are badged LIVE). Strong markers first.
function findLiveIds(html) {
  const re = /"videoId":"([\w-]{11})"/g; let m; const strong = [], weak = [];
  while ((m = re.exec(html))) {
    const chunk = html.slice(Math.max(0, m.index - 1500), m.index + 3500);
    if (/BADGE_STYLE_TYPE_LIVE_NOW|"style":"LIVE"|"label":"LIVE"/.test(chunk)) { if (!strong.includes(m[1])) strong.push(m[1]); }
    else if (/"isLiveNow"\s*:\s*true|"isLive"\s*:\s*true/.test(chunk)) { if (!weak.includes(m[1])) weak.push(m[1]); }
  }
  return strong.concat(weak.filter(function (x) { return !strong.includes(x); }));
}
function findLiveId(html) { return findLiveIds(html)[0] || null; }
// A page can show other channels' live streams (recommended, featured). Keep only a video that really belongs to the channel.
// Lenient: only a positively found different channel rejects a video, so a failed check never blocks a good one.
async function ownedLiveId(ids, channelId, dbg, base) {
  if (!ids.length) return null;
  if (ids.length === 1 && !channelId && !base) return ids[0];
  const checked = [], owned = [];
  for (const id of ids.slice(0, 6)) {
    let owner = null, ownerUrl = "", views = 0;
    try {
      const t = (await ytGetFull(YT_ORIGIN + "/watch?v=" + id)).text;
      owner = matchFirst(t, /"videoDetails"\s*:\s*\{[^}]*?"channelId"\s*:\s*"(UC[\w-]{22})"/) || matchFirst(t, /"externalChannelId"\s*:\s*"(UC[\w-]{22})"/) || matchFirst(t, /itemprop="(?:channelId|identifier)" content="(UC[\w-]{22})"/);
      ownerUrl = (matchFirst(t, /"ownerProfileUrl"\s*:\s*"([^"]+)"/) || matchFirst(t, /"canonicalBaseUrl"\s*:\s*"([^"]+)"/) || "").toLowerCase();
      views = parseInt(matchFirst(t, /"videoDetails"[\s\S]{0,4000}?"viewCount"\s*:\s*"(\d+)"/) || "0", 10) || 0;
    } catch (e) { owner = null; }
    checked.push({ id, owner, ownerUrl: ownerUrl.slice(-40), views });
    const sameUrl = !!(base && ownerUrl && ownerUrl.endsWith(base.toLowerCase()));
    if ((!owner && !ownerUrl) || owner === channelId || sameUrl) owned.push({ id, views });
  }
  if (dbg) dbg.candidates = checked;
  // Several streams of one channel can be live at once: take the one with the most viewers.
  if (owned.length) return owned.sort(function (x, y) { return y.views - x.views; })[0].id;
  // Every LIVE video on the page belongs to somebody else (recommended streams): this channel is not live.
  return null;
}
async function ytGetFull(url) { return ytFetchText(url, url.replace(YT_ORIGIN, "").slice(0, 40)); }
// Most reliable way to find a channel's live stream: take the videos the channel itself published (its upload feed
// and its Streams tab), open each one, and keep those that are live AND owned by this channel. Recommended
// streams of other channels can never get in, because only this channel's own videos are looked at.
async function viaFeed(base, channelId, dbg) {
  const d = dbg.feed = {};
  if (!channelId) {
    try {
      const t = (await ytGetFull(YT_ORIGIN + base)).text;
      channelId = matchFirst(t, /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
                  matchFirst(t, /"channelMetadataRenderer"[\s\S]{0,1200}?"externalId":"(UC[\w-]{22})"/) || matchFirst(t, /"externalId":"(UC[\w-]{22})"/);
    } catch (e) { d.homeError = String(e.message).slice(0, 80); }
  }
  d.channelId = channelId || null;
  if (!channelId) return null;
  const ids = [];
  const add = function (x) { if (x && !ids.includes(x)) ids.push(x); };
  try { const t = (await ytGetFull(YT_ORIGIN + base + "/streams")).text; findLiveIds(t).forEach(add); d.streamsTab = ids.length; } catch (e) { d.streamsError = String(e.message).slice(0, 80); }
  try {
    const x = (await ytGetFull(YT_ORIGIN + "/feeds/videos.xml?channel_id=" + channelId)).text, re = /<yt:videoId>([\w-]{11})<\/yt:videoId>/g; let m;
    while ((m = re.exec(x))) add(m[1]);
    d.rss = ids.length;
  } catch (e) { d.rssError = String(e.message).slice(0, 80); }
  // The watch page is often refused for servers, but the live-chat popout works: a video is live when it has a live (non-replay) chat.
  const list = ids.slice(0, 8), res = [];
  for (let i = 0; i < list.length; i += 3) {
    res.push.apply(res, await Promise.all(list.slice(i, i + 3).map(async function (id, k) {
      try {
        const html = await ytGet(YT_ORIGIN + "/live_chat?is_popout=1&v=" + id);
        const data = extractJson(html, "ytInitialData");
        const lc = data && data.contents && data.contents.liveChatRenderer;
        return { id, owner: channelId, live: !!lc && !lc.isReplay, views: 1000 - (i + k) };
      } catch (e) { return { id, error: String(e.message).slice(0, 60) }; }
    })));
  }
  d.checked = res.map(function (r) { return { id: r.id, live: !!r.live, err: r.error || undefined }; });
  const good = res.filter(function (r) { return r.live; }).sort(function (a, b) { return b.views - a.views; });
  return good.length ? { videoId: good[0].id, channelId } : null;
}
// Find the live video of a channel. Tries the channel's /live page first, then its /streams tab, because
// YouTube serves these pages differently depending on the visitor, and one check alone can miss a live stream.
async function ytResolve(input, dbg) {
  const p = parseYtInput(input);
  if (!p) throw typoErr(false);
  if (p.videoId) return { videoId: p.videoId, direct: true };
  dbg = dbg || {};
  const g = await ytGetFull(YT_ORIGIN + p.live);
  const html = g.text;
  const fromUrl = matchFirst(g.url, /[?&]v=([\w-]{11})/);
  const canon = matchFirst(html, /<link rel="canonical" href="[^"]*[?&]v=([\w-]{11})"/) || matchFirst(html, /<meta property="og:url" content="[^"]*[?&]v=([\w-]{11})"/) ||
                matchFirst(html, /"videoDetails"\s*:\s*\{\s*"videoId"\s*:\s*"([\w-]{11})"/);
  const id = fromUrl || canon, live = LIVE_FLAG.test(html);
  Object.assign(dbg, { livePage: { finalUrl: g.url.slice(0, 120), videoIdFound: id || null, liveFlag: live, bytes: html.length } });
  const channelId = matchFirst(html, /"externalId":"(UC[\w-]{22})"/) || matchFirst(html, /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
                    matchFirst(html, /"channelId":"(UC[\w-]{22})"/);
  if (id && live) return { videoId: id, channelId };
  // The /live page can list other channels' streams, so it is never scanned. Look at this channel's own videos instead.
  const base0 = p.live.replace(/\/live$/, "");
  const vf = await viaFeed(base0, (/^\/channel\//.test(p.live) ? p.live.split("/")[2] : null) || channelId, dbg);
  if (vf) return vf;
  // Second try: the Streams tab lists a LIVE badge on a running stream.
  const base = p.live.replace(/\/live$/, "");
  try {
    const h2 = (await ytGetFull(YT_ORIGIN + base + "/streams")).text;
    const found = findLiveId(h2);
    dbg.streamsTab = { bytes: h2.length, liveVideo: found };
    if (found) return { videoId: found, channelId: matchFirst(h2, /"externalId":"(UC[\w-]{22})"/) || channelId };
  } catch (e) { dbg.streamsTab = { error: String(e.message) }; }
  // Third try: the permanent channel-ID form of /live, which YouTube turns into the live video's page.
  if (channelId && !/^\/channel\//.test(p.live)) {
    try {
      const g3 = await ytGetFull(YT_ORIGIN + "/channel/" + channelId + "/live");
      const id3 = matchFirst(g3.url, /[?&]v=([\w-]{11})/) || matchFirst(g3.text, /<link rel="canonical" href="[^"]*[?&]v=([\w-]{11})"/);
      dbg.channelIdLive = { finalUrl: g3.url.slice(0, 100), videoId: id3 || null };
      if (id3) return { videoId: id3, channelId };
    } catch (e) { dbg.channelIdLive = { error: String(e.message) }; }
  }
  // Last resort: /live sent us to a video page. Let the chat step decide (it fails with a clear message if there is no live chat).
  if (fromUrl) return { videoId: fromUrl, channelId };
  throw new Error("That channel is not live right now");
}

async function ytSession(videoId, direct) {
  let html = await ytGet(YT_ORIGIN + "/live_chat?is_popout=1&v=" + encodeURIComponent(videoId));
  if (!/"INNERTUBE_API_KEY"/.test(html) || !/liveChatRenderer/.test(html)) {      // YouTube sometimes serves a stripped page first: ask once more
    ytNote("live_chat page without chat data, asking again");
    await new Promise((ok) => setTimeout(ok, 500));
    html = await ytGet(YT_ORIGIN + "/live_chat?is_popout=1&v=" + encodeURIComponent(videoId));
  }
  const key = matchFirst(html, /"INNERTUBE_API_KEY":"([^"]+)"/);
  const version = matchFirst(html, /"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/) || matchFirst(html, /"clientVersion":"([^"]+)"/);
  const data = extractJson(html, "ytInitialData");
  if (!key || !version) throw new Error("Could not read YouTube's page setup (YouTube may have changed it)");
  const lc = data && data.contents && data.contents.liveChatRenderer;
  if (!lc) throw direct ? typoErr(true) : new Error("That video has no live chat (not live, chat off, or members-only)");
  const all = allChatContinuation(lc);
  return { key, version, cont: all || nextContinuation(lc.continuations), fallback: all ? nextContinuation(lc.continuations) : null, view: all ? "Live chat (all messages)" : "page default (may be Top chat)", actions: lc.actions || [] };
}
// YouTube's chat has two views: "Top chat" (the default, which hides messages it considers spam) and
// "Live chat" (every message). An overlay should show everything, so pick the Live chat view's continuation.
function allChatContinuation(lc) {
  try {
    const items = lc.header.liveChatHeaderRenderer.viewSelector.sortFilterSubMenuRenderer.subMenuItems || [];
    const live = items.find((i) => /live chat/i.test(String(i.title || ""))) || (items.length > 1 ? items[1] : null);
    const d = live && live.continuation && (live.continuation.reloadContinuationData || live.continuation.invalidationContinuationData || live.continuation.timedContinuationData);
    return d && d.continuation ? { token: d.continuation, timeout: d.timeoutMs, all: true } : null;
  } catch (e) { return null; }
}
function nextContinuation(conts) {
  const c = (conts || [])[0] || {};
  const d = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData || null;
  return d ? { token: d.continuation, timeout: d.timeoutMs } : null;
}
async function ytFetch(session, token) {
  const r = await fetch(YT_ORIGIN + "/youtubei/v1/live_chat/get_live_chat?key=" + encodeURIComponent(session.key) + "&prettyPrint=false", {
    method: "POST",
    headers: ytHeaders({ "Content-Type": "application/json", Origin: YT_ORIGIN }),
    body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: session.version, hl: "en" } }, continuation: token })
  });
  if (!r.ok) throw new Error("YouTube answered HTTP " + r.status);
  const body = await r.json();
  const lc = body && body.continuationContents && body.continuationContents.liveChatContinuation;
  if (!lc) throw new Error("Unexpected answer from YouTube");
  return lc;
}

function ytText(runs) {          // runs: [{text} | {emoji:{...}}]  ->  message parts
  const parts = [];
  (runs || []).forEach((run) => {
    if (typeof run.text === "string") {
      if (run.text) parts.push({ type: "text", value: run.text });
    } else if (run.emoji) {
      const e = run.emoji, th = (e.image && e.image.thumbnails) || [];
      const url = th.length ? th[th.length - 1].url : null;
      const name = (e.shortcuts && e.shortcuts[0]) || e.emojiId || "";
      if (e.isCustomEmoji && url) parts.push({ type: "emote", name, url });      // channel's custom emoji: real image
      else parts.push({ type: "text", value: e.emojiId || name });               // standard unicode emoji: the character itself
    }
  });
  return parts;
}
function ytBadges(list) {
  const out = [];
  (list || []).forEach((b) => {
    const r = b.liveChatAuthorBadgeRenderer;
    if (!r) return;
    if (r.customThumbnail) {                        // channel membership badge: the streamer's own image
      const th = r.customThumbnail.thumbnails || [];
      out.push({ kind: "member", url: th.length ? th[th.length - 1].url : undefined });
    } else {
      const t = r.icon && r.icon.iconType;
      if (t === "OWNER") out.push({ kind: "owner" });
      else if (t === "MODERATOR") out.push({ kind: "mod" });
      else if (t === "VERIFIED") out.push({ kind: "verified" });
    }
  });
  return out;
}
function ytPlain(t) {            // {simpleText} or {runs:[...]} -> plain string
  if (!t) return "";
  if (typeof t.simpleText === "string") return t.simpleText;
  return (t.runs || []).map((r) => r.text || (r.emoji && (r.emoji.emojiId || "")) || "").join("");
}
function ytArgb(n) { return typeof n === "number" ? "#" + (n & 0xffffff).toString(16).padStart(6, "0") : ""; }
function ytDeletion(a) {
  if (!a) return null;
  const one = a.removeChatItemAction || a.markChatItemAsDeletedAction;
  if (one && one.targetItemId) return { ids: ["youtube-" + one.targetItemId] };
  const by = a.removeChatItemByAuthorAction || a.markChatItemsByAuthorAsDeletedAction;
  if (by && by.externalChannelId) return { platform: "youtube", user: { id: by.externalChannelId } };
  return null;
}
function ytAction(a) {
  const item = a && a.addChatItemAction && a.addChatItemAction.item;
  if (!item) return null;
  const base = (r, extra) => Object.assign({
    id: "youtube-" + r.id, platform: "youtube",
    username: ytPlain(r.authorName) || "?", channelId: r.authorExternalChannelId || "",
    badges: ytBadges(r.authorBadges), parts: [],
    timestamp: Math.round(Number(r.timestampUsec) / 1000) || Date.now()
  }, extra);
  // Super Chat: money with an optional message
  let r = item.liveChatPaidMessageRenderer;
  if (r && r.id) {
    const amount = ytPlain(r.purchaseAmountText);
    return base(r, { notice: "super", ec: ytArgb(r.bodyBackgroundColor), sysText: (ytPlain(r.authorName) || "?") + " sent " + amount, parts: ytText(r.message && r.message.runs) });
  }
  // Super Sticker
  r = item.liveChatPaidStickerRenderer;
  if (r && r.id) return base(r, { notice: "super", ec: ytArgb(r.backgroundColor), sysText: (ytPlain(r.authorName) || "?") + " sent a Super Sticker " + ytPlain(r.purchaseAmountText) });
  // New member / membership milestone
  r = item.liveChatMembershipItemRenderer;
  if (r && r.id) {
    const who = ytPlain(r.authorName) || "?", sub = ytPlain(r.headerSubtext), pri = ytPlain(r.headerPrimaryText);
    return base(r, { notice: "sub", sysText: pri ? who + ": " + pri : who + ": " + (sub || "became a member"), parts: ytText(r.message && r.message.runs) });
  }
  // Gifted memberships: one announcement for the whole gift
  r = item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer;
  if (r && r.id) {
    const h = r.header && r.header.liveChatSponsorshipsHeaderRenderer;
    const text = h && ytPlain(h.primaryText);
    return base(Object.assign({}, r, { authorName: h && h.authorName, authorBadges: h && h.authorBadges }), { notice: "gift", sysText: text ? ytPlain(h.authorName) + " " + text : (ytPlain(h && h.authorName) || "Someone") + " gifted memberships" });
  }
  r = item.liveChatTextMessageRenderer;
  if (!r || !r.id) return null;
  const parts = ytText(r.message && r.message.runs);
  if (!parts.length) return null;
  return base(r, { parts });
}

const ytResolveCache = new Map();   // input -> { r, t }: a reload or a second viewer skips the slow lookup
// One SSE connection from the page = one polling loop. Stops when the page disconnects.
// One polling loop per YouTube stream, shared by everybody watching it (a website with 20 viewers of the same
// streamer asks YouTube once a second, not 20 times). A newcomer gets the current status and the last few messages.
const ytRooms = new Map();
function ytStream(req, res, input) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  if (req.socket) req.socket.setNoDelay(true);        // send each message the moment it arrives
  const key = String(input || "").trim().toLowerCase();
  let room = ytRooms.get(key);
  if (!room) { room = ytRoom(key, input); ytRooms.set(key, room); }
  const keep = setInterval(() => { try { res.write(": keep-alive\n\n"); } catch (e) {} }, 15000);
  room.join(res);
  req.on("close", () => { clearInterval(keep); room.leave(res); });
}
function ytRoom(key, input) {
  const subs = new Set(), recent = [];
  let closed = false, timer = null, idle = null, lastStatus = null, lastChannel = null;
  const write = (res, event, data) => { try { res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); } catch (e) {} };
  const send = (event, data) => {
    if (event === "status") lastStatus = data; else if (event === "channel") lastChannel = data;
    else if (event === "message") { recent.push(data); if (recent.length > Math.max(YT_BACKLOG, 5)) recent.shift(); }
    subs.forEach((r) => write(r, event, data));
  };
  const status = (state, detail) => send("status", { state, detail });
  const stop = () => { closed = true; clearTimeout(timer); clearTimeout(idle); if (ytRooms.get(key) === room) ytRooms.delete(key); };
  const room = {
    join(res) {
      clearTimeout(idle);
      subs.add(res);
      if (lastChannel) write(res, "channel", lastChannel);
      if (lastStatus) write(res, "status", lastStatus);
      if (lastStatus && lastStatus.state === "connected") recent.forEach((m) => write(res, "message", m));
    },
    leave(res) {
      subs.delete(res);
      if (!subs.size) { clearTimeout(idle); idle = setTimeout(stop, 20000); }       // a quick reload reuses the running loop
    }
  };
  const seen = new Set();
  const emit = (actions) => (actions || []).forEach((a) => {
    const del = ytDeletion(a);                         // a moderator removed a message or a person's messages
    if (del) { send("delete", del); return; }
    const m = ytAction(a);
    if (m && !seen.has(m.id)) { seen.add(m.id); if (seen.size > 5000) seen.clear(); send("message", m); }
  });
  (async () => {
    let fails = 0, session = null, resolved = null;
    while (!closed) {
      try {
        if (!session) {
          status("connecting");
          const hit = ytResolveCache.get(input);
          const fromCache = !!(hit && Date.now() - hit.t < 600000);
          resolved = fromCache ? hit.r : await ytResolve(input);
          try { session = await ytSession(resolved.videoId, resolved.direct); }
          catch (e2) {
            if (!fromCache) throw e2;
            ytResolveCache.delete(input);       // the cached stream ended: look up again right away
            resolved = await ytResolve(input);
            session = await ytSession(resolved.videoId, resolved.direct);
          }
          if (!resolved.direct) { ytResolveCache.set(input, { r: resolved, t: Date.now() }); if (ytResolveCache.size > 500) ytResolveCache.clear(); }
          if (!resolved.channelId) {   // best effort, only used for the channel's 7TV emotes
            ytGet(YT_ORIGIN + "/watch?v=" + resolved.videoId).then((h) => {
              const id = matchFirst(h, /"channelId":"(UC[\w-]{22})"/);
              if (id) send("channel", { channelId: id });
            }).catch(() => {});
          } else send("channel", { channelId: resolved.channelId });
          status("connected", resolved.videoId);
          emit(YT_BACKLOG ? session.actions.slice(-YT_BACKLOG) : []);   // only the last few old messages: live chat starts right away
          session.actions = [];
        }
        if (!session.cont) { status("closed", "Live chat ended"); break; }
        const t0 = Date.now();
        let lc;
        try { lc = await ytFetch(session, session.cont.token); }
        catch (err) {      // the "all messages" view failed: fall back to the page's default view instead of giving up
          if (session.cont.all && session.fallback) { log("youtube: all-messages view failed (" + err.message + "), using the default view"); session.cont = session.fallback; session.fallback = null; continue; }
          throw err;
        }
        fails = 0;
        emit(lc.actions);
        let next = nextContinuation(lc.continuations);
        if (!next && session.cont.all && session.fallback) { log("youtube: all-messages view gave no next step, using the default view"); next = session.fallback; session.fallback = null; }
        if (!next) { status("closed", "Live chat ended"); break; }
        session.cont = next;
        // YouTube suggests waiting 5-10 s between asks, which is where most of the delay comes from.
        // Ask again about once a second instead (counted from when the last ask started).
        await new Promise((ok) => { timer = setTimeout(ok, Math.max(0, YT_POLL_MS - (Date.now() - t0))); });
      } catch (e) {
        if (closed) break;
        fails++;
        log("youtube:", e.message); ytNote("stream: " + e.message);
        status("error", e.message);
        if (e.typo && !e.keepTrying) { status("closed", e.message); break; }                // typo: retrying cannot help
        const notLive = !!e.keepTrying || /not live|no live chat/.test(e.message);          // wait for the stream to start
        if (notLive && !e.typo) status("error", e.message + ", checking again " + (fails <= 5 ? "in a few seconds" : "every 20 s"));
        session = fails % 5 === 0 ? null : session;           // every 5th failure start over from scratch
        if (!session || !session.cont) session = null;
        await new Promise((ok) => { timer = setTimeout(ok, notLive ? (fails <= 5 ? 3000 : 20000) : Math.min(30000, 2000 * fails)); });
      }
    }
    const wasClosed = closed;
    stop();
    if (!wasClosed) subs.forEach((r) => { try { r.end(); } catch (e) {} });
  })();
  return room;
}

// ------------------------------------------------------------------ Kick
// kick.com/api/v2/channels/<name> returns the chatroom ID, but Kick's Cloudflare blocks plain
// programs, so we try several ways in turn and remember the answer in kick-cache.json.
let cache = {};
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch (e) { /* first run */ }
function saveCache() { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1)); } catch (e) { /* read-only folder is fine */ } }

function run(cmd, args, timeout) {
  return new Promise((ok, no) => execFile(cmd, args, { timeout: timeout || 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out) => err ? no(new Error(path.basename(cmd) + (err.code === "ENOENT" ? " not installed" : " failed" + (err.code ? " (exit " + err.code + ")" : "")))) : ok(String(out))));
}
const methods = {
  async node(url) {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", "Accept-Language": "en-US,en;q=0.9" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  },
  async powershell(url) {
    if (process.platform !== "win32") throw new Error("not windows");
    const script = "$ProgressPreference='SilentlyContinue';(Invoke-WebRequest -UseBasicParsing -Uri '" + url + "' -Headers @{'Accept'='application/json'} -UserAgent '" + UA + "').Content";
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  },
  async curl(url) {
    return run(process.platform === "win32" ? "curl.exe" : "curl", ["-sS", "-L", "--fail", "--max-time", "15", "-A", UA, "-H", "Accept: application/json", url]);
  }
};
async function kickLookup(slug) {
  const url = KICK_ORIGIN + "/api/v2/channels/" + encodeURIComponent(slug);
  const errors = [];
  for (const name of ["node", "powershell", "curl"]) {
    try {
      const d = JSON.parse(await methods[name](url));
      if (d && d.chatroom && d.chatroom.id) {
        return {
          slug: d.slug || slug,
          chatroomId: String(d.chatroom.id),
          userId: String(d.user_id || (d.user && d.user.id) || ""),
          profilePic: (d.user && d.user.profile_pic) || null,
          subBadges: (d.subscriber_badges || []).map((b) => ({ months: b.months, url: b.badge_image && b.badge_image.src })).filter((b) => b.url && b.months != null),
          via: name
        };
      }
      errors.push(name + ": channel not found");
    } catch (e) { errors.push(name + ": " + (e.message || e).toString().split("\n")[0]); }
  }
  const err = new Error(errors.join(" | "));
  err.tried = errors;
  throw err;
}
async function kickChannel(slugIn) {
  const slug = String(slugIn || "").toLowerCase().replace(/_/g, "-");
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error("bad channel name");
  const hit = cache[slug];
  if (hit && hit.chatroomId) return Object.assign({ cached: true }, hit);
  const d = await kickLookup(slug);
  cache[slug] = d; saveCache();
  log("kick:", slug, "->", d.chatroomId, "(via " + d.via + ")");
  return d;
}

// ------------------------------------------------------------------ TikTok
// TikTok has no public chat feed. The community library "tiktok-live-connector" speaks TikTok's internal
// live protocol. It is the one thing here that needs "npm install" (start.bat does that for you).
let tiktokLib = null;
async function loadTiktok() {
  if (tiktokLib) return tiktokLib;
  let m;
  if (PACKAGED && !process.env.TIKTOK_MODULE) m = require("tiktok-live-connector");     // a literal require lets the app builder include the library
  else m = await import(process.env.TIKTOK_MODULE || "tiktok-live-connector");
  const lib = m.default && !m.TikTokLiveConnection && !m.WebcastPushConnection ? m.default : m;
  const Conn = lib.TikTokLiveConnection || lib.WebcastPushConnection;
  if (!Conn) throw new Error("tiktok-live-connector has an unexpected shape");
  return (tiktokLib = { Conn });
}
function tiktokEmoteUrl(e) {
  const img = (e && (e.emote && e.emote.image || e.image)) || null;
  if (!img) return null;
  return img.imageUrl || (img.imageUrlList && img.imageUrlList[0]) || (img.urlListList && img.urlListList[0]) || null;
}
let tiktokSamples = 0;
function tiktokMessage(d) {
  if (tiktokSamples < 3) { tiktokSamples++; try { log("tiktok chat event sample:", JSON.stringify(d).slice(0, 600)); } catch (e) { /* circular */ } }
  const text = typeof d.comment === "string" ? d.comment : typeof d.content === "string" ? d.content : typeof d.text === "string" ? d.text : "";
  const u = d.user || d.sender || d;
  const name = u.nickname || u.uniqueId || u.displayName || u.username || "TikTok user";
  if (!text && !(d.emotes && d.emotes.length) || !name) return null;
  const parts = [];
  const em = (d.emotes || []).map((e) => ({ at: Number(e.placeInComment) || 0, url: tiktokEmoteUrl(e), name: (e.emote && e.emote.emoteId) || "emote" })).filter((e) => e.url).sort((a, b) => a.at - b.at);
  let last = 0;
  em.forEach((e) => {                                   // TikTok sends sticker emotes as a position inside the comment text
    const at = Math.min(Math.max(e.at, last), text.length);
    if (at > last) parts.push({ type: "text", value: text.slice(last, at) });
    parts.push({ type: "emote", name: e.name, url: e.url });
    last = at;
  });
  if (last < text.length) parts.push({ type: "text", value: text.slice(last) });
  if (!parts.length) return null;
  const badges = [];
  if (u.isModerator) badges.push({ kind: "mod" });
  if (u.isSubscriber) badges.push({ kind: "sub" });
  return {
    id: "tiktok-" + (d.msgId || (u.userId || name) + "-" + (d.createTime || Date.now()) + "-" + text.length),
    platform: "tiktok",
    username: name,
    userId: String(u.userId || ""),
    badges,
    parts,
    timestamp: Number(d.createTime) > 1e12 ? Number(d.createTime) : Date.now()
  };
}
function tiktokStream(req, res, user) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  if (req.socket) req.socket.setNoDelay(true);
  let closed = false, conn = null, timer = null;
  const send = (event, data) => { if (!closed) res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); };
  const status = (state, detail) => send("status", { state, detail });
  const keep = setInterval(() => { if (!closed) res.write(": keep-alive\n\n"); }, 15000);
  const stop = () => { closed = true; clearTimeout(timer); clearInterval(keep); try { conn && conn.disconnect(); } catch (e) { /* already gone */ } };
  req.on("close", stop);
  const name = String(user || "").replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9_.]{2,24}$/.test(name)) { status("closed", "Not a valid TikTok username"); return res.end(); }
  const later = (ms) => new Promise((ok) => { timer = setTimeout(ok, ms); });
  (async () => {
    let lib;
    try { lib = await loadTiktok(); }
    catch (e) {
      log("tiktok:", e.message);
      status("closed", /Cannot find|ERR_MODULE_NOT_FOUND|not found/i.test(e.message) ? "TikTok add-on not installed: run npm install in the multichat folder" : e.message);
      return res.end();
    }
    while (!closed) {
      try {
        status("connecting");
        conn = new lib.Conn(name);
        conn.on("chat", (d) => { const m = tiktokMessage(d); if (m) send("message", m); });
        const ended = new Promise((ok) => { conn.on("disconnected", ok); conn.on("streamEnd", ok); });
        conn.on("error", (e) => log("tiktok error:", e && e.message || e));
        await conn.connect();
        status("connected", "@" + name);
        await ended;
        if (closed) break;
        status("error", "disconnected, retrying");
        await later(5000);
      } catch (e) {
        if (closed) break;
        const msg = (e && (e.message || e.name)) || String(e);
        log("tiktok:", name, msg);
        const offline = /offline|not live|UserOffline|LIVE has ended|isn't online/i.test((e && e.name) + " " + msg);
        status("error", offline ? "@" + name + " is not live, checking again every 30 s" : msg.slice(0, 160));
        await later(offline ? 30000 : 15000);
      }
    }
    if (!closed) res.end();
  })();
}

// ------------------------------------------------------------------ Downloads (website only)
// The Windows / Mac download is built from the files this server is running, so it is always the same
// version as the website. Tiny zip writer, no packages needed.
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const zl = require("zlib"), parts = [], cd = []; let off = 0;
  for (const f of files) {
    const nm = Buffer.from(f.name), comp = zl.deflateRawSync(f.data), crc = crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031E, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(nm.length, 28);
    ch.writeUInt32LE(((f.mode || 0o644) << 16) >>> 0, 38); ch.writeUInt32LE(off, 42);
    cd.push(ch, nm); off += 30 + nm.length + comp.length;
  }
  const cdb = Buffer.concat(cd), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, end]);
}
const DOWNLOADS = { "/download/JustGamingChat-Windows.zip": ["server.js", "multichat.html", "alerts.html", "favicon.svg", "package.json", "README.txt", "start.bat"],
                    "/download/JustGamingChat-Mac.zip": ["server.js", "multichat.html", "alerts.html", "favicon.svg", "package.json", "README.txt", "start.command", "start.sh"] };
const zipCache = {};
function downloadZip(pathname) {
  if (zipCache[pathname]) return zipCache[pathname];
  const names = DOWNLOADS[pathname], files = names.map((n) => {
    let data = fs.readFileSync(path.join(__dirname, n));
    if (n === "multichat.html") data = Buffer.from(data.toString("utf8").split("__ORIGIN__").join("http://localhost:3000"));
    return { name: "multichat/" + n, data, mode: /\.(sh|command)$/.test(n) ? 0o755 : 0o644 };
  });
  return (zipCache[pathname] = makeZip(files));
}


// ------------------------------------------------------------------ About / Privacy / Terms pages
const SITE_UPDATED = "December 27, 2026";
const SITE_CONTACT = "https://www.youtube.com/@Justgamingnow12";
const SITE_PAGES = {
  "/about": ["About JustGamingChat", "Free multi chat box for streamers: Twitch, YouTube, Kick and TikTok chat in one OBS overlay.", `
<p>JustGamingChat is a free chat box for streamers. It puts your Twitch, YouTube, Kick and TikTok live chat in one list that you add to OBS, Streamlabs or any other streaming program as a browser source. You type your channel names, copy the link and paste it in. There is nothing to install and no account to make.</p>
<h2>What it does</h2>
<ul>
<li>Shows Twitch, YouTube, Kick and TikTok chat together, with the platform logo next to each name.</li>
<li>Shows 7TV emotes and name paints, platform badges, and the colors chatters chose.</li>
<li>Shows Twitch subs, gifted subs and raids, and YouTube Super Chats and memberships.</li>
<li>Lets you change the size, font, colors, background, animations, alignment and more, and remembers your choices.</li>
<li>Removes messages a moderator deletes, with a short animation.</li>
</ul>
<h2>Who made it</h2>
<p>JustGamingChat was made by <a href="${SITE_CONTACT}" target="_blank" rel="noopener noreferrer">JustGamingNow12</a>. It is a hobby project and it is still growing, so some things can break. If something does, tell the maker through the channel link.</p>
<h2>Thanks to</h2>
<p>7TV for emotes and name paints, ivr.fi for Twitch badge data, and the open-source tiktok-live-connector library for TikTok chat. This site is not affiliated with or endorsed by Twitch, YouTube, Google, Kick, TikTok or 7TV. All names and logos belong to their owners.</p>
<h2>More</h2>
<p><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · <a href="/">Back to the chat box</a></p>`],
  "/privacy": ["Privacy Policy", "How JustGamingChat handles your information.", `
<p>Last updated: ${SITE_UPDATED}</p>
<p>JustGamingChat ("the site") is a free tool that shows live chat from Twitch, YouTube, Kick and TikTok. This page explains what information is involved. We keep it short and plain.</p>
<h2>What we do not do</h2>
<ul>
<li>There are no accounts, no logins and no passwords.</li>
<li>We do not use advertising, tracking or analytics tools, and we do not sell information.</li>
<li>We do not store chat messages. Chat passes through to your screen, and the server only holds the last few messages in memory for a moment so a page reload can pick up where it left off.</li>
</ul>
<h2>What the site receives</h2>
<ul>
<li><b>Channel names and settings.</b> The names you type (for example a Twitch or YouTube channel) are used to connect to that chat. They are part of the link you copy, so anyone who has your link can see them.</li>
<li><b>Your IP address.</b> The server uses it to limit how many chats one visitor can open so the free service is not overloaded. It is kept only in the server's memory while you are connected and is not saved in a database.</li>
<li><b>Lookups.</b> The server remembers channel IDs it has looked up (for example Kick channels) to speed things up.</li>
<li><b>Server logs.</b> Our web host (Render) may keep ordinary server logs, such as IP addresses and requested pages, under its own policy.</li>
</ul>
<h2>What is saved in your browser</h2>
<p>The site saves your menu choices and some downloaded lists (emote, badge and name-paint data) in your browser's local storage so it loads faster next time. You can clear this at any time with "Reset all saved settings" in the menu or by clearing your browser's site data. The site does not set cookies of its own.</p>
<h2>Other services your chat uses</h2>
<p>To show chat, your browser or our server connects to other services: Twitch, YouTube, Kick, TikTok, 7TV (7tv.io), ivr.fi, and Google Fonts if you pick one of the Google fonts. Twitch and Kick chat connects straight from your browser, so those services see your IP address as with any website. YouTube and TikTok chat is read by our server and passed on to you. Each of those services has its own privacy policy, and we do not control them.</p>
<h2>Text to speech</h2>
<p>If you turn on "Read chat out loud", the text of each chat message that is read (and the sender's name, if you chose that) is sent from your browser to the StreamElements text-to-speech service to be turned into audio. If that service is unavailable, your device's own built-in voice is used instead. Nothing is sent when text to speech is off.</p>
<h2>Human check (reCAPTCHA)</h2>
<p>When you press the button to copy your chat or alert link, you may be asked to pass a Google reCAPTCHA check to keep out bots. reCAPTCHA is run by Google; it may use cookies and collect information such as your IP address and how you interact with the page, and it is covered by the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a> and <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">Terms of Service</a>. After you pass, your browser remembers it for 30 days. Chat overlay links used in OBS are not checked.</p>
<h2>Twitch alert box and login</h2>
<p>If you use the alert box and choose "Log in with Twitch", Twitch sends a login token to your browser (read-only permissions for followers, subscriptions, bits and channel point redeems). The token is kept in your browser's local storage and, if you copy the alert box link, inside that link. Our server never receives or stores it. Your browser talks to Twitch directly to receive your alerts. Log out on the alert page to remove it from your browser, and revoke access at any time in your Twitch account settings under Connections.</p>
<h2>Children</h2>
<p>The site is not meant for children under 13 and does not ask for personal information.</p>
<h2>Changes and contact</h2>
<p>We may update this page, and the date above will change when we do. Questions: contact JustGamingNow12 through <a href="${SITE_CONTACT}" target="_blank" rel="noopener noreferrer">his YouTube channel</a>.</p>
<p><a href="/about">About</a> · <a href="/terms">Terms of Service</a> · <a href="/">Back to the chat box</a></p>`],
  "/updates": ["Updates", "What's new in JustGamingChat: new features and fixes.", `
<h1>Updates</h1>
<p>What is new in JustGamingChat. Newest first. The site is in beta, so things change often.</p>
<h2>December 27, 2026</h2>
<ul>
<li>Simplified setup: three ready-made styles (Smooth Butter, Clean, Fade) instead of lots of options, with a live preview. Size, font and platform logos can still be changed.</li>
<li>The reCAPTCHA check now happens when you press the copy button ("Verify to copy"), not when you open the site. OBS overlay links are never checked.</li>
<li>Text to speech for Twitch, YouTube, Kick and TikTok chat, with the StreamElements Brian voice (and other voices), volume, speed, and options to say names and skip commands and bots.</li>
<li>The download option was removed from the website.</li>
</ul>
<h2>December 26, 2026</h2>
<ul>
<li>New Twitch Alert Box at /alerts: follows, subs, gifted subs, bits, raids and channel point redeems, with customizable text, pictures, sounds and animations, test buttons, and a browser source link for OBS.</li>
<li>Works with just your Twitch name, or log in with Twitch for follows and channel point redeems.</li>
<li>Fixed Center layout when platform logos are turned off.</li>
</ul>
<h2>December 24, 2026</h2>
<ul>
<li>New Center layout: names on the left, messages on the right, like Streamlabs. Logos and names are smaller and closer together.</li>
<li>The "slide in from right" animation is faster and fades in.</li>
<li>Subs, gifted subs, raids and Super Chats are hidden in Center layout because they looked wrong there.</li>
<li>Added About, Privacy Policy, Terms of Service and this Updates page.</li>
<li>The main page is shorter and wider. The look options are in a "Customize" section.</li>
</ul>
<h2>December 21 to 23, 2026</h2>
<ul>
<li>Deleted messages by moderators now play a removal animation (Twitch, YouTube and Kick).</li>
<li>Better search results: page title, description and a sitemap.</li>
<li>Font, text colour, newest-message-on-top, left and right alignment, chat background colour, and remembered settings.</li>
<li>"Loading Fix" option and fade-out timer for old messages.</li>
<li>Twitch subs, gifted subs and raids. YouTube Super Chats, Super Stickers and memberships.</li>
<li>YouTube channel lookup is faster and more reliable, and finds the right live stream.</li>
<li>7TV emotes for YouTube, Kick and TikTok chat.</li>
</ul>
<p><a href="/about">About</a> · <a href="/privacy">Privacy Policy</a> · <a href="/">Back to the chat box</a></p>`],
  "/terms": ["Terms of Service", "The rules for using JustGamingChat.", `
<p>Last updated: ${SITE_UPDATED}</p>
<p>By using JustGamingChat ("the site") you agree to these terms. If you do not agree, please do not use the site.</p>
<h2>The service</h2>
<p>The site is a free tool that shows live chat from Twitch, YouTube, Kick and TikTok in one overlay. It is provided "as is" and "as available", with no promise that it will always work, be free of errors, or be available. Features can change or stop at any time. It depends on other services (Twitch, YouTube, Kick, TikTok, 7TV and others) that can change or block access without warning.</p>
<h2>Your use</h2>
<ul>
<li>Follow the terms and rules of the platforms whose chat you show.</li>
<li>Do not overload, attack, scrape or try to get around the limits of the site.</li>
<li>Do not use the site for anything unlawful, or to harass, harm or spy on people.</li>
<li>You are responsible for the channels you connect and for what you show on your stream.</li>
</ul>
<h2>Chat content</h2>
<p>Chat messages, names, emotes and badges belong to the people and services that created them. The site only displays them. We do not review or control chat content.</p>
<h2>No affiliation</h2>
<p>The site is not affiliated with or endorsed by Twitch, YouTube, Google, Kick, TikTok or 7TV. Their names and logos belong to their owners.</p>
<h2>Limit of liability</h2>
<p>To the fullest extent the law allows, the maker of the site is not liable for any loss or damage that comes from using it or from it not working, including problems on your stream. Using the site is at your own risk.</p>
<h2>Changes and contact</h2>
<p>We may change these terms, and the date above will change when we do. Using the site after a change means you accept the new terms. Questions: contact JustGamingNow12 through <a href="${SITE_CONTACT}" target="_blank" rel="noopener noreferrer">his YouTube channel</a>.</p>
<p><a href="/about">About</a> · <a href="/privacy">Privacy Policy</a> · <a href="/">Back to the chat box</a></p>`]
};
const SITE_PAGE_CACHE = {};
function sitePage(pathname, origin) {
  const key = pathname + "|" + origin;
  if (SITE_PAGE_CACHE[key]) return SITE_PAGE_CACHE[key];
  const p = SITE_PAGES[pathname], title = p[0] + " | JustGamingChat";
  const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>" + title + '</title><meta name="description" content="' + p[1] + '"><link rel="canonical" href="' + origin + pathname + '">' +
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#0d0d14">' +
    "<style>body{margin:0;background:radial-gradient(1200px 600px at 50% -10%,#2a1a55,#0d0d14 60%);color:#e8e8ee;font:16px/1.65 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}" +
    "main{max-width:720px;margin:0 auto;padding:36px 20px 60px}h1{font-size:30px;margin:6px 0 14px}h2{font-size:19px;margin:28px 0 6px;color:#fff}" +
    "a{color:#a592ff}ul{padding-left:22px}li{margin:4px 0}header a.brand{display:inline-flex;align-items:center;gap:10px;font-weight:800;color:#fff;text-decoration:none;font-size:18px}" +
    "header img{width:34px;height:34px}footer{margin-top:40px;font-size:13px;opacity:.65}</style></head><body><main>" +
    '<header><a class="brand" href="/"><img src="/favicon.svg" alt="">JustGamingChat</a></header><h1>' + p[0] + "</h1>" + p[2] +
    '<footer>Made by <a href="' + SITE_CONTACT + '" target="_blank" rel="noopener noreferrer">JustGamingNow12</a></footer></main></body></html>';
  return (SITE_PAGE_CACHE[key] = Buffer.from(html));
}
const RECAPTCHA_SITE = String(process.env.RECAPTCHA_SITE_KEY || "6LcenFIuAAAAAPkf8oziTF9Mb2QAp857q619OFH_").replace(/[^\w-]/g, ""), RECAPTCHA_SECRET = String(process.env.RECAPTCHA_SECRET_KEY || "").trim();
const GATE_JS = '(function () {\n  var KEY = "__SITEKEY__", PASS = "jgc-human-v1", DAYS = 30;\n  function passed() { try { return Number(localStorage.getItem(PASS)) > Date.now(); } catch (e) { return false; } }\n  var box = null, widget = null, msg = null, wrap = null, frame = null, after = null, loaded = false;\n  function close() { if (box) { box.remove(); box = null; } document.documentElement.style.overflow = ""; }\n  function build(previewUrl) {\n    box = document.createElement("div");\n    box.setAttribute("style", "position:fixed;inset:0;z-index:2147483647;background:rgba(8,8,14,.9);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;font:15px/1.5 system-ui,sans-serif;color:#eee");\n    box.addEventListener("click", function (e) { if (e.target === box) close(); });\n    var card = document.createElement("div");\n    card.setAttribute("style", "background:#171722;border:1px solid #3a3a48;border-radius:14px;padding:22px;width:100%;max-width:460px;text-align:center");\n    var h = document.createElement("div"); h.textContent = "Verify to copy"; h.setAttribute("style", "font-size:19px;font-weight:700;margin-bottom:4px");\n    var p = document.createElement("div"); p.textContent = "Please confirm you are not a robot. Then your link is copied."; p.setAttribute("style", "opacity:.8;margin-bottom:12px;font-size:14px");\n    card.appendChild(h); card.appendChild(p);\n    if (previewUrl) {\n      var pl = document.createElement("div"); pl.textContent = "This is how your chat will look:"; pl.setAttribute("style", "font-size:13px;opacity:.75;margin-bottom:6px;text-align:left");\n      frame = document.createElement("iframe"); frame.src = previewUrl; frame.title = "Preview of your chat";\n      frame.setAttribute("style", "width:100%;height:210px;border:1px solid #3a3a48;border-radius:10px;background:#18181b;margin-bottom:14px;display:block");\n      card.appendChild(pl); card.appendChild(frame);\n    }\n    wrap = document.createElement("div"); wrap.setAttribute("style", "display:flex;justify-content:center;min-height:78px");\n    msg = document.createElement("div"); msg.setAttribute("style", "margin-top:10px;font-size:13px;color:#ff8a8a;min-height:18px");\n    var x = document.createElement("button"); x.textContent = "Cancel"; x.setAttribute("style", "margin-top:8px;background:none;border:0;color:#9d8bff;cursor:pointer;font:inherit"); x.onclick = close;\n    card.appendChild(wrap); card.appendChild(msg); card.appendChild(x); box.appendChild(card);\n    (document.body || document.documentElement).appendChild(box); document.documentElement.style.overflow = "hidden";\n  }\n  function render() {\n    try {\n      widget = grecaptcha.render(wrap, { sitekey: KEY, theme: "dark", callback: function (tok) {\n        msg.textContent = "";\n        fetch("/api/captcha", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: tok }) })\n          .then(function (r) { return r.json(); })\n          .then(function (d) { if (d && d.ok) { try { localStorage.setItem(PASS, String(Date.now() + DAYS * 864e5)); } catch (e) {} var f = after; after = null; close(); if (f) f(); } else { msg.textContent = "That did not work. Please try again."; grecaptcha.reset(widget); } })\n          .catch(function () { msg.textContent = "Could not reach the site. Please try again."; grecaptcha.reset(widget); });\n      }, "expired-callback": function () { msg.textContent = "Expired. Please tick the box again."; } });\n    } catch (e) { msg.textContent = "The check could not load. Please reload the page."; }\n  }\n  window.__jgcCaptcha = function () { loaded = true; if (box && wrap) render(); };\n  window.jgcHuman = {\n    needed: function () { return !!KEY && !passed(); },\n    ask: function (cb, previewUrl) {\n      if (!this.needed()) { cb(); return; }\n      after = cb; if (box) close(); build(previewUrl);\n      if (window.grecaptcha && grecaptcha.render) render();\n      else if (!document.getElementById("jgc-rc")) {\n        var s = document.createElement("script"); s.id = "jgc-rc"; s.async = true; s.defer = true;\n        s.src = "https://www.google.com/recaptcha/api.js?onload=__jgcCaptcha&render=explicit";\n        s.onerror = function () { if (msg) msg.textContent = "The check could not load. Turn off ad/privacy blockers for this site and reload."; };\n        document.head.appendChild(s);\n      }\n    }\n  };\n})();\n';
// ------------------------------------------------------------------ HTTP
const PAGE = path.join(__dirname, "multichat.html");
let pageCache = {};
function originOf(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost").split(",")[0].trim();
  const proto = PUBLIC ? (String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() === "http" ? "http" : "https") : "http";
  return /^[\w.-]+(:\d{1,5})?$/.test(host) ? proto + "://" + host : "http://localhost";
}
const STATIC = { "/og.png": ["image/png", "og.png"], "/favicon.svg": ["image/svg+xml", "favicon.svg"] };
const ipStreams = new Map(), ipLookups = new Map();
let allStreams = 0;
function clientIp(req) {         // behind a web host's proxy the real visitor is in X-Forwarded-For
  const xf = PUBLIC && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req.socket.remoteAddress || "?";
}
function deny(res, code, msg) { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "30" }); res.end(JSON.stringify({ error: msg })); return false; }
function admitStream(req, res) {   // true = go ahead. Counts the stream until the connection closes.
  if (!PUBLIC) return true;
  const ip = clientIp(req), n = ipStreams.get(ip) || 0;
  if (n >= MAX_STREAMS_IP) return deny(res, 429, "too many open chats from your address");
  if (allStreams >= MAX_STREAMS_ALL) return deny(res, 503, "server is full, try again in a minute");
  ipStreams.set(ip, n + 1); allStreams++;
  let freed = false;
  res.on("close", () => { if (freed) return; freed = true; allStreams--; const k = (ipStreams.get(ip) || 1) - 1; if (k) ipStreams.set(ip, k); else ipStreams.delete(ip); });
  return true;
}
function admitLookup(req, res) {
  if (!PUBLIC) return true;
  const ip = clientIp(req), now = Date.now(), e = ipLookups.get(ip);
  if (!e || now - e.t > 60000) { ipLookups.set(ip, { t: now, n: 1 }); return true; }
  if (++e.n > MAX_LOOKUPS_IP) return deny(res, 429, "too many lookups, wait a minute");
  return true;
}
setInterval(() => { const now = Date.now(); ipLookups.forEach((e, k) => { if (now - e.t > 60000) ipLookups.delete(k); }); }, 60000).unref();
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    if (STATIC[u.pathname]) {
      try { const b = fs.readFileSync(path.join(__dirname, STATIC[u.pathname][1])); res.writeHead(200, { "Content-Type": STATIC[u.pathname][0], "Cache-Control": "public, max-age=86400" }); return res.end(b); }
      catch (e) { return json(404, { error: "not found" }); }
    }
    if (false && DOWNLOADS[u.pathname]) {   // website downloads are switched off
      try { const z = downloadZip(u.pathname); res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": z.length, "Content-Disposition": 'attachment; filename="' + u.pathname.split("/").pop() + '"', "Cache-Control": "public, max-age=300" }); return res.end(z); }
      catch (e) { return json(404, { error: "download not available" }); }
    }
    if (u.pathname === "/robots.txt") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("User-agent: *\nAllow: /\nSitemap: " + originOf(req) + "/sitemap.xml\n"); }
    if (u.pathname === "/sitemap.xml") { res.writeHead(200, { "Content-Type": "application/xml" }); return res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + originOf(req) + '/</loc></url><url><loc>' + originOf(req) + '/alerts</loc></url>' + Object.keys(SITE_PAGES).map(function (k) { return '<url><loc>' + originOf(req) + k + '</loc></url>'; }).join('') + '</urlset>\n'); }
    const sp = u.pathname.replace(/\.html$/, "").replace(/\/$/, "");
    if (SITE_PAGES[sp] && u.pathname !== "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" }); return res.end(sitePage(sp, originOf(req))); }
    if (/^\/google[0-9a-f]{16}\.html$/.test(u.pathname)) {       // Google Search Console ownership file
      try { const b = fs.readFileSync(path.join(__dirname, u.pathname.slice(1))); res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" }); return res.end(b); } catch (e) { /* not there: fall through to 404 */ }
    }
    if (u.pathname === "/healthz") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("ok"); }
    if (TOKEN && u.pathname.startsWith("/api/") && u.pathname !== "/api/ping" && u.searchParams.get("token") !== TOKEN) return deny(res, 401, "missing or wrong token");
    if (u.pathname === "/" || u.pathname === "/multichat.html") {
      const origin = originOf(req);                       // absolute address for share previews / search engines
      if (!pageCache[origin]) {
        const verify = (process.env.GOOGLE_SITE_VERIFICATION ? '<meta name="google-site-verification" content="' + String(process.env.GOOGLE_SITE_VERIFICATION).replace(/[^\w-]/g, "") + '">' : "") + (process.env.BING_SITE_VERIFICATION ? '<meta name="msvalidate.01" content="' + String(process.env.BING_SITE_VERIFICATION).replace(/[^\w-]/g, "") + '">' : "");
        const raw = Buffer.from(fs.readFileSync(PAGE, "utf8").split("__ORIGIN__").join(origin).replace("<!--__VERIFY__-->", verify));
        if (Object.keys(pageCache).length > 20) pageCache = {};
        pageCache[origin] = { raw, gz: require("zlib").gzipSync(raw, { level: 9 }), etag: '"' + require("crypto").createHash("sha1").update(raw).digest("hex").slice(0, 16) + '"' };
      }
      const gz = /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""));
      const hdr = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", Vary: "Accept-Encoding", ETag: pageCache[origin].etag };
      if (req.headers["if-none-match"] === pageCache[origin].etag) { res.writeHead(304, { ETag: hdr.ETag, "Cache-Control": "no-cache", Vary: "Accept-Encoding" }); return res.end(); }   // unchanged page: nothing to send
      if (u.search) hdr["X-Robots-Tag"] = "noindex";      // overlay links (with settings) stay out of search results
      if (gz) hdr["Content-Encoding"] = "gzip";
      res.writeHead(200, hdr);
      return res.end(gz ? pageCache[origin].gz : pageCache[origin].raw);
    }
    if (u.pathname === "/gate.js") {                       // human check (reCAPTCHA); empty when no keys are configured
      const sk = RECAPTCHA_SITE && RECAPTCHA_SECRET ? RECAPTCHA_SITE : "";
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(GATE_JS.split("__SITEKEY__").join(sk));
    }
    if (u.pathname === "/api/captcha" && req.method === "POST") {
      if (!RECAPTCHA_SITE || !RECAPTCHA_SECRET) return json(200, { ok: true });
      if (!admitLookup(req, res)) return;
      let body = ""; req.on("data", (c) => { body += c; if (body.length > 20000) req.destroy(); });
      req.on("end", async () => {
        try {
          const tok = String(JSON.parse(body).token || "").slice(0, 4000);
          const r = await fetch(process.env.RECAPTCHA_VERIFY_URL || "https://www.google.com/recaptcha/api/siteverify", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "secret=" + encodeURIComponent(RECAPTCHA_SECRET) + "&response=" + encodeURIComponent(tok) + "&remoteip=" + encodeURIComponent(clientIp(req)) });
          const d = await r.json(); json(200, { ok: !!d.success });
        } catch (e) { json(200, { ok: false }); }
      });
      return;
    }
    if (u.pathname === "/alerts" || u.pathname === "/alerts.html") {       // Twitch alert box (page + overlay)
      const origin = originOf(req), key = "alerts|" + origin;
      if (!SITE_PAGE_CACHE[key]) {
        const cid = String(process.env.TWITCH_CLIENT_ID || "7hghof0t80wxqq10fy6icck6m94gsb").replace(/[^A-Za-z0-9]/g, "");
        SITE_PAGE_CACHE[key] = Buffer.from(fs.readFileSync(path.join(__dirname, "alerts.html"), "utf8").split("__ORIGIN__").join(origin).split("__CLIENT_ID__").join(cid));
      }
      const hdr = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer" };
      if (u.search || u.hash) hdr["X-Robots-Tag"] = "noindex";
      res.writeHead(200, hdr); return res.end(SITE_PAGE_CACHE[key]);
    }
    if (u.pathname === "/api/diag") {          // open this in a browser to see what YouTube / Kick answer to THIS server
      const out = { public: PUBLIC, node: process.version };
      Object.defineProperty(out, "ytRecent", { enumerable: true, get: function () { return ytRecent.slice(); } });
      const probe = async (name, url, headers, test) => {
        try { const r = await fetch(url, { headers, redirect: "manual" }); const t = (await r.text()).slice(0, 400000);
          out[name] = { status: r.status, redirectedTo: r.headers.get("location") || undefined, ok: r.ok && (!test || test(t)), hint: r.ok && test && !test(t) ? "page loaded but is not the expected page (consent or bot check?)" : undefined };
        } catch (e) { out[name] = { error: String(e.cause && e.cause.code || e.message) }; }
      };
      await probe("youtube", YT_ORIGIN + "/live_chat?is_popout=1&v=jfKfPfyJRdk", ytHeaders(), (t) => /INNERTUBE_API_KEY/.test(t));
      await probe("kick", KICK_ORIGIN + "/api/v2/channels/xqc", { "User-Agent": UA, Accept: "application/json" }, (t) => /chatroom/.test(t));
      const target = u.searchParams.get("yt");          // /api/diag?yt=@handle  walks through each YouTube step
      if (target) {
        const steps = out.ytSteps = [];
        try {
          const dbg = {}; out.ytDebug = dbg; const r = await ytResolve(target, dbg); steps.push({ step: "find live video", ok: true, videoId: r.videoId });
          const sess = await ytSession(r.videoId); steps.push({ step: "open chat page", ok: true, chatView: sess.view, hasContinuation: !!sess.cont, firstMessages: sess.actions.length });
          const lc = await ytFetch(sess, sess.cont.token); steps.push({ step: "ask for messages", ok: true, got: (lc.actions || []).length });
        } catch (e) { steps.push({ step: "FAILED", error: String(e.message) }); }
      }
      return json(200, out);
    }
    if (u.pathname === "/api/ping") return json(200, { ok: true, youtube: "keyless", kick: "by-name", tiktok: true, public: PUBLIC });
    if (u.pathname === "/api/yt/stream") { if (!admitStream(req, res)) return; return ytStream(req, res, u.searchParams.get("v")); }
    if (u.pathname === "/api/tiktok/stream") { if (!admitStream(req, res)) return; return tiktokStream(req, res, u.searchParams.get("u")); }
    if (u.pathname === "/api/kick/channel") {
      if (!admitLookup(req, res)) return;
      try { return json(200, await kickChannel(u.searchParams.get("slug"))); }
      catch (e) { return json(502, { error: e.message }); }
    }
    json(404, { error: "not found" });
  } catch (e) { json(500, { error: e.message }); }
});
function openBrowser(url) {       // the packaged app opens its page by itself when started
  try {
    if (process.platform === "win32") execFile("cmd", ["/c", "start", "", url]);
    else if (process.platform === "darwin") execFile("open", [url]);
    else execFile("xdg-open", [url]);
  } catch (e) { /* the address is printed in the window anyway */ }
}
server.on("error", (e) => {
  if (PACKAGED && e.code === "EADDRINUSE") { log("Already running, opening it."); openBrowser("http://localhost:" + PORT + "/"); setTimeout(() => process.exit(0), 500); return; }
  console.error(e.code === "EADDRINUSE" ? "Port " + PORT + " is already in use. Close the other copy, or run with PORT=3001." : e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  log(PUBLIC ? "Multi Chat is running in PUBLIC mode on port " + PORT : "Multi Chat is running.  Open  http://localhost:" + PORT + "/");
  if (PACKAGED && !PUBLIC) openBrowser("http://localhost:" + PORT + "/");
  log("OBS browser source URL looks like  http://localhost:" + PORT + "/?twitch=name&kick=name&yt=@handle");
});
// Closing this window (or Ctrl+C) must end everything: every open chat stream, the TikTok connection, the
// timers, and the server itself. Windows sends SIGHUP / SIGBREAK when the console window is closed.
const sockets = new Set();
server.on("connection", (sock) => { sockets.add(sock); sock.on("close", () => sockets.delete(sock)); });
let stopping = false;
function shutdown(why) {
  if (stopping) return;
  stopping = true;
  log("Shutting down (" + why + ")...");
  sockets.forEach((sock) => { try { sock.destroy(); } catch (e) { /* ignore */ } });  // fires each stream's close handler
  try { server.close(); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(0), 300).unref();
  process.exit(0);
}
["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"].forEach((sig) => { try { process.on(sig, () => shutdown(sig)); } catch (e) { /* signal not supported here */ } });
module.exports = { parseYtInput, extractJson, ytAction, nextContinuation };
