import { ApifyClient } from 'apify-client';
import { config, requireEnv } from '../config.js';

let client = null;
function getClient() {
  if (!client) client = new ApifyClient({ token: requireEnv('APIFY_TOKEN') });
  return client;
}

const ACTOR = 'clockworks/tiktok-scraper';

function toItem(kw, video) {
  const id = video.id;
  if (!id) return null;

  const text = video.text || '';
  const title = text.split('\n')[0].slice(0, 120) || null;

  return {
    source: 'tiktok',
    externalId: id,
    keyword: kw.term,
    url: video.webVideoUrl,
    title,
    text,
    publishedAt: video.createTimeISO ? new Date(video.createTimeISO) : null,
    raw: video,
  };
}

export async function searchTikTok(kw, cfg = {}) {
  const query =
    (kw.channel_queries?.tiktok && kw.channel_queries.tiktok.trim()) ||
    kw.term.trim();

  const limit = cfg.resultsPerQuery ?? config.search.resultsPerQuery ?? 10;

  const run = await getClient().actor(ACTOR).call({
    searchQueries: [query],
    resultsPerPage: limit,
    shouldDownloadVideos: false,
    shouldDownloadCovers: false,
    shouldDownloadAvatars: false,
    shouldDownloadMusicCovers: false,
    shouldDownloadSlideshowImages: false,
    shouldDownloadSubtitles: false,
  });

  const { items } = await getClient().dataset(run.defaultDatasetId).listItems();

  return items
    .map((video) => toItem(kw, video))
    .filter(Boolean)
    .slice(0, limit);
}