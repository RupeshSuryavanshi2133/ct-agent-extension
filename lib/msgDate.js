// When a captured message was SENT, as a real calendar day. Pure.
//
// `msg.time` is whatever WhatsApp printed: "1:08 PM, 10/8/2026" when the row
// carried data-pre-plain-text, or just "1:20 PM" when it did not. The date part
// is in WhatsApp's own locale — "10/8/2026" here is 8 October (M/D/Y), but on a
// day-first locale the same post would read "8/10/2026". So the order is decided
// from `seenAt` (when we captured it): a message cannot have been sent after we
// saw it, and of the readings that fit, the one closest to seenAt wins.
// A row with no date at all takes seenAt's own day — the best we know.

const pad = (n) => String(n).padStart(2, '0');
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function validDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  return dt.getMonth() === m - 1 ? dt : null;
}

// 'MDY' | 'DMY' | null — the date order WhatsApp is printing in, learned from
// any message whose first or second number is above 12 (only one reading fits).
// One locale prints every row, so one unambiguous row settles all of them.
export function detectOrder(msgs) {
  let mdy = 0, dmyN = 0;
  for (const m of msgs ?? []) {
    const dm = String(m?.time ?? '').match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!dm) continue;
    const a = Number(dm[1]), b = Number(dm[2]);
    if (b > 12 && a <= 12) mdy++;
    else if (a > 12 && b <= 12) dmyN++;
  }
  return mdy > dmyN ? 'MDY' : dmyN > mdy ? 'DMY' : null;
}

// { ymd: 'YYYY-MM-DD', time: '1:08 PM' | null, exact: boolean }
// `order` (from detectOrder) wins over the closest-to-seenAt guess.
export function messageWhen(msg, order = null) {
  // Auto-read hands over the exact instant WhatsApp stamped (`sentAt`, ISO) — no
  // locale to guess. Shown as the local day and a 12-hour time.
  if (msg?.sentAt) {
    const d = new Date(msg.sentAt);
    if (!Number.isNaN(d.getTime())) {
      const h = d.getHours();
      return { ymd: ymdOf(d), time: `${h % 12 || 12}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`, exact: true };
    }
  }
  const raw = String(msg?.time ?? '');
  const seen = msg?.seenAt ? new Date(msg.seenAt) : new Date();
  const tm = raw.match(/(\d{1,2}:\d{2})(?::\d{2})?\s*([AP]M)?/i);
  const time = tm ? `${tm[1]}${tm[2] ? ` ${tm[2].toUpperCase()}` : ''}` : null;

  const dm = raw.match(/(\d{1,4})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (dm) {
    let [a, b, c] = dm.slice(1).map(Number);
    let cands;
    if (dm[1].length === 4) cands = [validDay(a, b, c)];               // YYYY-MM-DD
    else {
      if (c < 100) c += 2000;
      const md = validDay(c, a, b), dmY = validDay(c, b, a);            // M/D/Y, D/M/Y
      if (order === 'MDY' && md) return { ymd: ymdOf(md), time, exact: true };
      if (order === 'DMY' && dmY) return { ymd: ymdOf(dmY), time, exact: true };
      cands = [md, dmY];
    }
    const limit = seen.getTime() + 24 * 3600 * 1000;                    // a day of clock slack
    const ok = cands.filter(Boolean).filter((d) => d.getTime() <= limit);
    const pick = (ok.length ? ok : cands.filter(Boolean))
      .sort((x, y) => Math.abs(seen - x) - Math.abs(seen - y))[0];
    if (pick) return { ymd: ymdOf(pick), time, exact: true };
  }
  return { ymd: ymdOf(seen), time, exact: false };
}

// A key that sorts messages by when they were SENT: 'YYYY-MM-DD HH:MM', 24-hour,
// from messageWhen's result. A message with no time sorts at the start of its day.
export function whenKey(w) {
  const m = String(w?.time ?? '').match(/(\d{1,2}):(\d{2})\s*([AP]M)?/i);
  let h = m ? Number(m[1]) : 0;
  if (m?.[3]) h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  return `${w?.ymd ?? ''} ${pad(h)}:${m ? m[2] : '00'}`;
}

// 'YYYY-MM-DD' → 'dd/mm/yyyy'
export const dmy = (ymd) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '');

// 'dd/mm/yyyy, 1:08 PM' — the label the table and the CSV print.
export function whenLabel(msg, order = null) {
  const w = messageWhen(msg, order);
  return w.time ? `${dmy(w.ymd)}, ${w.time}` : dmy(w.ymd);
}

export const todayYmd = () => ymdOf(new Date());
