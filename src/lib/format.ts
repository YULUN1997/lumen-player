import type { BaseItem, MediaStream } from '../api/types';
import { currentLang, t } from './i18n';

export const TICKS_PER_SECOND = 10_000_000;

export const ticksToSeconds = (ticks?: number) => (ticks || 0) / TICKS_PER_SECOND;
export const secondsToTicks = (s: number) => Math.round(s * TICKS_PER_SECOND);

/** 1:23:45 / 23:45 */
export function formatClock(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatRuntime(ticks?: number): string {
  if (!ticks) return '';
  const mins = Math.round(ticksToSeconds(ticks) / 60);
  if (mins < 60) return t('minutes', mins);
  return t('hoursMinutes', Math.floor(mins / 60), mins % 60);
}

export function formatEndsAt(remainingSeconds: number): string {
  const d = new Date(Date.now() + remainingSeconds * 1000);
  return t('endsAt', d.toLocaleTimeString(currentLang() === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' }));
}

export function formatBitrate(bps?: number): string {
  if (!bps) return '';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatYearRange(item: BaseItem): string {
  if (item.Type === 'Series' && item.ProductionYear) {
    const end = item.EndDate ? new Date(item.EndDate).getFullYear() : null;
    if (item.Status === 'Continuing') return `${item.ProductionYear} –`;
    if (end && end !== item.ProductionYear) return `${item.ProductionYear} – ${end}`;
  }
  return item.ProductionYear ? String(item.ProductionYear) : '';
}

/** S1:E3 样式的剧集编号 */
export function episodeCode(item: BaseItem): string {
  if (item.Type !== 'Episode') return '';
  const s = item.ParentIndexNumber;
  const e = item.IndexNumber;
  if (s === undefined && e === undefined) return '';
  let code = '';
  if (s !== undefined) code += `S${s}`;
  if (e !== undefined) code += `${code ? ':' : ''}E${e}${item.IndexNumberEnd ? `-${item.IndexNumberEnd}` : ''}`;
  return code;
}

export function seasonName(item: BaseItem): string {
  if (item.IndexNumber === 0) return t('specials');
  return item.Name || (item.IndexNumber !== undefined ? t('season', item.IndexNumber) : '');
}

export function streamLabel(s: MediaStream): string {
  const base = s.DisplayTitle || [s.Language, s.Codec?.toUpperCase()].filter(Boolean).join(' · ') || `#${s.Index}`;
  const tags: string[] = [];
  if (s.Title && !base.includes(s.Title)) tags.unshift(s.Title);
  return [base, ...tags].join(' — ');
}

export function resolutionLabel(width?: number, height?: number): string {
  if (!width || !height) return '';
  if (width >= 3800 || height >= 2100) return '4K';
  if (width >= 2500 || height >= 1400) return '1440p';
  if (width >= 1900 || height >= 1000) return '1080p';
  if (width >= 1260 || height >= 700) return '720p';
  if (height >= 560) return '576p';
  return `${height}p`;
}
