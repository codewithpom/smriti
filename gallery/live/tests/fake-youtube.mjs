// A stand-in for the two YouTube Data API calls the Hub makes: search.list and videos.list.
export const YOUTUBE_ENV = { YOUTUBE_API_KEY: 'top-secret-youtube' };

// A videos.list item. The default ids are real videos, so the player in a local try-out has something to play.
export function video(id, title, { duration = 'PT3M', channel = 'Demo channel', embeddable = true, privacy = 'public', live = 'none', region } = {}) {
  return {
    id,
    snippet: { title, channelTitle: channel, liveBroadcastContent: live, thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } } },
    contentDetails: { duration, ...(region ? { regionRestriction: region } : {}) },
    status: { embeddable, privacyStatus: privacy },
  };
}

const DEMO = [
  video('jNQXAC9IVRw', 'Me at the zoo', { duration: 'PT19S', channel: 'jawed' }),
  video('M7lc1UVf-VE', 'YouTube player demo', { duration: 'PT22M24S', channel: 'Google for Developers' }),
  video('dQw4w9WgXcQ', 'Never Gonna Give You Up', { duration: 'PT3M34S', channel: 'Rick Astley' }),
];

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

export function fakeYouTube(videos = DEMO) {
  const calls = [];
  const state = { fail: null, calls, videos };
  state.fetch = async (url, init = {}) => {
    const { host, pathname, searchParams } = new URL(url);
    if (host !== 'www.googleapis.com') throw new Error(`unexpected host ${host}`);
    const params = Object.fromEntries(searchParams);
    const path = pathname.replace('/youtube/v3/', '');
    calls.push({ path, params, url: String(url) });
    if (new Headers(init.headers).get('x-goog-api-key') !== YOUTUBE_ENV.YOUTUBE_API_KEY) return json({}, 401);
    const failed = state.fail?.(path, params);
    if (failed) return json({ error: { errors: [{ reason: failed.reason }], message: 'top-secret-detail' } }, failed.status);
    if (path === 'search') {
      const matching = state.videos.filter((item) => item.snippet.title.toLowerCase().includes(params.q));
      return json({ items: (matching.length ? matching : state.videos).map(({ id }) => ({ id: { videoId: id } })) });
    }
    if (path === 'videos') {
      const ids = params.id.split(',');
      return json({ items: state.videos.filter((item) => ids.includes(item.id)) });
    }
    return json({}, 404);
  };
  return state;
}
