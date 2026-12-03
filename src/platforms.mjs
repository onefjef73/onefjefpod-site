// Finds each episode's own page on Apple Podcasts, Spotify and Pocket Casts, so the
// listen buttons on an episode page open that episode instead of the show.
// Apple and Pocket Casts publish full episode lists. Spotify's public embed only shows
// the newest episode, so the Spotify links live in data/spotify-episodes.json and each
// rebuild adds the newest one (the workflow commits the file when it changes).
// If any service can't be reached, its buttons fall back to the show page.
import { readFile, writeFile } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const get = async (url, as = 'json') => {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${new URL(url).host} -> ${res.status}`);
  return as === 'json' ? res.json() : res.text();
};

// Titles are matched loosely: case, curly quotes, "&" vs "and" and punctuation don't count.
export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[’‘]/g, "'").replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

const idFrom = (url, re) => (String(url || '').match(re) || [])[1];

export async function episodeLinks(cfg, episodes, spotifyFile) {
  const out = {};
  const add = (slug, key, url) => { if (slug && url) (out[slug] ||= {})[key] = url; };
  const bySlugGuid = new Map(episodes.map((e) => [e.guid, e.slug]));
  const byTitle = new Map(episodes.map((e) => [norm(e.title), e.slug]));
  const byAudio = new Map(episodes.map((e) => [e.audio, e.slug]));
  const listen = (re) => cfg.listen.find((l) => re.test(l.url))?.url;

  // Apple Podcasts: the public lookup service, matched by the feed's episode ID.
  const appleId = idFrom(listen(/podcasts\.apple\.com/), /id(\d+)/);
  if (appleId) {
    try {
      const j = await get(`https://itunes.apple.com/lookup?id=${appleId}&entity=podcastEpisode&limit=200`);
      let n = 0;
      for (const r of j.results || []) {
        if (r.wrapperType !== 'podcastEpisode' || !r.trackViewUrl) continue;
        const slug = bySlugGuid.get(r.episodeGuid) || byTitle.get(norm(r.trackName));
        if (slug) { add(slug, 'apple', r.trackViewUrl.replace(/[?&]uo=\d+/, '')); n++; }
      }
      console.log(`  Apple Podcasts: episode links for ${n} episodes`);
    } catch (e) { console.log(`  Apple Podcasts: couldn't get episode links (${e.message})`); }
  }

  // Pocket Casts: the episode list its own web player uses, matched by audio file or title.
  const pcUrl = listen(/pocketcasts\.com/);
  const pcId = idFrom(pcUrl, /\/([0-9a-f-]{36})(?:[/?#]|$)/);
  if (pcId) {
    try {
      const j = await get(`https://podcast-api.pocketcasts.com/podcast/full/${pcId}`);
      const base = pcUrl.replace(/\/$/, '');
      let n = 0;
      for (const e of j.podcast?.episodes || []) {
        const slug = byAudio.get(e.url) || byTitle.get(norm(e.title));
        if (slug && e.uuid) { add(slug, 'pocketcasts', `${base}/${e.slug || 'episode'}/${e.uuid}`); n++; }
      }
      console.log(`  Pocket Casts: episode links for ${n} episodes`);
    } catch (e) { console.log(`  Pocket Casts: couldn't get episode links (${e.message})`); }
  }

  // Spotify: saved list, plus the newest episode from the public embed.
  const spShow = idFrom(listen(/open\.spotify\.com/), /show\/([A-Za-z0-9]{22})/);
  if (spShow) {
    let saved = [];
    try { saved = JSON.parse(await readFile(spotifyFile, 'utf8')); } catch {}
    try {
      const h = await get(`https://open.spotify.com/embed/show/${spShow}`, 'text');
      const nd = (h.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/) || [])[1];
      const ent = nd && JSON.parse(nd)?.props?.pageProps?.state?.data?.entity;
      if (ent?.type === 'episode' && ent.id && ent.name && !saved.some(([id]) => id === ent.id)) {
        saved.unshift([ent.id, ent.name]);
        await writeFile(spotifyFile, JSON.stringify(saved) + '\n');
        console.log(`  Spotify: added the newest episode, "${ent.name}"`);
      }
    } catch (e) { console.log(`  Spotify: couldn't check for a new episode (${e.message})`); }
    let n = 0;
    for (const [id, title] of saved) {
      const slug = byTitle.get(norm(title));
      if (slug && !out[slug]?.spotify) { add(slug, 'spotify', `https://open.spotify.com/episode/${id}`); n++; }
    }
    console.log(`  Spotify: episode links for ${n} episodes`);
  }
  return out;
}
