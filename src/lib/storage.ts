// 本地持久化：登录会话、设备 ID、用户偏好设置

export interface Session {
  serverUrl: string; // 规范化后的服务器根地址，例如 https://media.example.com 或 http://192.168.1.2:8096/emby 前缀之前的部分
  serverId: string;
  serverName: string;
  userId: string;
  userName: string;
  accessToken: string;
  userImageTag?: string;
}

export interface Settings {
  /** 最大串流码率（bps），0 = 不限制（原画） */
  maxBitrate: number;
  /** 字幕字号：s / m / l / xl */
  subtitleSize: 's' | 'm' | 'l' | 'xl';
  /** 字幕背景 */
  subtitleBackground: 'none' | 'shadow' | 'box';
  /** 是否自动播放下一集 */
  autoPlayNext: boolean;
  /** 是否显示“跳过片头”按钮 */
  showSkipIntro: boolean;
  /** 允许 HEVC 直通（关闭后 HEVC 片源会由服务器转码为 H.264） */
  allowHevc: boolean;
  /** 允许 AC3/EAC3 直通 */
  allowDolbyAudio: boolean;
  /** 在浏览器里把 MKV 转封装为 MP4 播放（不需要服务器转码） */
  localRemux: boolean;
  /** 界面语言 */
  language: 'auto' | 'zh' | 'en';
  /** 快进/快退秒数 */
  seekStep: number;
}

const KEY_SESSION = 'lumen.session';
const KEY_SETTINGS = 'lumen.settings';
const KEY_DEVICE = 'lumen.deviceId';
const KEY_RECENT = 'lumen.recentServers';

export const defaultSettings: Settings = {
  maxBitrate: 0,
  subtitleSize: 'm',
  subtitleBackground: 'shadow',
  autoPlayNext: true,
  showSkipIntro: true,
  allowHevc: true,
  allowDolbyAudio: true,
  localRemux: true,
  language: 'auto',
  seekStep: 10,
};

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式下可能不可写，忽略 */
  }
}

export const storage = {
  getSession: () => read<Session>(KEY_SESSION),
  setSession: (s: Session | null) => write(KEY_SESSION, s),
  getSettings: (): Settings => ({ ...defaultSettings, ...(read<Partial<Settings>>(KEY_SETTINGS) || {}) }),
  setSettings: (s: Settings) => write(KEY_SETTINGS, s),
  getRecentServers: () => read<string[]>(KEY_RECENT) || [],
  addRecentServer: (url: string) => {
    const list = [url, ...storage.getRecentServers().filter((u) => u !== url)].slice(0, 5);
    write(KEY_RECENT, list);
  },
  getDeviceId: (): string => {
    let id = read<string>(KEY_DEVICE);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : Math.random().toString(36).slice(2) + Date.now().toString(36);
      write(KEY_DEVICE, id);
    }
    return id;
  },
};
