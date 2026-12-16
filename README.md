# Control Tower Agent — extension 0.3.5

The reading half of the Control Tower Agent. It reads the WhatsApp groups and channels on its Settings list, on WhatsApp Web, and sends every message raw to the Control Tower backend (`../backend`). It never sends a WhatsApp message.

It is a copy of **EMT WhatsApp Capture 0.4.3** (`~/Desktop/codee/WhatsApp Capture`), with the same reading engine unchanged: `content.js` (reads what is on screen), `autoread.js` (opens each listed chat and scrolls its new messages, with human-like typing, pauses and scroll bursts), `reader-config.js` (timings, presets, IST dates), the local queue, batching and retry in `background.js`. Only the server side changed:

| | EMT WhatsApp Capture | Control Tower Agent |
|---|---|---|
| Sends to | customer-site backend, GraphQL `ingestAutoWhatsAppMessages` | Control Tower backend, `POST /api/v1/messages/ingest` |
| Login | ERP user + password + OTP | one **agent key** per PC (backend `AGENT_KEYS`) |
| Backends | Local / Dev / Main | Local (`http://localhost:5050`) — add a server in `lib/capture.js` `BACKENDS` **and** in `manifest.json` `host_permissions` |
| Heartbeat | — | once a minute: version, Capture / Auto-read on, queue size, last error |

## Install

1. Start the backend (`../backend/README.md`).
2. `chrome://extensions` → Developer mode → **Load unpacked** → this `extension` folder.
3. Refresh WhatsApp Web.
4. Popup → paste the agent key → **Connect**.
5. Settings → add the groups / channels (name exactly as WhatsApp shows it) and tick them.
6. Popup → turn **Capture** on → **Read now** (Auto-read loop) or just open a listed chat.

⚠ Do not run this and EMT WhatsApp Capture's Auto-read on the same WhatsApp Web at the same time — two readers would click and scroll the same tab.

⚠ WhatsApp does not allow automated use of WhatsApp Web. Auto-read clicks and scrolls like a person, but an account doing this can still be banned (one EMT number was, while an earlier extension read WhatsApp's internal store). Use a separate number for reading.

## Replies (sender.js) — new in Control Tower Agent

The popup's **Replies** switch (off by default) lets the agent type the backend's replies into WhatsApp. Every 10 s, while the WhatsApp tab is visible, it asks the backend for the next reply and:

- writes only to a **group** that is selected in this extension's Settings (and on the backend's `REPLY_CHATS`);
- opens it the same way Auto-read does, never during a reading round (it answers BUSY and the backend offers it again);
- never touches a person's unsent draft in the message box;
- types letter by letter at the reader's typing pace, checks the box holds exactly the text, presses Send;
- reports SENT only when it sees the outgoing bubble; otherwise FAILED (nothing sent) or UNCONFIRMED (never retried).

Every captured message now carries `fromMe` (WhatsApp's outgoing bubble), so the backend never answers our own messages.

Test: `PLAYWRIGHT_MODULE=<playwright path> node tests/browser-sender.cjs` (synthetic page, no WhatsApp account).

The sections below are the reading behaviour inherited from EMT WhatsApp Capture.

## Reading

- Reads only the groups/channels explicitly listed in Settings; personal conversations are excluded.
- Today is midnight to midnight in Asia/Kolkata. Messages require a confirmed date and original displayed time. The original instant goes to the backend as `sentAt`; `seenAt` records capture time.
- First daily visits scroll upward to the today boundary and then downward. Later visits use the saved message anchor with an adjustable overlap. Unchanged IDs/text are excluded from sending; observed edits can update existing messages.
- Unknown dates/times, unloaded history, search failures, and visit limits are reported rather than counted as complete. WhatsApp's live DOM/layout can change, so the progress/error display is important.
- Group progress is persisted. Failed visits go to the end of the queue for one retry; interrupted passes resume with the next pending group. A scheduled alarm does not interrupt or overlap a running pass. Fifty groups may take longer than the configured interval.
- Capture is queued locally. Sending starts approximately two seconds after the first new queued capture, in batches of up to 200 messages and 80 KB (the live server refused bodies over 100 KB and never answered, which showed as HTTP 504). A send not answered in 60 s is given up and retried by the minute alarm. Network failures leave the queue intact and retry every minute. Already queued older/undated messages are preserved but held out of today's sends.
- Stop cancels typing/scrolling/waits and disables Auto-read and Capture. It preserves pending progress and messages already queued; an already-started backend request is not recalled. Enable Auto-read to resume.

## Daily scan toggle

Settings: Daily scan from midnight is ON by default. Turn it OFF to avoid full daily backfill: use the saved anchor with a small overlap, or the current position when no anchor is saved. Earlier today messages may then be skipped. Today-only date filtering still applies. Saved anchors can carry into the next day in this mode. Turning it back ON requires the full today boundary to be confirmed; progress displays the reading scope.

## Timing settings

Settings contains Default, Fast, Superfast, and Relaxed presets plus editable ranges/values for typing, corrected English typos, tab and group pauses, wheel distance/timing/bursts, reading pauses, loading/search waits, per-group budgets, scroll limits, and overlap. Click Save timings for custom edits. New values affect upcoming actions; a currently active budget is applied again on the next visit.

Human-like animations and pauses do not make automated collection authorized or guarantee protection from account restrictions.

## Checks

Run `node tests/capture.test.mjs`, plus the standalone `.test.mjs` files in `tests/` (navigation also supports `node --test tests/navigation.test.mjs`). Browser QA uses synthetic message DOM and mocked extension APIs; production WhatsApp/backend verification is separate.

## Capture reliability in 0.3.3

Normal text of any length is included. Mixed message layouts are merged, quoted text is excluded when marked, and inline Read more controls are expanded. Each scroll segment waits for rendered rows and acknowledgement of its capture queue. Missing overlap, unresolved dates/times, unexpanded text, and loading timeouts prevent completion. Only confirmed capture positions are resumed; previous-version coverage markers are rebuilt. Keep Daily scan from midnight ON to recover all of today rather than only the current position.

## Search reliability in 0.3.4

Search typing reacquires the visible side-panel editor after every update, including when WhatsApp replaces that element. Marathi/Hindi graphemes remain intact; equivalent Unicode and contenteditable non-breaking spaces are accepted during verification. Delayed updates receive a bounded wait, and a discarded update gets one incremental retyping attempt within the existing search budget. Exact full-name result verification still applies. A failed search is reported and goes through the existing per-chat retry queue.

`tests/browser-search.cjs` checks native editing against synthetic replacement, delayed/missing fields, Unicode/space normalization, lost updates, and cancellation/section/deadline guards. These tests do not connect to a live WhatsApp account.

## Superfast and navigation fixes in 0.3.5

Select **Superfast** in Settings to save the preset immediately. It reduces typing/group pauses, removes simulated reading/typo delays, and uses larger scroll steps capped at 40% of the viewport. Every step still waits for rendering, captures messages, waits for queue acknowledgement, and checks overlap. Loading/search/visit timeouts are preserved. Repeated waits and unchanged progress writes are removed. All timings remain editable; the preset preserves your daily-scan choice.

Keep **Daily scan from midnight ON** for all of today's messages. OFF on a first visit only covers the current position. A missing saved anchor now causes an incomplete visit instead of silently starting after a limited upward search. Limits and unresolved dates/loading still require retry; no preset can guarantee capture of messages WhatsApp does not load.

Navigation ignores heading text inside navigation buttons/tooltips. When Chats and Channels headings coexist, it requires an exclusively selected tab (ARIA state or filled active icon). A lost navigation click gets one retry within the existing search budget. Long names use at most five progressive queries, retaining incremental typing and exact full-name result checks.

Browser checks: `READER_PRESET=superfast node tests/browser-virtualized.cjs` tests both directions with 100 synthetic mixed-layout messages and delayed rendering. `node tests/browser-search.cjs` checks mixed headings and Marathi typing; `node tests/browser-options.cjs` checks preset persistence/custom edits. Set PLAYWRIGHT_MODULE to your Playwright installation if needed. Live WhatsApp/account verification is separate.

## 40 groups + channels in 0.4.3

Search OFF mode now reads up to **40** selected groups and channels together (was 20). Nothing else changed.

## Start where the new messages start in 0.4.1

A visit no longer scrolls up through the day looking for the last message it read. It starts:

1. at WhatsApp's own **"N unread messages"** marker, when it is on screen (auto-read marks the chat read, so the marker sits right after the last message read); else
2. at the last-read message itself; else
3. at the last-read **time** — e.g. read up to 3:00 → the next visit starts at the 3:00 message and reads on. It scrolls up only until that time is on screen.

The progress table says which: "from WhatsApp's unread marker" / "from the last-read message time".

Not one message is skipped on purpose: the unread marker is used only when the message just above it is no newer than the last one read — someone reading the group on the phone moves the marker on, and then the last-read time decides instead.

Forwarded posts (from a channel or another chat) are read like any other: the "Forwarded" label, the forward count and "View channel" are dropped, the post and its phone numbers kept, and in a group the member who forwarded it is sent as the sender.

Still not read: a load sent only as a PHOTO (there is no text to read), and messages from before midnight (today's messages only are sent).

## Groups in Search OFF mode in 0.4.0

Search OFF mode now reads selected **groups** as well as channels — up to 20 together.

- A channel is opened from the **Channels** list, a group from the **Chats** list. Both by scrolling the list and clicking the exact name; nothing is typed into WhatsApp search.
- The Chats list also holds people. A group is opened only by its exact saved name, and once open its header is checked: if it reads like a person's chat ("online", "last seen …") it is left unread and the visit fails with that reason.
- Keep the Chats list filter on **All** (not Unread / Favourites) and do not archive a selected group, or it cannot be found in the list.
- A group message carries its sender's name and mobile number; they are sent with the message (the ERP uses the number to find the EMT account).
- Settings: add the group as **Group**, then tick it in the list.

## 10-channel Search OFF mode in 0.3.6

On the first upgrade, Search OFF mode is enabled with an empty selection and Auto-read/Capture turned OFF. Existing saved names, authentication, timing settings and queued messages are retained. Already queued deliveries can still run.

1. Reload the extension and refresh WhatsApp Web.
2. In Settings, check **10-channel mode — Search OFF**, then select 1–10 saved channels (add them as Channel if needed).
3. Keep Daily scan from midnight ON for today's earlier messages. Clear any existing search text in WhatsApp's Channels panel yourself.
4. Enable Capture in the popup, then use **Read now** for a manual pass. Auto-read can be enabled separately for scheduled passes.

The reader clicks the exact channel-name span and verifies the opened header. It checks the currently rendered sidebar first, then scans from the top with bounded overlapping sidebar movements. It never types or clears search in this mode and has no search fallback. Missing/ambiguous channel names remain incomplete and use the existing bounded retry queue. Sidebar scroll steps and waits are editable in timing settings. Message-history scrolling, timestamps, queue acknowledgements and continuity checks remain enabled.

The selection is enforced by the reader, capture script and queue ingestion. Changing the saved list, selection or mode cancels the current pass; the next pass uses current settings. Unchecking Search OFF mode restores the full saved-list/search workflow. This feature is a navigation/workload change, not a guarantee against account restrictions. Local browser tests use synthetic WhatsApp DOM only.

## Which messages are ours (0.2.1)

WhatsApp no longer marks an outgoing message with the `.message-out` class or a `true_` id prefix
(seen 2026-12-03: every reply came back UNCONFIRMED, and the agent answered messages typed on its
own number). `isOutgoing()` in content.js decides it from a delivery tick, the outgoing bubble tail,
or the bubble sitting against the right edge of the chat. Capture (`fromMe`) and the send check in
sender.js both use it. Test: `tests/browser-outgoing.cjs`.

Known failing before this change, also in the original WhatsApp Capture: `browser-forwarded.cjs` and
`browser-virtualized.cjs` (fixed October dates in their pages) and the "gate before rows" scan in
`capture.test.mjs` (`unreadMarker()` reads rows above the scan gate).

## Reactions (0.3.0)

A booked connection is answered the way the team does it: a 🆗 REACTION on the agent's AWB message
(backend command `type: 'react'`, `text: '🆗'`, `target: { messageId, text }`). sender.js hovers the
message → React → "+" → searches "ok" → picks 🆗 → checks the reaction shows (SENT), else UNCONFIRMED.
A step it cannot find answers FAILED naming the step and the labels / icons it saw — WhatsApp's
markup is not stable and the selectors were written without the live page. Test: `tests/browser-react.cjs`.

## Images and PDFs (0.3.4 / 0.3.5)

- **Images:** `content.js` reads each image WhatsApp Web has already drawn (`<img src="blob:…">` in the "Open picture" bubble, quoted replies skipped) and hands it to `background.js`, which posts it to the backend's `POST /api/v1/media` (queued, retried every minute, each `messageId|index` once). No click, no download.
- **PDFs:** `content.js` adds the document's `fileName` to the message and names the PDF to `autoread.js` (`queuePdf`) — the one file that clicks. It opens the PDF, presses the viewer's Download and closes it, once per PDF (`pdfDownloaded`, kept 4 days), only in the chat that is open, after a group is read in a round. The file goes to the PC's Downloads folder; the backend takes it from there. Nothing is injected into WhatsApp's page (tests/capture.test.mjs keeps that rule).

## 👍 on an older message in 0.3.7

A memo the backend books hours after its AWB was posted (the recheck) used to fail its 👍 with "the message to react to is not in the open chat (scrolled away?)": WhatsApp keeps only the newest part of a busy group loaded. Now `sender.js` scrolls UP a screen at a time, waiting at the top for WhatsApp to load older messages, until it finds the message. It stops when the loaded messages are older than the AWB message's time (the backend sends it as `target.sentAt`), when the chat's start is reached, or after 75 s, and says which. Afterwards the chat is put back at its newest message.

Test: `PLAYWRIGHT_MODULE=<playwright path> node tests/browser-react-scroll.cjs` (real content.js / autoread.js / sender.js on a synthetic page that loads older messages at the top).
