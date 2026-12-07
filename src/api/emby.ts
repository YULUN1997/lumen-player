// Emby REST API 客户端
// 认证信息通过查询参数（X-Emby-*）传递，避免 GET 请求触发 CORS 预检，提高跨域部署的兼容性。

import type {
  AuthResult,
  BaseItem,
  ItemsResult,
  PlaybackInfoResponse,
  PublicSystemInfo,
  UserDto,
} from './types';
import { storage, type Session } from '../lib/storage';
import { deviceName } from '../lib/platform';

export const APP_NAME = 'Lumen';
export const APP_VERSION = '1.3.3';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export type Query = Record<string, string | number | boolean | undefined | null>;

/** 列表字段：卡片和详情页常用 */
export const LIST_FIELDS =
  'PrimaryImageAspectRatio,ProductionYear,PremiereDate,EndDate,Status,CommunityRating,OfficialRating,RunTimeTicks,ChildCount,RecursiveItemCount,BasicSyncInfo';

/** 把用户输入的服务器地址规范化，返回候选地址列表（按尝试顺序） */
/**
 * 整理用户输入的地址：手机中文输入法常常打出全角符号（“：”“。”“．”“／”），
 * 看起来一样但无法连接；这里统一换成半角，并去掉空白和不可见字符
 */
export function normalizeAddress(input: string): string {
  let s = (input || '').normalize('NFKC');
  s = s
    .replace(/[\u3002\uff61\u3001\uff0c,]/g, '.') // 。｡、，,
    .replace(/[\u200b-\u200f\u2060\ufeff\s]/g, '')
    .replace(/[.。]+$/, '');
  // 协议名大小写、少写冒号或斜杠
  s = s.replace(/^(https?)[:]?\/{0,2}(?=[^/])/i, (_m, p: string) => `${p.toLowerCase()}://`);
  return s;
}

export function candidateServerUrls(input: string): string[] {
  let s = normalizeAddress(input);
  if (!s) return [];
  s = s.replace(/\/+$/, '').replace(/\/(emby|web\/index\.html.*|web)$/i, '').replace(/\/+$/, '');
  if (/^https?:\/\//i.test(s)) return [s];
  const pageIsHttps = typeof location !== 'undefined' && location.protocol === 'https:';
  const hasPort = /:\d+$/.test(s.split('/')[0]);
  const list = [`https://${s}`];
  // HTTPS 页面无法访问 HTTP 服务器（混合内容），仍然列出以便给出明确的错误提示
  list.push(`http://${s}`);
  if (!hasPort) list.push(`http://${s}:8096`);
  return pageIsHttps ? list : [list[1], ...(hasPort ? [] : [list[2]]), list[0]];
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 15000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: init.signal || ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 连接失败：附带每个尝试过的地址和失败原因，方便排查 */
export class ProbeError extends Error {
  constructor(
    message: string,
    public attempts: { url: string; reason: string }[],
  ) {
    super(message);
  }
}

/** 探测服务器，返回可用的地址和公开信息（各候选地址同时尝试） */
export async function probeServer(input: string): Promise<{ url: string; info: PublicSystemInfo }> {
  const candidates = candidateServerUrls(input);
  if (!candidates.length) throw new Error('empty');
  const pageIsHttps = typeof location !== 'undefined' && location.protocol === 'https:';
  const attempts: { url: string; reason: string }[] = candidates.map((url) => ({ url, reason: '' }));
  const tryOne = async (url: string, i: number): Promise<{ url: string; info: PublicSystemInfo }> => {
    if (pageIsHttps && url.startsWith('http:')) {
      attempts[i].reason = 'mixed-content';
      throw new Error('mixed-content');
    }
    const t0 = performance.now();
    try {
      const res = await fetchWithTimeout(`${url}/emby/System/Info/Public`, {}, 8000);
      if (res.ok) {
        const info = (await res.json().catch(() => null)) as PublicSystemInfo | null;
        if (info && info.Id) return { url, info };
        attempts[i].reason = 'not-emby';
        throw new Error('not-emby');
      }
      attempts[i].reason = `HTTP ${res.status}`;
      throw new Error(attempts[i].reason);
    } catch (e) {
      if (!attempts[i].reason) {
        const name = (e as Error)?.name;
        attempts[i].reason = name === 'AbortError' ? 'timeout' : performance.now() - t0 < 300 ? 'refused' : 'network';
      }
      throw e;
    }
  };
  // 按顺序优先：前面的地址成功就用前面的；全部失败才报错
  const results = candidates.map((u, i) => tryOne(u, i));
  for (const r of results) r.catch(() => undefined);
  for (let i = 0; i < results.length; i++) {
    try {
      return await results[i];
    } catch {
      /* 看下一个 */
    }
  }
  const onlyMixed = attempts.every((a) => a.reason === 'mixed-content' || a.url.startsWith('https:'))
    && attempts.some((a) => a.reason === 'mixed-content');
  throw new ProbeError(onlyMixed ? 'mixed-content' : 'unreachable', attempts);
}

type Listener = () => void;

export class EmbyClient {
  serverUrl: string;
  accessToken: string | null;
  userId: string | null;
  deviceId: string;
  private cache = new Map<string, { t: number; v: unknown }>();
  private unauthorizedListeners = new Set<Listener>();

  constructor(serverUrl: string, session?: Session | null) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.accessToken = session?.accessToken ?? null;
    this.userId = session?.userId ?? null;
    this.deviceId = storage.getDeviceId();
  }

  get base() {
    return `${this.serverUrl}/emby`;
  }

  onUnauthorized(fn: Listener) {
    this.unauthorizedListeners.add(fn);
    return () => {
      this.unauthorizedListeners.delete(fn);
    };
  }

  /** 认证查询参数（也用于 <video src> / 图片等无法加请求头的场景） */
  authParams(includeToken = true): Record<string, string> {
    const p: Record<string, string> = {
      'X-Emby-Client': APP_NAME,
      'X-Emby-Device-Name': deviceName(),
      'X-Emby-Device-Id': this.deviceId,
      'X-Emby-Client-Version': APP_VERSION,
    };
    if (includeToken && this.accessToken) p['X-Emby-Token'] = this.accessToken;
    return p;
  }

  url(path: string, query: Query = {}, withAuth = true): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    if (withAuth) for (const [k, v] of Object.entries(this.authParams())) params.set(k, v);
    const qs = params.toString();
    return `${this.base}${path}${qs ? (path.includes('?') ? '&' : '?') + qs : ''}`;
  }

  /** 服务器返回的相对地址（如 TranscodingUrl）转为绝对地址 */
  absolute(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    const p = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    // Emby 返回的路径可能带也可能不带 /emby 前缀
    return /^\/emby\//i.test(p) ? `${this.serverUrl}${p}` : `${this.base}${p}`;
  }

  async request<T>(
    method: string,
    path: string,
    opts: { query?: Query; body?: unknown; cacheMs?: number; keepalive?: boolean; signal?: AbortSignal } = {},
  ): Promise<T> {
    const u = this.url(path, opts.query);
    if (method === 'GET' && opts.cacheMs) {
      const hit = this.cache.get(u);
      if (hit && Date.now() - hit.t < opts.cacheMs) return hit.v as T;
    }
    const init: RequestInit = { method, keepalive: opts.keepalive, signal: opts.signal };
    if (opts.body !== undefined) {
      init.body = JSON.stringify(opts.body);
      init.headers = { 'Content-Type': 'application/json' };
    }
    let res: Response;
    try {
      res = await fetchWithTimeout(u, init, 20000);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      throw new ApiError('network', 0);
    }
    if (res.status === 401) {
      this.unauthorizedListeners.forEach((fn) => fn());
      throw new ApiError('unauthorized', 401);
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const text = await res.text();
        if (text) msg = text.slice(0, 200);
      } catch {
        /* ignore */
      }
      throw new ApiError(msg, res.status);
    }
    if (method !== 'GET') this.cache.clear();
    if (res.status === 204) return undefined as T;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (method === 'GET' && opts.cacheMs) this.cache.set(u, { t: Date.now(), v: data });
    return data as T;
  }

  get<T>(path: string, query?: Query, cacheMs?: number, signal?: AbortSignal) {
    return this.request<T>('GET', path, { query, cacheMs, signal });
  }

  clearCache() {
    this.cache.clear();
  }

  // ---------- 认证 ----------

  getPublicUsers() {
    return this.get<UserDto[]>('/Users/Public');
  }

  async authenticate(username: string, password: string): Promise<AuthResult> {
    const r = await this.request<AuthResult>('POST', '/Users/AuthenticateByName', {
      body: { Username: username, Pw: password },
    });
    this.accessToken = r.AccessToken;
    this.userId = r.User.Id;
    return r;
  }

  async logout() {
    try {
      await this.request('POST', '/Sessions/Logout');
    } catch {
      /* 忽略 */
    }
    this.accessToken = null;
    this.userId = null;
    this.cache.clear();
  }

  getCurrentUser() {
    return this.get<UserDto>(`/Users/${this.userId}`);
  }

  // ---------- 浏览 ----------

  getViews() {
    return this.get<ItemsResult>(`/Users/${this.userId}/Views`, {}, 60_000);
  }

  getResume(limit = 16) {
    return this.get<ItemsResult>(`/Users/${this.userId}/Items/Resume`, {
      Limit: limit,
      MediaTypes: 'Video',
      Recursive: true,
      Fields: LIST_FIELDS,
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
    });
  }

  getNextUp(limit = 16, seriesId?: string) {
    return this.get<ItemsResult>('/Shows/NextUp', {
      UserId: this.userId,
      Limit: limit,
      SeriesId: seriesId,
      Fields: LIST_FIELDS,
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
    });
  }

  getLatest(parentId: string, limit = 16) {
    return this.get<BaseItem[]>(
      `/Users/${this.userId}/Items/Latest`,
      { ParentId: parentId, Limit: limit, Fields: LIST_FIELDS, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop,Thumb', GroupItems: true },
      30_000,
    );
  }

  getItems(query: Query, signal?: AbortSignal) {
    return this.get<ItemsResult>(
      `/Users/${this.userId}/Items`,
      { Fields: LIST_FIELDS, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop,Thumb', ...query },
      30_000,
      signal,
    );
  }

  getItem(id: string) {
    return this.get<BaseItem>(`/Users/${this.userId}/Items/${id}`, {
      Fields: 'Chapters,People,Overview,Genres,Studios,MediaSources,MediaStreams,Taglines,ExternalUrls,RemoteTrailers,ProductionYear,PremiereDate,DateCreated',
    });
  }

  getSeasons(seriesId: string) {
    return this.get<ItemsResult>(`/Shows/${seriesId}/Seasons`, {
      UserId: this.userId,
      Fields: LIST_FIELDS,
    });
  }

  getEpisodes(seriesId: string, seasonId?: string) {
    return this.get<ItemsResult>(`/Shows/${seriesId}/Episodes`, {
      UserId: this.userId,
      SeasonId: seasonId,
      Fields: `${LIST_FIELDS},Overview`,
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
    });
  }

  getSimilar(id: string, limit = 12) {
    return this.get<ItemsResult>(`/Items/${id}/Similar`, { UserId: this.userId, Limit: limit, Fields: LIST_FIELDS }, 60_000);
  }

  search(term: string, signal?: AbortSignal) {
    return this.getItems(
      {
        SearchTerm: term,
        Recursive: true,
        IncludeItemTypes: 'Movie,Series,Episode,BoxSet,Video,MusicVideo',
        Limit: 60,
      },
      signal,
    );
  }

  searchPeople(term: string, signal?: AbortSignal) {
    return this.get<ItemsResult>('/Persons', { SearchTerm: term, UserId: this.userId, Limit: 20, Fields: 'PrimaryImageAspectRatio' }, 0, signal);
  }

  // ---------- 用户数据 ----------

  setFavorite(id: string, fav: boolean) {
    return this.request<{ IsFavorite: boolean }>(fav ? 'POST' : 'DELETE', `/Users/${this.userId}/FavoriteItems/${id}`);
  }

  setPlayed(id: string, played: boolean) {
    return this.request(played ? 'POST' : 'DELETE', `/Users/${this.userId}/PlayedItems/${id}`);
  }

  // ---------- 播放 ----------

  getPlaybackInfo(
    itemId: string,
    profile: unknown,
    opts: {
      mediaSourceId?: string;
      audioStreamIndex?: number;
      subtitleStreamIndex?: number;
      maxBitrate?: number;
      startTimeTicks?: number;
      enableDirectPlay?: boolean;
      enableDirectStream?: boolean;
    } = {},
  ) {
    return this.request<PlaybackInfoResponse>('POST', `/Items/${itemId}/PlaybackInfo`, {
      query: {
        UserId: this.userId,
        StartTimeTicks: opts.startTimeTicks ?? 0,
        IsPlayback: true,
        AutoOpenLiveStream: true,
        MediaSourceId: opts.mediaSourceId,
        AudioStreamIndex: opts.audioStreamIndex,
        SubtitleStreamIndex: opts.subtitleStreamIndex,
        MaxStreamingBitrate: opts.maxBitrate || undefined,
        EnableDirectPlay: opts.enableDirectPlay,
        EnableDirectStream: opts.enableDirectStream,
      },
      body: { DeviceProfile: profile },
    });
  }

  reportPlaying(body: Record<string, unknown>) {
    return this.request('POST', '/Sessions/Playing', { body }).catch(() => undefined);
  }

  reportProgress(body: Record<string, unknown>) {
    return this.request('POST', '/Sessions/Playing/Progress', { body }).catch(() => undefined);
  }

  reportStopped(body: Record<string, unknown>) {
    return this.request('POST', '/Sessions/Playing/Stopped', { body, keepalive: true }).catch(() => undefined);
  }

  stopEncoding(playSessionId: string) {
    return this.request('DELETE', '/Videos/ActiveEncodings', {
      query: { DeviceId: this.deviceId, PlaySessionId: playSessionId },
      keepalive: true,
    }).catch(() => undefined);
  }

  // ---------- 图片 ----------

  imageUrl(itemId: string, type: string, opts: { maxWidth?: number; maxHeight?: number; tag?: string; index?: number; quality?: number } = {}) {
    const idx = opts.index !== undefined ? `/${opts.index}` : '';
    const q = new URLSearchParams();
    if (opts.maxWidth) q.set('maxWidth', String(Math.round(opts.maxWidth)));
    if (opts.maxHeight) q.set('maxHeight', String(Math.round(opts.maxHeight)));
    if (opts.tag) q.set('tag', opts.tag);
    q.set('quality', String(opts.quality ?? 90));
    return `${this.base}/Items/${itemId}/Images/${type}${idx}?${q.toString()}`;
  }

  userImageUrl(userId: string, tag?: string) {
    return `${this.base}/Users/${userId}/Images/Primary?maxWidth=160&quality=90${tag ? `&tag=${tag}` : ''}`;
  }
}
