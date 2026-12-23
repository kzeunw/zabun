// One function per game. Each takes a date ("2026-12-24") and returns the answer
// data, or null when nothing has been posted for that date yet. If no source
// could even be reached, it throws, so the page can tell "not posted" from "offline".

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const UA = 'Mozilla/5.0 (compatible; daily-answers/1.0)';

async function get(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null; // page for that day doesn't exist yet
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.text();
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…' };

const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

// Strip tags and collapse whitespace into one readable line.
const text = html => decode(html
  .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const parts = date => {
  const [y, m, d] = date.split('-').map(Number);
  return { y, d, month: MONTHS[m - 1] };
};

// Days from one date to another, counted in UTC so clock changes don't matter.
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

// Split "A, B (x, y), C" on commas that aren't inside brackets.
const splitList = s => s.split(/,\s+(?![^(]*\))/).map(x => x.trim()).filter(Boolean);

// ---------- Wordle and Connections: the NYT's own daily files ----------

async function wordle(date) {
  const body = await get(`https://www.nytimes.com/svc/wordle/v2/${date}.json`);
  if (!body) return null;
  const j = JSON.parse(body);
  if (!j.solution || j.print_date !== date) return null;
  return { number: j.days_since_launch, answer: j.solution, sources: ['nytimes.com'] };
}

async function connections(date) {
  const body = await get(`https://www.nytimes.com/svc/connections/v2/${date}.json`);
  if (!body) return null;
  const j = JSON.parse(body);
  if (!j.categories?.length || j.print_date !== date) return null;
  return {
    number: daysBetween('2023-06-12', date) + 1,
    groups: j.categories.map(c => ({
      title: c.title,
      cards: c.cards.map(k => k.content ?? k.image_alt_text ?? '?'),
    })),
    sources: ['nytimes.com'],
  };
}

// ---------- Spotle: several guides, most common answer wins ----------
// Every parser insists on finding today's date next to the answer, because most
// of these pages keep showing yesterday's artist until someone updates them.

const SPOTLE = [
  {
    name: 'wordanswer.today',
    url: date => `https://wordanswer.today/spotle-hint-answer/${date}`,
    read(html, { month, d, y }) {
      const m = html.match(/Reveal the artist<\/summary><p[^>]*>([\s\S]*?)<\/p><p[^>]*>([\s\S]*?)<\/p>/);
      return m && text(m[2]).includes(`${month} ${d}, ${y}`) ? text(m[1]) : null;
    },
  },
  {
    name: 'fossbytes.com',
    url: () => 'https://fossbytes.com/spotle-hints-answer-for-today/',
    read(html, { month, d, y }) {
      if (!html.includes(`${month} ${d}, ${y}`)) return null;
      const m = html.match(new RegExp(
        `Spotle Answer For ${month} ${d}</h\\d>[\\s\\S]{0,600}?answer (?:was|is)\\s*<strong[^>]*>([\\s\\S]*?)</strong>`, 'i'));
      return m && text(m[1]);
    },
  },
  {
    name: 'gfinityesports.com',
    url: () => 'https://www.gfinityesports.com/article/spotle-answer-today',
    read(html, { month, d, y }) {
      const t = text(html);
      if (!t.includes(`answer for ${month} ${d}, ${y}`)) return null;
      const m = t.match(new RegExp(
        `Spotle Answer for Today \\(${month} ${d}\\).{0,400}?here is the answer:\\s*(.{1,60}?)\\.?\\s*We'll update`, 'i'));
      return m && m[1];
    },
  },
  {
    name: 'ggrecon.com',
    url: () => 'https://www.ggrecon.com/word-games/spotle-answer-today/',
    read(html, { month, d, y }) {
      const m = text(html).match(new RegExp(
        `answer for \\w+, ${month} ${d}(?:st|nd|rd|th)?,? ${y},?\\s*is\\s+(.{1,60}?)\\s+We[’']ll be back`, 'i'));
      return m && m[1];
    },
  },
];

const PLACEHOLDER = /^(tba|tbd|n\/a|unknown|coming soon|\?+|-+)$/i;
const key = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '') || s;

async function spotle(date) {
  const results = await Promise.allSettled(SPOTLE.map(async s => {
    const html = await get(s.url(date));
    const answer = html && s.read(html, parts(date))?.trim();
    return answer && !PLACEHOLDER.test(answer) ? { name: s.name, answer } : null;
  }));
  if (results.every(r => r.status === 'rejected')) throw results[0].reason;

  const votes = new Map();
  for (const r of results) {
    if (!r.value) continue;
    const k = key(r.value.answer);
    if (!votes.has(k)) votes.set(k, []);
    votes.get(k).push(r.value);
  }
  const ranked = [...votes.values()].sort((a, b) => b.length - a.length);
  if (!ranked.length) return null;
  return {
    number: daysBetween('2022-04-30', date) + 1,
    answer: ranked[0][0].answer,
    sources: ranked[0].map(v => v.name),
    // Others named a different artist: worth showing rather than hiding.
    disputed: ranked.slice(1).map(v => v[0].answer),
    // Keep checking until two sites agree and nobody disagrees.
    provisional: ranked.length > 1 || ranked[0].length < 2,
  };
}

// ---------- Krillion ----------

function readBeebom(html, { month, d, y }) {
  const title = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '');
  if (!title.includes(`${month} ${d}, ${y}`)) return null;
  const questions = html.split(/<h3\b[^>]*>\s*(?=Prompt \d+:)/i).slice(1).map(chunk => {
    const tiers = {};
    for (const [, row] of chunk.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const [tier, answers] = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c => text(c[1]));
      if (tier && answers) tiers[tier.split(/\s*[–-]\s*\d/)[0].toLowerCase()] ??= answers;
    }
    return {
      prompt: text(chunk.split(/<\/h3>/i)[0]).replace(/^Prompt \d+:\s*/i, ''),
      top: tiers['one in a krillion'] ?? null,
      deep: splitList(tiers['deep cut'] ?? ''),
      rare: splitList(tiers['rare'] ?? ''),
    };
  });
  return { number: +title.match(/#(\d+)/)?.[1] || null, questions };
}

function readKrillionGuide(html, { month, d, y }) {
  const head = text(html).match(/DAILY DIVE #(\d+) (\w+ \d+, \d{4})/i);
  if (head?.[2] !== `${month} ${d}, ${y}`) return null;
  const questions = html.split('<article class="prompt-card"').slice(1).map(chunk => {
    const pick = tier => [...chunk.matchAll(
      new RegExp(`data-tier="${tier}"[\\s\\S]*?<strong>([\\s\\S]*?)</strong>`, 'g'))].map(m => text(m[1]));
    return {
      prompt: text(chunk.match(/<h2>([\s\S]*?)<\/h2>/)?.[1] ?? ''),
      top: pick('krillion')[0] ?? null,
      deep: pick('deepcut'),
      rare: pick('rare'),
    };
  });
  return { number: +head[1], questions };
}

const KRILLION = [
  { name: 'beebom.com', url: 'https://beebom.com/puzzle/krillion-answers-today/', read: readBeebom },
  { name: 'krillionanswersguide.com', url: 'https://krillionanswersguide.com/', read: readKrillionGuide },
];

async function krillion(date) {
  const errors = [];
  for (const s of KRILLION) {
    try {
      const html = await get(s.url);
      const found = html && s.read(html, parts(date));
      // Half-finished posts happen, so wait until all seven top answers are there.
      if (found?.questions.length === 7 && found.questions.every(q => q.prompt && q.top)) {
        return { ...found, sources: [s.name] };
      }
    } catch (e) { errors.push(e); }
  }
  if (errors.length === KRILLION.length) throw errors[0];
  return null;
}

module.exports = { wordle, connections, spotle, krillion };
