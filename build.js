// Looks up today's answers and writes them to today.json, which the page reads.
// GitHub runs this on a schedule (.github/workflows/update.yml).
const fs = require('fs');
const path = require('path');
const sources = require('./sources');

const OUT = path.join(__dirname, 'today.json');

// Krillion rolls over at New York's midnight. The rest follow the machine's time
// zone, which the workflow sets with TZ.
const ZONES = { krillion: 'America/New_York' };
const today = zone => new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

// True once a game's answer for today is final and needs no more checking.
const isSettled = (game, saved) =>
  saved?.date === today(ZONES[game]) && saved.status === 'ready' && !saved.provisional;

async function lookUp(game, saved) {
  const date = today(ZONES[game]);
  let entry;
  try {
    const data = await sources[game](date);
    entry = data ? { status: 'ready', ...data } : { status: 'pending' };
  } catch (e) {
    console.error(`${game}: ${e.message}`);
    entry = { status: 'error' };
  }
  // A failed re-check must not wipe an answer already found for this date.
  if (entry.status !== 'ready' && saved?.date === date && saved.status === 'ready') return saved;
  return { ...entry, date };
}

async function build() {
  let old = {};
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')).games; } catch { /* first run */ }
  const games = {};
  await Promise.all(Object.keys(sources).map(async g => {
    games[g] = isSettled(g, old[g]) ? old[g] : await lookUp(g, old[g]);
  }));
  // Fixed order, so the file only changes when an answer does.
  const ordered = Object.fromEntries(Object.keys(sources).map(g => [g, games[g]]));
  fs.writeFileSync(OUT, JSON.stringify({ date: today(), games: ordered }, null, 2) + '\n');
  for (const [g, e] of Object.entries(ordered)) console.log(`${g}: ${e.status} (${e.date})`);
}

module.exports = { today, ZONES, isSettled, lookUp };

if (require.main === module) build();
