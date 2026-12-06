// 模拟 Emby 服务器（仅供开发测试）：实现本应用用到的 API 子集，媒体由 mock/generate.sh 生成。
// 用法：npm run mock  →  http://localhost:8096 ，账号 demo / demo

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'media');
const PORT = Number(process.env.PORT || 8096);
const TOKEN = 'mock-token';
const USER = { Id: 'u1', Name: 'demo', HasPassword: true, PrimaryImageTag: undefined, Policy: { IsAdministrator: true } };
const TICKS = 10_000_000;
const log = (...a) => process.env.QUIET || console.log(new Date().toISOString().slice(11, 19), ...a);
export const events = [];

const vid = (codec, w = 1280, h = 720) => ({ Type: 'Video', Index: 0, Codec: codec, Width: w, Height: h, DisplayTitle: `${h}p ${codec.toUpperCase()}`, VideoRange: 'SDR', Profile: 'Main' });
const aud = (i, codec, lang, ch, def = false) => ({ Type: 'Audio', Index: i, Codec: codec, Language: lang, Channels: ch, ChannelLayout: ch === 6 ? '5.1' : 'stereo', IsDefault: def, DisplayTitle: `${lang === 'chi' ? '中文' : lang === 'jpn' ? '日语' : 'English'} ${codec.toUpperCase()} ${ch === 6 ? '5.1' : '2.0'}${def ? ' (默认)' : ''}` });
const sub = (i, codec, lang, title, def = false) => ({ Type: 'Subtitle', Index: i, Codec: codec, Language: lang, Title: title, IsDefault: def, IsTextSubtitleStream: !['pgssub', 'dvdsub'].includes(codec), SupportsExternalStream: true, DisplayTitle: `${title} (${codec.toUpperCase()})` });

const items = {
  'v-movies': { Id: 'v-movies', Name: '电影', Type: 'CollectionFolder', CollectionType: 'movies', IsFolder: true, ImageTags: {} },
  'v-tv': { Id: 'v-tv', Name: '电视剧', Type: 'CollectionFolder', CollectionType: 'tvshows', IsFolder: true, ImageTags: {} },
  m1: {
    Id: 'm1', Name: '天空测试', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2021, OfficialRating: 'PG-13', CommunityRating: 8.3,
    RunTimeTicks: 90 * TICKS, Genres: ['科幻', '冒险'], Overview: '一部用于测试的 MKV 影片：HEVC 视频、EAC3 与 DTS 两条音轨、ASS 特效字幕与 SRT 字幕。'.repeat(3),
    Taglines: ['天空之外，还有天空'], DateCreated: '2026-11-30T00:00:00Z', PremiereDate: '2021-05-01T00:00:00Z',
    ImageTags: { Primary: 'p1' }, BackdropImageTags: ['b1'], People: [{ Id: 'p1', Name: '测试演员', Role: '主角', Type: 'Actor', PrimaryImageTag: 'x' }],
    Studios: [{ Name: 'Lumen Studio' }],
    container: 'mkv', streams: [vid('hevc', 1920, 1080), aud(1, 'eac3', 'eng', 6, true), aud(2, 'dts', 'jpn', 6), sub(3, 'ass', 'chi', '简体 特效', true), sub(4, 'subrip', 'chi', '简体 SRT'), sub(5, 'pgssub', 'eng', 'English PGS')],
    Chapters: [0, 30, 60].map((s, i) => ({ StartPositionTicks: s * TICKS, Name: `第 ${i + 1} 章`, MarkerType: 'Chapter' })),
  },
  m2: {
    Id: 'm2', Name: '海洋演示', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2019, CommunityRating: 7.1, RunTimeTicks: 90 * TICKS,
    Genres: ['纪录片'], Overview: 'H.264 + TrueHD 的 MKV，用于测试音频转码。', DateCreated: '2026-11-20T00:00:00Z',
    ImageTags: { Primary: 'p2' }, BackdropImageTags: ['b2'], container: 'mkv',
    streams: [vid('h264'), aud(1, 'truehd', 'eng', 6, true), aud(2, 'aac', 'chi', 2), sub(3, 'subrip', 'chi', '简体')],
  },
  m3: {
    Id: 'm3', Name: '普通 MP4', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2020, RunTimeTicks: 90 * TICKS,
    Genres: ['剧情'], Overview: '浏览器可以直接播放的 MP4 文件。', DateCreated: '2026-11-10T00:00:00Z',
    ImageTags: { Primary: 'p3' }, BackdropImageTags: ['b3'], container: 'mp4', streams: [vid('h264'), aud(1, 'aac', 'eng', 2, true)],
    UserData: { PlaybackPositionTicks: 40 * TICKS, PlayedPercentage: 44, Played: false, IsFavorite: true },
  },
  m4: {
    Id: 'm4', Name: '原始 MKV：HEVC 10bit + EAC3', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2023, RunTimeTicks: 60 * TICKS,
    Genres: ['测试'], Overview: '真实的 MKV 文件，用于测试浏览器本地转封装（HEVC Main10 + EAC3 5.1 + AAC）。', DateCreated: '2026-12-05T00:00:00Z',
    ImageTags: { Primary: 'p1' }, BackdropImageTags: ['b1'], container: 'mkv', file: 'mkv/hevc_eac3.mkv',
    streams: [vid('hevc', 1280, 720), aud(1, 'eac3', 'eng', 6, true), aud(2, 'aac', 'chi', 2)],
  },
  m5: {
    Id: 'm5', Name: '原始 MKV：H.264 + AC3', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2022, RunTimeTicks: 60 * TICKS,
    Genres: ['测试'], Overview: '真实的 MKV 文件（H.264 B 帧 + AC3 5.1 + AAC）。', DateCreated: '2026-12-04T00:00:00Z',
    ImageTags: { Primary: 'p2' }, BackdropImageTags: ['b2'], container: 'mkv', file: 'mkv/h264_ac3_pgs.mkv',
    streams: [vid('h264'), aud(1, 'ac3', 'eng', 6, true), aud(2, 'aac', 'chi', 2), sub(3, 'pgssub', 'chi', '中文 PGS')],
  },
  m8: {
    Id: 'm8', Name: '原始 MKV：多条内嵌字幕', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2020, RunTimeTicks: 60 * TICKS,
    Genres: ['测试'], Overview: 'PGS、SRT、ASS 字幕都内嵌在 MKV 里，用于测试网页端字幕。', DateCreated: '2026-12-01T00:00:00Z',
    ImageTags: { Primary: 'p2' }, BackdropImageTags: ['b2'], container: 'mkv', file: 'mkv/h264_multisub.mkv',
    streams: [vid('h264'), aud(1, 'ac3', 'eng', 6, true), aud(2, 'aac', 'chi', 2), sub(3, 'pgssub', 'chi', '中文 PGS'), sub(4, 'subrip', 'chi', '中文 SRT'), sub(5, 'ass', 'chi', '中文 ASS')],
  },
  m9: {
    Id: 'm9', Name: '原始 MKV：超高码率 50 Mbps', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2019, RunTimeTicks: 90 * TICKS,
    Genres: ['测试'], Overview: '1080p 50 Mbps，用于测试高码率缓冲。', DateCreated: '2026-11-30T00:00:00Z',
    ImageTags: { Primary: 'p1' }, BackdropImageTags: ['b1'], container: 'mkv', file: 'mkv/h264_highrate.mkv', Bitrate: 51000000,
    streams: [vid('h264', 1920, 1080), aud(1, 'ac3', 'eng', 2, true)],
  },
  m6: {
    Id: 'm6', Name: '原始 MKV：H.264 + DTS', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2021, RunTimeTicks: 60 * TICKS,
    Genres: ['测试'], Overview: '真实的 MKV 文件（DTS 5.1 + AC3），用于测试浏览器内 DTS 转码。', DateCreated: '2026-12-03T00:00:00Z',
    ImageTags: { Primary: 'p3' }, BackdropImageTags: ['b3'], container: 'mkv', file: 'mkv/h264_dts.mkv',
    streams: [vid('h264'), aud(1, 'dts', 'eng', 6, true), aud(2, 'ac3', 'chi', 6)],
  },
  m7: {
    Id: 'm7', Name: '原始 MKV：H.264 + TrueHD', Type: 'Movie', MediaType: 'Video', ParentId: 'v-movies', ProductionYear: 2021, RunTimeTicks: 60 * TICKS,
    Genres: ['测试'], Overview: '真实的 MKV 文件（TrueHD 5.1），用于测试浏览器内 TrueHD 转码。', DateCreated: '2026-12-02T00:00:00Z',
    ImageTags: { Primary: 'p1' }, BackdropImageTags: ['b1'], container: 'mkv', file: 'mkv/h264_truehd.mkv',
    streams: [vid('h264'), aud(1, 'truehd', 'eng', 6, true)],
  },
  s1: {
    Id: 's1', Name: '演示剧集', Type: 'Series', IsFolder: true, ParentId: 'v-tv', ProductionYear: 2024, Status: 'Continuing', CommunityRating: 8.8,
    Genres: ['剧情', '悬疑'], Overview: '一部三集的测试剧集，用于测试下一集、跳过片头等功能。', DateCreated: '2026-12-01T00:00:00Z',
    ImageTags: { Primary: 'p4' }, BackdropImageTags: ['b4'], UserData: { UnplayedItemCount: 3 },
  },
  se1: { Id: 'se1', Name: '第 1 季', Type: 'Season', IsFolder: true, IndexNumber: 1, SeriesId: 's1', SeriesName: '演示剧集', ParentId: 's1', ImageTags: { Primary: 'p5' }, UserData: { UnplayedItemCount: 3 } },
  p1: { Id: 'p1', Name: '测试演员', Type: 'Person', ImageTags: { Primary: 'x' }, Overview: '一位虚构的演员。' },
};
for (const e of [1, 2, 3]) {
  items[`e${e}`] = {
    Id: `e${e}`, Name: ['启程', '迷雾', '归来'][e - 1], Type: 'Episode', MediaType: 'Video', IndexNumber: e, ParentIndexNumber: 1,
    SeriesId: 's1', SeriesName: '演示剧集', SeasonId: 'se1', SeasonName: '第 1 季', ParentId: 'se1', RunTimeTicks: 45 * TICKS,
    Overview: `第 ${e} 集的剧情简介。`, ImageTags: { Primary: `e${e}` }, ParentBackdropItemId: 's1', ParentBackdropImageTags: ['b4'], SeriesPrimaryImageTag: 'p4',
    container: 'mkv', streams: [vid('h264'), aud(1, 'ac3', 'chi', 6, true)], DateCreated: `2026-12-0${e}T00:00:00Z`,
    Chapters: [
      { StartPositionTicks: 0, Name: '开始', MarkerType: 'Chapter' },
      { StartPositionTicks: 3 * TICKS, Name: 'Intro', MarkerType: 'IntroStart' },
      { StartPositionTicks: 12 * TICKS, Name: 'Intro End', MarkerType: 'IntroEnd' },
      { StartPositionTicks: 35 * TICKS, Name: 'Credits', MarkerType: 'CreditsStart' },
    ],
  };
}
const userData = {};
const ud = (id) => (userData[id] ||= { PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false, ...(items[id].UserData || {}) });

function dto(it, full = false) {
  const { streams, container, UserData, file, ...rest } = it;
  const o = { ...rest, ServerId: 'mock', UserData: ud(it.Id) };
  if (it.RunTimeTicks && o.UserData.PlaybackPositionTicks) o.UserData.PlayedPercentage = (o.UserData.PlaybackPositionTicks / it.RunTimeTicks) * 100;
  if (streams) {
    o.Container = container;
    o.MediaStreams = streams;
    o.MediaSources = [mediaSource(it)];
    if (!full) delete o.MediaSources;
  }
  return o;
}

function mediaSource(it) {
  return {
    Id: it.Id, Name: it.Name, Container: it.container, Protocol: 'File', RunTimeTicks: it.RunTimeTicks, Size: it.file ? fs.statSync(path.join(ROOT, it.file)).size : 1.5e9, Bitrate: it.Bitrate || 8e6,
    SupportsDirectPlay: false, SupportsDirectStream: false, SupportsTranscoding: true, MediaStreams: it.streams,
    DefaultAudioStreamIndex: it.streams.find((s) => s.Type === 'Audio' && s.IsDefault)?.Index,
    DefaultSubtitleStreamIndex: it.streams.find((s) => s.Type === 'Subtitle' && s.IsDefault)?.Index,
  };
}

function list(arr, q) {
  let r = arr;
  if (q.SearchTerm) r = r.filter((i) => i.Name.toLowerCase().includes(q.SearchTerm.toLowerCase()));
  if (q.Filters?.includes('IsFavorite')) r = r.filter((i) => ud(i.Id).IsFavorite);
  if (q.Filters?.includes('IsUnplayed')) r = r.filter((i) => !ud(i.Id).Played);
  if (q.Filters?.includes('IsPlayed')) r = r.filter((i) => ud(i.Id).Played);
  if (q.SortBy?.startsWith('DateCreated')) r = [...r].sort((a, b) => (b.DateCreated || '').localeCompare(a.DateCreated || ''));
  else r = [...r].sort((a, b) => a.Name.localeCompare(b.Name, 'zh'));
  if (q.SortOrder === 'Descending' && !q.SortBy?.startsWith('DateCreated')) r.reverse();
  const start = Number(q.StartIndex || 0);
  const limit = Number(q.Limit || 1000);
  return { Items: r.slice(start, start + limit).map((i) => dto(i)), TotalRecordCount: r.length };
}

function queryItems(q) {
  let r = Object.values(items).filter((i) => !['CollectionFolder', 'Person'].includes(i.Type) || q.IncludeItemTypes?.includes('Person'));
  if (q.IncludeItemTypes) r = r.filter((i) => q.IncludeItemTypes.split(',').includes(i.Type));
  if (q.ParentId) {
    r = q.Recursive === 'true' ? r.filter((i) => i.ParentId === q.ParentId || items[i.ParentId]?.ParentId === q.ParentId || items[items[i.ParentId]?.ParentId]?.ParentId === q.ParentId) : r.filter((i) => i.ParentId === q.ParentId);
  }
  if (q.PersonIds) r = r.filter((i) => i.People?.some((p) => p.Id === q.PersonIds));
  return list(r, q);
}

function playbackDecision(it, body, q) {
  const profile = body?.DeviceProfile || {};
  const audioIdx = q.AudioStreamIndex !== undefined ? Number(q.AudioStreamIndex) : it.streams.find((s) => s.Type === 'Audio' && s.IsDefault)?.Index;
  const audio = it.streams.find((s) => s.Index === audioIdx);
  const video = it.streams.find((s) => s.Type === 'Video');
  const ms = mediaSource(it);
  const dp = (profile.DirectPlayProfiles || []).find((p) => p.Container.split(',').includes(it.container) && p.VideoCodec.split(',').includes(video.Codec) && p.AudioCodec.split(',').includes(audio.Codec));
  if (dp && q.EnableDirectPlay !== 'false' && audioIdx === ms.DefaultAudioStreamIndex) {
    ms.SupportsDirectPlay = true;
    return ms;
  }
  const tp = (profile.TranscodingProfiles || []).find((p) => p.Protocol === 'hls') || {};
  const reasons = [];
  if (!['mp4', 'm4v'].includes(it.container)) reasons.push('ContainerNotSupported');
  if (!(tp.VideoCodec || '').split(',').includes(video.Codec)) reasons.push('VideoCodecNotSupported');
  if (!(tp.AudioCodec || '').split(',').includes(audio.Codec)) reasons.push('AudioCodecNotSupported');
  const subIdx = q.SubtitleStreamIndex !== undefined ? Number(q.SubtitleStreamIndex) : -1;
  const s = it.streams.find((x) => x.Index === subIdx);
  if (s && !s.IsTextSubtitleStream) reasons.push('SubtitleCodecNotSupported');
  if (!reasons.length) reasons.push('ContainerNotSupported');
  const psid = `ps-${Date.now()}`;
  ms.TranscodingUrl = `/videos/${it.Id}/master.m3u8?MediaSourceId=${it.Id}&PlaySessionId=${psid}&api_key=${TOKEN}&VideoCodec=h264&AudioCodec=aac&TranscodeReasons=${reasons.join(',')}`;
  ms.TranscodingSubProtocol = 'hls';
  ms.TranscodingContainer = tp.Container || 'ts';
  ms.MediaStreams = it.streams.map((st) =>
    st.Type === 'Subtitle' ? { ...st, DeliveryMethod: st.IsTextSubtitleStream ? 'External' : 'Encode', DeliveryUrl: st.IsTextSubtitleStream ? `/Videos/${it.Id}/${it.Id}/Subtitles/${st.Index}/0/Stream.${st.Codec === 'ass' ? 'ass' : 'vtt'}?api_key=${TOKEN}` : undefined } : st,
  );
  return { ms, psid };
}

function sendFile(req, res, file, type) {
  if (!fs.existsSync(file)) return send(res, 404, 'not found');
  const size = fs.statSync(file).size;
  const range = req.headers.range;
  if (range) {
    const [a, b] = range.replace('bytes=', '').split('-');
    const start = Number(a);
    const end = Math.min(size - 1, b ? Number(b) : size - 1);
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    const rs = fs.createReadStream(file, { start, end, highWaterMark: 64 * 1024 });
    const bps = Number(process.env.MOCK_BPS || 0); // 测试用：限速（字节/秒）
    if (bps) {
      rs.on('data', (c) => { if (!res.write(c)) rs.pause(); rs.pause(); setTimeout(() => rs.resume(), (c.length / bps) * 1000); });
      rs.on('end', () => res.end());
      res.on('close', () => rs.destroy());
    } else rs.pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  }
}

function send(res, code, body) {
  if (body === undefined) {
    res.writeHead(code);
    return res.end();
  }
  const json = typeof body !== 'string';
  res.writeHead(code, { 'Content-Type': json ? 'application/json' : 'text/plain; charset=utf-8' });
  res.end(json ? JSON.stringify(body) : body);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return send(res, 204);
  const u = new URL(req.url, 'http://x');
  const q = Object.fromEntries(u.searchParams);
  let p = u.pathname.replace(/^\/emby/i, '');
  // 模拟把 lumen.html 放进 Emby 的 dashboard-ui 目录
  if (p === '/web/lumen.html') {
    const f = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'dist-single', 'lumen.html');
    if (fs.existsSync(f)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(f).pipe(res);
    }
  }
  let body = null;
  if (req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || 'null');
    } catch {
      body = null;
    }
  }
  const authed = q['X-Emby-Token'] === TOKEN || q.api_key === TOKEN;
  const pub = /^\/(System\/Info\/Public|Users\/Public|Users\/AuthenticateByName)$/i.test(p) || /\/Images\//.test(p) || /\.(ts|m3u8)$/.test(p);
  if (!pub && !authed) return send(res, 401, 'unauthorized');
  if (!/\.ts$|Progress/.test(p)) log(req.method, p, u.search.length > 120 ? u.search.slice(0, 120) + '…' : u.search);
  let m;

  if (p === '/System/Info/Public') return send(res, 200, { ServerName: 'Mock Emby', Version: '4.10.3.0', Id: 'mock' });
  if (p === '/Users/Public') return send(res, 200, [USER]);
  if (p === '/Users/AuthenticateByName') {
    if (body?.Username === 'demo' && body?.Pw === 'demo') return send(res, 200, { User: USER, AccessToken: TOKEN, ServerId: 'mock' });
    return send(res, 401, 'Invalid username or password');
  }
  if (p === '/Sessions/Logout') return send(res, 204);
  if ((m = p.match(/^\/Users\/u1\/Views$/))) return send(res, 200, { Items: [dto(items['v-movies']), dto(items['v-tv'])], TotalRecordCount: 2 });
  if (p === '/Users/u1/Items/Resume') return send(res, 200, list(Object.values(items).filter((i) => i.MediaType === 'Video' && ud(i.Id).PlaybackPositionTicks > 0), q));
  if (p === '/Users/u1/Items/Latest') return send(res, 200, queryItems({ ...q, Recursive: 'true', IncludeItemTypes: q.ParentId === 'v-tv' ? 'Series' : 'Movie', SortBy: 'DateCreated' }).Items);
  if (p === '/Users/u1/Items') return send(res, 200, queryItems(q));
  if ((m = p.match(/^\/Users\/u1\/Items\/([^/]+)$/))) return items[m[1]] ? send(res, 200, dto(items[m[1]], true)) : send(res, 404, 'not found');
  if (p === '/Shows/NextUp') return send(res, 200, list(['e1', 'e2', 'e3'].map((i) => items[i]).filter((e) => !ud(e.Id).Played && (!q.SeriesId || e.SeriesId === q.SeriesId)).slice(0, 1), q));
  if ((m = p.match(/^\/Shows\/([^/]+)\/Seasons$/))) return send(res, 200, list([items.se1], q));
  if ((m = p.match(/^\/Shows\/([^/]+)\/Episodes$/))) return send(res, 200, { ...list(['e1', 'e2', 'e3'].map((i) => items[i]), {}), Items: ['e1', 'e2', 'e3'].map((i) => dto(items[i])) });
  if ((m = p.match(/^\/Items\/([^/]+)\/Similar$/))) return send(res, 200, list(Object.values(items).filter((i) => i.Type === 'Movie' && i.Id !== m[1]), q));
  if (p === '/Persons') return send(res, 200, list([items.p1], q));
  if ((m = p.match(/^\/Users\/u1\/(FavoriteItems|PlayedItems)\/([^/]+)$/))) {
    const d = ud(m[2]);
    if (m[1] === 'FavoriteItems') d.IsFavorite = req.method === 'POST';
    else Object.assign(d, { Played: req.method === 'POST', PlaybackPositionTicks: 0 });
    return send(res, 200, d);
  }
  if ((m = p.match(/^\/Items\/([^/]+)\/Images\/(\w+)/))) {
    const [, id, type] = m;
    const name = type === 'Backdrop' ? `${id}-Backdrop.jpg` : `${id}-${type}.jpg`;
    const alias = { se1: 'se1', p1: 'p1' };
    return sendFile(req, res, path.join(ROOT, 'img', alias[id] ? `${alias[id]}-${type}.jpg` : name), 'image/jpeg');
  }
  if ((m = p.match(/^\/Users\/u1\/Images\/Primary$/))) return send(res, 404, 'no image');
  if ((m = p.match(/^\/Items\/([^/]+)\/PlaybackInfo$/))) {
    const it = items[m[1]];
    const d = playbackDecision(it, body, q);
    events.push({ type: 'PlaybackInfo', id: it.Id, query: q });
    if (d.SupportsDirectPlay) return send(res, 200, { MediaSources: [d], PlaySessionId: `ps-${Date.now()}` });
    return send(res, 200, { MediaSources: [d.ms], PlaySessionId: d.psid });
  }
  if ((m = p.match(/^\/Videos\/([^/]+)\/stream(?:\.mkv)?$/i)) && items[m[1]]?.file) {
    events.push({ type: 'rawRange', id: m[1], range: req.headers.range || '' });
    // 测试用：MOCK_RAW=stall 模拟卡住，MOCK_RAW=norange 模拟不支持 Range
    if (process.env.MOCK_RAW === 'stall') return;
    if (process.env.MOCK_RAW === 'norange' || process.env.MOCK_RAW === 'norange-all') delete req.headers.range;
    return sendFile(req, res, path.join(ROOT, items[m[1]].file), 'video/x-matroska');
  }
  if ((m = p.match(/^\/Items\/([^/]+)\/Download$/i)) && items[m[1]]?.file) {
    events.push({ type: 'download', id: m[1], range: req.headers.range || '' });
    if (process.env.MOCK_RAW === 'norange-all') delete req.headers.range;
    return sendFile(req, res, path.join(ROOT, items[m[1]].file), 'video/x-matroska');
  }
  if ((m = p.match(/^\/Videos\/([^/]+)\/stream\.(\w+)$/i))) return sendFile(req, res, path.join(ROOT, 'src', `${m[1]}.mp4`), 'video/mp4');
  if ((m = p.match(/^\/videos\/([^/]+)\/master\.m3u8$/i))) {
    const f = path.join(ROOT, 'hls', m[1], 'main.m3u8');
    if (!fs.existsSync(f)) return send(res, 404, 'no hls');
    const text = fs.readFileSync(f, 'utf8').replace(/^(seg\d+\.ts)$/gm, `$1?api_key=${TOKEN}`);
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    return res.end(text);
  }
  if ((m = p.match(/^\/videos\/([^/]+)\/(seg\d+\.ts)$/i))) return sendFile(req, res, path.join(ROOT, 'hls', m[1], m[2]), 'video/mp2t');
  if ((m = p.match(/^\/Videos\/([^/]+)\/[^/]+\/Subtitles\/(\d+)(?:\/\d+)?\/Stream\.(vtt|ass)$/i))) {
    const ext = m[3].toLowerCase();
    return sendFile(req, res, path.join(ROOT, 'subs', `${m[1]}-${m[2]}.${ext}`), ext === 'vtt' ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8');
  }
  if ((m = p.match(/^\/Videos\/([^/]+)\/index\.bif$/i))) return sendFile(req, res, path.join(ROOT, `${m[1]}.bif`), 'application/octet-stream');
  if ((m = p.match(/^\/Sessions\/Playing(\/Progress|\/Stopped)?$/))) {
    events.push({ type: `Playing${m[1] || ''}`, body });
    if (body?.ItemId && body.PositionTicks !== undefined && items[body.ItemId]) ud(body.ItemId).PlaybackPositionTicks = body.PositionTicks;
    return send(res, 204);
  }
  if (p === '/Videos/ActiveEncodings') {
    events.push({ type: 'StopEncoding', query: q });
    return send(res, 204);
  }
  if (p === '/__events') return send(res, 200, events);
  return send(res, 404, `mock: no route ${p}`);
});

server.listen(PORT, () => console.log(`Mock Emby on http://localhost:${PORT}  (user: demo / demo)`));
