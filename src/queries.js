const NIGERIA_PLACES = [
  'Nigeria', 'Naija', 'naira', 'wahala', 'abeg', 'jare', 'LUTH', 'UCH', 'NHIS',
  'Lagos', 'Abuja', '"Port Harcourt"', 'Kano', 'Ibadan', 'Enugu', 'Calabar',
  'Osogbo', 'Jos', 'Kaduna',
];

// Returns an object shaped like a row of the old `keywords` table, so the
// existing source modules work unchanged.
//
// X query rules:
//   - Single-word topics (cancer, chemo) get an exact phrase + place clause.
//     "cancer" alone is too broad, so requiring a Nigerian place is useful.
//   - Multi-word topics (governor otu, bassey otu) do NOT get quotes or a
//     place clause. Quoted, they require words adjacent, which nobody writes.
//     Unquoted, X treats the words as AND. The topic is already specific
//     enough to stand alone; the place is implied.
//   - Retweets are always excluded.
export function buildKw(topic, geography) {
  const places =
    geography === 'Nigeria' ? NIGERIA_PLACES : [geography.includes(' ') ? `"${geography}"` : geography];

  const xQuery = topic.includes(' ')
    ? `${topic} -filter:retweets`
    : `"${topic}" (${places.join(' OR ')}) -filter:retweets`;

  return {
    term: topic,
    query: xQuery,
    channel_queries: {
      facebook: `${topic} ${geography}`,
      tiktok: `${topic} ${geography}`,
    },
  };
}
