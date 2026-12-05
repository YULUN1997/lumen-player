// 运行平台检测（iPhone / iPad / Mac / Safari / PWA 独立模式）

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

/** iPadOS 13+ 的 Safari 会伪装成 Mac，需要通过触控点数判断 */
export const isIPad =
  /iPad/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
export const isIPhone = /iPhone|iPod/.test(ua);
export const isIOS = isIPad || isIPhone;
export const isMac = /Macintosh/.test(ua) && !isIPad;
export const isSafari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|FxiOS|Android/.test(ua);
/** iOS 上所有浏览器都是 WebKit 内核 */
export const isWebKit = isIOS || isSafari;
export const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);

export const isStandalone = (): boolean =>
  (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches) ||
  // iOS Safari 的私有属性
  (typeof navigator !== 'undefined' && (navigator as unknown as { standalone?: boolean }).standalone === true);

export function deviceName(): string {
  if (isIPad) return 'iPad';
  if (isIPhone) return 'iPhone';
  if (isMac) return isSafari ? 'Mac Safari' : 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return 'Android';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Web Browser';
}

/** 元素级全屏（iPhone 不支持，只能对 video 使用原生全屏） */
export function canElementFullscreen(): boolean {
  const d = document as Document & { webkitFullscreenEnabled?: boolean };
  return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled);
}

export function fullscreenElement(): Element | null {
  const d = document as Document & { webkitFullscreenElement?: Element | null };
  return d.fullscreenElement || d.webkitFullscreenElement || null;
}

export async function enterFullscreen(el: HTMLElement) {
  const e = el as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (e.requestFullscreen) await e.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
  else if (e.webkitRequestFullscreen) e.webkitRequestFullscreen();
}

export async function exitFullscreen() {
  const d = document as Document & { webkitExitFullscreen?: () => void };
  if (document.exitFullscreen) await document.exitFullscreen().catch(() => undefined);
  else if (d.webkitExitFullscreen) d.webkitExitFullscreen();
}
