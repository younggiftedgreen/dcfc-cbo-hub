// Looks at partner event pages once a day and writes events.json for the Center's calendar.
// Each partner is checked on its own. If one page fails, its last good events stay and the rest still update.
import { readFile, writeFile } from 'node:fs/promises';

/* ---- change these if needed ---- */
// Events with any of these words in the title stay off the calendar. Example: ['staff meeting']
export const HIDE = [];
const OUT = process.env.OUT || 'events.json';

/* ---- small helpers ---- */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '...' };
const decode = s => String(s ?? '').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);
const strip = s => decode(String(s ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + '...' : s);
const pad = n => String(n).padStart(2, '0');
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function central(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, h: +p.hour, m: +p.minute };
}
const clock = (h, m) => `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
const hms = (h, m) => `${pad(h)}${pad(m)}00`;
export function wordsToDate(s) {
  const m = String(s).match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b/i);
  return m ? `${m[3]}-${pad(MON.indexOf(m[1].toLowerCase()) + 1)}-${pad(+m[2])}` : null;
}
export function wordsToTimes(s) {
  const all = [...String(s).matchAll(/\b(\d{1,2})(?::(\d\d))?\s*(a|p)?\.?m?\.?(?=\s|-|$|,|\))/gi)].filter(m => m[2] || m[3]);
  if (!all.length) return null;
  const last = [...all].reverse().find(m => m[3]); if (!last) return null;
  const to24 = m => { let h = +m[1] % 12; if ((m[3] || last[3]).toLowerCase() === 'p') h += 12; return [h, +(m[2] || 0)]; };
  const a = to24(all[0]), b = all[1] ? to24(all[1]) : null;
  return { s: a, e: b };
}
function make(src, x) {
  const n = cut(strip(x.n), 120); let u = '';
  try { const w = new URL(x.u, src.page); if (w.protocol === 'https:' && w.hostname.replace(/^www\./, '').endsWith(src.host)) u = w.href; } catch {}
  if (!n || !/^20\d\d-\d\d-\d\d$/.test(x.d || '')) return null;
  const ev = { d: x.d, t: 'See details for the time', n, p: cut(strip(x.p), 140), b: (x.by || 'Hosted by') + ' ' + src.name, u: u || src.page, src: src.id };
  if (x.s) { ev.t = clock(...x.s) + (x.e ? ' to ' + clock(...x.e) : ''); ev.s = hms(...x.s); const e = x.e || [Math.min(23, x.s[0] + 1), x.s[1]]; ev.e = hms(...e); }
  return ev;
}

/* ---- how to read each partner's page ---- */
export const read = {
  // Protect Our Aquifer: a list of cards with date, time and place
  webflow(html) {
    return html.split(/class="[^"]*\bw-dyn-item\b[^"]*"/).slice(1).map(c => {
      const a = c.match(/<a[^>]*href="(\/events\/[^"]+)"[^>]*class="[^"]*heading[^"]*"[^>]*>([\s\S]*?)<\/a>/);
      const red = [...c.matchAll(/<(div|a)[^>]*class="[^"]*red_text[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)].map(m => strip(m[2])).filter(Boolean);
      const d = red.map(wordsToDate).find(Boolean); if (!a || !d) return null;
      const time = red.map(r => (wordsToDate(r) ? null : wordsToTimes(r))).find(Boolean) || {};
      const place = red.find(r => !wordsToDate(r) && !wordsToTimes(r)) || '';
      return { n: a[2], u: a[1], d, p: place, s: time.s, e: time.e, by: 'Listed by' };
    }).filter(Boolean);
  },
  // Memphis Community Against Pollution: a Squarespace feed
  squarespace(json) {
    return (JSON.parse(json).upcoming || []).map(e => {
      const a = central(e.startDate), b = e.endDate ? central(e.endDate) : null, l = e.location || {};
      return { n: e.title, u: e.fullUrl, d: a.d, s: [a.h, a.m], e: b && b.d === a.d ? [b.h, b.m] : null, p: [l.addressTitle, l.addressLine1, l.addressLine2].filter(Boolean).join(', ') };
    });
  },
  // Young, Gifted & Green: The Events Calendar feed
  tribe(json) {
    return (JSON.parse(json).events || []).map(e => {
      const t = x => { const m = String(x).match(/ (\d\d):(\d\d)/); return m ? [+m[1], +m[2]] : null; }, v = e.venue && !Array.isArray(e.venue) ? e.venue : {};
      const same = String(e.start_date).slice(0, 10) === String(e.end_date).slice(0, 10);
      const venue = String(v.venue || '').replace(/,\s*$/, '');
      return { n: e.title, u: e.url, d: String(e.start_date).slice(0, 10), s: e.all_day ? null : t(e.start_date), e: e.all_day || !same ? null : t(e.end_date), p: [venue, v.address, [v.city, v.state || v.province].filter(Boolean).join(', '), v.zip].filter(Boolean).join(', ') };
    });
  },
  // Clean Memphis: cards that show a title and a date
  loop(html) {
    return html.split(/class="[^"]*\be-loop-item\b[^"]*"/).slice(1).map(c => {
      const u = (c.match(/href="([^"]*\/event\/[^"]+)"/) || [])[1], text = strip('<p ' + c), d = wordsToDate(text); if (!u || !d) return null;
      const h = [...c.matchAll(/<(h[1-6]|[a-z]+)[^>]*class="[^"]*heading-title[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)].map(m => strip(m[2])).filter(x => x && !wordsToDate(x));
      const slug = u.replace(/\/$/, '').split('/').pop().replace(/-/g, ' '), n = h[0] || slug.replace(/\b\w/g, x => x.toUpperCase());
      return { n, u, d, s: null, p: '' };
    }).filter(Boolean);
  },
  // Sowing Justice: event pages carry a standard event record
  ld(html) {
    const out = [];
    for (const m of html.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      let j; try { j = JSON.parse(m[1]); } catch { continue; }
      for (const e of [].concat(j['@graph'] || j)) {
        if (!/Event$/.test(e['@type'] || '') || /Cancelled|Postponed/.test(e.eventStatus || '')) continue;
        const a = central(Date.parse(e.startDate)), b = e.endDate ? central(Date.parse(e.endDate)) : null, l = e.location || {}, ad = l.address || '';
        out.push({ n: e.name, u: e.url, d: a.d, s: [a.h, a.m], e: b && b.d === a.d ? [b.h, b.m] : null, p: typeof ad === 'string' ? ad || l.name : ad.streetAddress || l.name });
      }
    }
    return out;
  },
  // Sierra Club Chickasaw Group: a shared calendar file
  ics(text) {
    return text.replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1).map(b => {
      const g = k => (b.match(new RegExp('^' + k + '(?:;[^:\\n]*)?:(.*)$', 'm')) || [])[1]?.trim().replace(/\\n/g, ' ').replace(/\\([,;\\])/g, '$1');
      if (/^STATUS:CANCELLED/m.test(b)) return null;
      const when = v => { const m = String(v || '').match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?/); if (!m) return null; if (m[7]) return central(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])); return { d: `${m[1]}-${m[2]}-${m[3]}`, h: m[4] ? +m[4] : null, m: +m[5] || 0 }; };
      const a = when(g('DTSTART')), z = when(g('DTEND')); if (!a) return null;
      return { n: g('SUMMARY'), u: g('URL') || '', d: a.d, s: a.h === null ? null : [a.h, a.m], e: z && z.h !== null && z.d === a.d ? [z.h, z.m] : null, p: g('LOCATION') || '', by: 'Listed by' };
    }).filter(Boolean);
  }
};

export const SOURCES = [
  { id: 'ygg', name: 'Young, Gifted & Green', host: 'younggiftedgreen.org', page: 'https://www.younggiftedgreen.org/events/', get: 'https://www.younggiftedgreen.org/wp-json/tribe/events/v1/events?per_page=50', how: 'tribe' },
  { id: 'mcap', name: 'Memphis Community Against Pollution', host: 'memphiscap.org', page: 'https://www.memphiscap.org/events', get: 'https://www.memphiscap.org/events?format=json', how: 'squarespace' },
  { id: 'poa', name: 'Protect Our Aquifer', host: 'protectouraquifer.org', page: 'https://www.protectouraquifer.org/events', get: 'https://www.protectouraquifer.org/events', how: 'webflow' },
  { id: 'clean', name: 'Clean Memphis', host: 'cleanmemphis.org', page: 'https://www.cleanmemphis.org/events/', get: 'https://www.cleanmemphis.org/events/', how: 'loop' },
  { id: 'sowing', name: 'Sowing Justice', host: 'sowingjustice.org', page: 'https://www.sowingjustice.org/', get: 'https://www.sowingjustice.org/', how: 'ld', follow: /href="([^"]*\/event-details\/[^"]+)"/g },
  { id: 'sierra', name: 'Sierra Club Chickasaw Group', host: 'sierraclub.org', page: 'https://www.sierraclub.org/tennessee/chickasaw', get: 'https://calendar.google.com/calendar/ical/s0f1snbap7bmf5h83ig97iud6s%40group.calendar.google.com/public/basic.ics', how: 'ics' }
];

/* A page that loads but looks nothing like it used to counts as a failure, so events are not wiped by a redesign. */
const LOOKS_RIGHT = { tribe: /"events"\s*:/, squarespace: /"(upcoming|past)"\s*:/, webflow: /w-dyn-/, loop: /e-loop-item|elementor/, ld: /<html/i, ics: /BEGIN:VCALENDAR/ };

async function grab(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'MidSouthEJCenterCalendar/1.0 (+https://www.midsouthejcenter.org)' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('page answered ' + r.status);
  return r.text();
}
export async function checkOne(src, get = grab) {
  const first = await get(src.get);
  if (!LOOKS_RIGHT[src.how].test(first)) throw new Error('page layout has changed');
  let raw;
  if (src.follow) {
    raw = []; const links = [...new Set([...first.matchAll(src.follow)].map(m => new URL(decode(m[1]), src.page).href))].filter(u => new URL(u).hostname.endsWith(src.host)).slice(0, 15);
    for (const u of links) raw.push(...read[src.how](await get(u)).map(e => ({ ...e, u })));
  } else raw = read[src.how](first);
  return raw.map(x => make(src, x)).filter(Boolean);
}
const same = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export async function run(old = {}, get = grab, now = Date.now()) {
  const today = central(now).d, sources = {}, all = [];
  for (const src of SOURCES) {
    const before = (old.events || []).filter(e => e.src === src.id), was = (old.sources || {})[src.id] || {};
    try { const ev = await checkOne(src, get); all.push(...ev); sources[src.id] = { ok: true }; }
    catch (e) { all.push(...before); sources[src.id] = { ok: false, why: String(e.message).slice(0, 120), since: was.ok === false ? was.since : today }; }
  }
  const seen = new Set(), events = all.filter(e => e.d >= today && !HIDE.some(w => e.n.toLowerCase().includes(w.toLowerCase()))).sort((a, b) => (a.d + (a.s || '')).localeCompare(b.d + (b.s || ''))).filter(e => { const k = e.d + same(e.n); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 60);
  return { checked: new Date(now).toISOString(), sources, events };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  let old = {}; try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const next = await run(old);
  for (const [k, v] of Object.entries(next.sources)) console.log(k.padEnd(8), v.ok ? 'ok' : 'PROBLEM: ' + v.why, next.events.filter(e => e.src === k).length, 'upcoming');
  const key = x => JSON.stringify([x.events, x.sources]), stale = !old.checked || Date.now() - Date.parse(old.checked) > 6.5 * 864e5;
  if (key(next) !== key(old) || stale) { await writeFile(OUT, JSON.stringify(next, null, 1) + '\n'); console.log('saved'); } else console.log('no change');
  if (Object.values(next.sources).every(v => !v.ok)) process.exit(1);
}
