MULTI CHAT  (Twitch + YouTube + Kick, one chat box)
===================================================

SETUP (once)
  1. Install Node.js (the LTS version) from https://nodejs.org
  2. Unzip this folder anywhere.
  3. Windows: double-click start.bat.   Mac: double-click start.command (see MAC below).   Linux: ./start.sh
     A window opens and your browser goes to http://localhost:3000/
  4. Fill in the boxes, press the button, copy the "Overlay URL".

Keep the black window open while you stream. Closing it stops YouTube and Kick lookups.

OBS
  Browser source -> URL = the overlay URL, for example
    http://localhost:3000/?twitch=shroud,xqc&kick=xqc&yt=@ludwig&anim=test1
  Width/height as you like. Remove any custom CSS in the source.

WHAT YOU TYPE
  Twitch   channel names, comma separated.
  Kick     just the channel name (the server finds the chatroom ID itself).
           You can still write name:ID if the lookup ever fails.
  TikTok   the @username of someone who is live. Needs the one-time add-on install that start.bat does
           for you on first run (internet needed). Without it TikTok shows a "not installed" message.
  YouTube  the @handle of a channel that is live right now, or a live video link / ID.
           Several streamers: separate with commas, e.g. @ludwig,@mizkif (up to 10).
           No API key is needed.

TWO THINGS TO KNOW
  * YouTube is read the same way YouTube's own chat popout reads it. YouTube does not publish
    this, so if they change it, this part may stop working until the script is updated.
  * Kick blocks programs that look like bots. The server tries three ways to look a name up
    (built-in, PowerShell on Windows, curl). Answers are saved in kick-cache.json so each name
    is only looked up once. If all three are refused, use name:ID.

OPTIONS (add to the URL)
  pace=0     show messages the instant they arrive (default 100 = up to 0.1 s between messages in a burst)
  bg=dark     dark page background, for checking the chat in a normal browser tab (OBS: leave it out)
  paints=0   turn off 7TV name paints (custom name colors); on by default
  size=150   message size in percent (100 = normal, scales names, logos, badges, emotes)
  anim=chatis   the smooth animation from the original ChatIS v2 (messages appear in space that opens up)
  anim=slide|fade|pop|up|right|bounce|test1|off      loader=0 turns off the connect screen (loading icons) at the start
  ytbadge=IMAGE_URL   (only used if a YouTube member badge has no image of its own)
  key=YOUR_YOUTUBE_API_KEY   (optional; uses the official API instead of the keyless way)
  kickkey=... kickcluster=...   (if Kick changes its chat socket key, see top of multichat.html)
  PORT=3001 node server.js   to use another port.

The server only listens on this PC (127.0.0.1); nobody else on your network can reach it.

SPEED
  YouTube is asked for new chat about once a second (YouTube itself suggests 5-10 s). To change it:
  set YT_POLL_MS=500 before running, e.g.  set YT_POLL_MS=500 && node server.js
  YouTube's own chat also lags 1-3 s behind the stream, which no program can remove.

TIKTOK NOTE
  TikTok has no public chat feed. This uses the community library "tiktok-live-connector", which TikTok
  can break at any time, and which talks to a free third-party signing service (Euler Stream) with shared
  rate limits. If TikTok stops connecting, run "npm update" in this folder.


LOADING BEFORE SHOWING (hold=)
  A message now appears only after its 7TV name color/badge and all its images (badges, emotes)
  are loaded, in arrival order. Nothing waits longer than 1500 ms. Change it with &hold=3000,
  or turn it off with &hold=0 (instant, but icons/colors may pop in a moment later).
  Emote/badge lists and chatter colors are remembered for a while, so refreshing is fast.

CLOSING
  Closing the black window (or Ctrl+C) stops the server and every connection. Open overlay pages
  notice within ~4 seconds, close their Twitch/Kick/YouTube/TikTok connections and say so, and they
  reconnect by themselves if you start Multi Chat again.


SHADOW AND OUTLINE (set on the setup page, with a live preview)
  &shadow=soft|strong|hard|glow|none   &shsize=3   &shcolor=000000
  &outline=1.5 (px, 0 = off)           &olcolor=000000
  Sizes scale with &size=. The setup page shows a preview on dark, white, green or busy backgrounds.


MAC
  1. Install Node.js (LTS) from https://nodejs.org, or run:  brew install node
  2. Unzip, then double-click start.command. Terminal opens and your browser goes to
     http://localhost:3000/
     If macOS says it can't verify the file: right-click start.command -> Open -> Open (once only).
     If nothing happens when you double-click: open Terminal and run
       chmod +x ~/Downloads/multichat/start.command   (use the real folder path), then try again.
  3. Closing the Terminal window (or Ctrl+C) stops everything, same as on Windows.
  OBS for Mac uses the same overlay URL as Windows.


BETA
  JustGamingChat is in beta. Some things may not work or may change between versions.


CONNECT SCREEN
  When the chat starts, a loading icon shows with the logos of the platforms you chose. Each logo gets a
  small icon that turns into a check mark when it connects or an X if it fails. When it works the big icon
  becomes a check mark and fades out. If nothing connects it shows an X and "Retry or check for an error."
  If you type a YouTube channel wrongly it says: "Did you type this right? Type the channel and try again..."
  YouTube shows only the last 5 old messages when it connects, so live chat starts immediately.

7TV emotes on YouTube / Kick / TikTok
-------------------------------------
YouTube already gets the global 7TV emotes, plus the channel's own set if the streamer linked their YouTube to 7TV.
To borrow a Twitch channel's 7TV set for YouTube, Kick and TikTok chat, fill the "7TV" box in the menu,
or add  &emotes=twitchname  (up to 5, comma separated) to the link.

Subs, gifted subs and raids / fading messages
---------------------------------------------
Twitch subs, resubs, gifted subs (a mass gift shows as one line) and raids appear as highlighted rows.
  events=0   turns them off
  fade=30    each message fades away 30 seconds after it appears (0 or missing = never)
Both are in the menu too.

YouTube Super Chats and memberships
-----------------------------------
Super Chats, Super Stickers, new members and gifted memberships show as highlighted rows (events=0 hides them too).

Loading Fix
-----------
Menu checkbox "Loading Fix" (on by default): each message waits until its name colour, badges and emotes are loaded
and then appears complete (up to 1.5 s). Off adds  hold=0  to the link: messages appear instantly and the extras
pop in when they arrive. You can also set  hold=MILLISECONDS  yourself (0 to 5000).

Chat background colour
----------------------
Menu: tick "Chat background colour", pick a colour and an opacity. Link options: bg=204080 (hex without #, or dark/black/white)
and bgo=60 (opacity 0-100, default 100). Without bg the background stays transparent (right for OBS).

Layout, font, text colour, remembered menu
------------------------------------------
  dir=top          newest message at the top (default: bottom). The "test1" and "chatis" animations only work bottom-up, so "slide" is used instead.
  align=right      left (default), center or right
  font=Poppins     Arial, Verdana, Georgia, Courier New, Impact, Trebuchet MS, Poppins, Montserrat, Oswald, Bangers, Press Start 2P
                   (the Google fonts are downloaded only when chosen)
  tcolor=ffcc00    message text colour (names keep their own colours)
The menu remembers everything you typed or chose (in this browser). "Reset all saved settings" at the bottom of the menu clears it.

Speed notes
-----------
* One YouTube chat loop per stream is shared by everybody watching it (the website asks YouTube once a second per stream, not once per viewer).
* The page is sent compressed and with an ETag, so a reload sends nothing when the page has not changed.

Moderator deletes
-----------------
When a moderator deletes a message, or times out / bans someone, or clears the chat (Twitch), the messages flash red,
get struck through, then fall away and collapse. Works on Twitch, YouTube and Kick (TikTok does not send deletes).
del=0 turns it off (deleted messages then stay). slide-from-right ("right" animation) is now faster (0.26 s).

Center layout (Streamlabs style)
-------------------------------
Alignment has three options: Left, Center, Right.
align=center puts the logos, badges and names in a column that ends at the middle line and the messages in a column
that starts there. split=35 moves the middle line (percent of the width taken by the names side, 20 to 80, default 50).
Old links with align=split still work and mean center.
Subs, gifted subs, raids and YouTube Super Chats / memberships are turned off while Center is chosen (they look wrong
in two columns). Pick Left or Right to see them.
The "right" animation now fades in while it slides.

About, Privacy Policy and Terms of Service
------------------------------------------
The site serves /about, /privacy and /terms (generated by server.js, listed in /sitemap.xml). Links to them are at
the bottom of the menu. They are plain-language templates, not legal advice. To change the text or the contact link,
edit SITE_PAGES, SITE_CONTACT and SITE_UPDATED in server.js.

Text to speech
--------------
Menu: "Read chat out loud". Link options: tts=1, ttsv=Brian (voice), ttsvol=0-100, ttsrate=70-160 (100 = normal),
ttsn=0 (do not say the name), ttsc=0 (read commands and bots too), ttsq=1-20 (messages allowed to wait, default 4;
older ones are dropped so it never falls far behind). Uses the StreamElements voice service; if it is unreachable
the computer's own voice is used. In OBS it plays by itself; in a normal browser tab click the page once.

Human check (reCAPTCHA)
-----------------------
Optional. Create a reCAPTCHA v2 "I'm not a robot" checkbox key at google.com/recaptcha/admin (add your site's domain),
then set RECAPTCHA_SITE_KEY (public) and RECAPTCHA_SECRET_KEY (secret) as environment variables on Render.
Without both, no check is shown. The check shows once per browser (remembered 30 days) on the main page. OBS overlay links (?twitch=..., ?view=1) are never checked.

Styles (simplified menu)
------------------------
The menu now has three ready-made styles plus size, font and platform logos:
  style=butter  Smooth Butter: left, soft shadow, ChatIS-style smooth animation
  style=clean   Clean: center layout (names left, messages right of the middle), slide in from the right
  style=fade    Fade: left, chat glides up (Test 1), messages fade out after 20 seconds
Old links with explicit options (anim=, align=, shadow=, fade=, bg=, ...) still work; those options just are not in
the menu anymore, and anything you add to a link by hand overrides the style. demo=1 shows made-up messages (used
by the menu's live preview). The human check (reCAPTCHA) now appears when you press the copy button.

Emotes
------
"Show emotes" in the menu (emo=0 in a link turns emotes off; emote names then show as plain text). There is no separate
7TV box any more: the Twitch channel names you type are also used as the 7TV emote source for YouTube, Kick and TikTok
chat. Links with an explicit emotes=name1,name2 still work and take priority.


Readable when chat is fast
  While chat is busy (8+ messages in 2 seconds), identical messages are shown once and older rows fade slightly.
  Add  &calm=0  to a link to turn this off.


Sign in with Twitch (follow alerts)
  The menu has a 'Sign in with Twitch' button. Signed in as the channel owner, new followers show in chat.
  It uses the Twitch app with Client ID 7hghof0t80wxqq10fy6icck6m94gsb. In dev.twitch.tv/console the app needs your
  site address as an OAuth Redirect URL (e.g. https://justgamingchat.onrender.com/ and http://localhost:3000/).
  The link gets &fol=KEY; keep it private. Not shown with the Clean (center) style, which has events off.
