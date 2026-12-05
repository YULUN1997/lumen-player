// 根据当前浏览器的真实解码能力生成 Emby DeviceProfile。
// 服务器据此决定：直接播放（DirectPlay）/ 只转封装（DirectStream，MKV→HLS，不重新编码）/ 转码（Transcode）。

import { isIOS, isWebKit } from '../lib/platform';
import type { Settings } from '../lib/storage';

export interface Capabilities {
  nativeHls: boolean;
  /** 实际使用原生 HLS：Safari / iOS，或者不支持 MSE 的浏览器。其余浏览器用 hls.js（错误恢复更可控） */
  useNativeHls: boolean;
  ac3Mse: boolean;
  eac3Mse: boolean;
  mseHls: boolean;
  h264: boolean;
  hevc: boolean;
  hevcInHls: boolean;
  av1: boolean;
  vp9: boolean;
  aac: boolean;
  mp3: boolean;
  ac3: boolean;
  eac3: boolean;
  flac: boolean;
  alac: boolean;
  opus: boolean;
  hdr: boolean;
}

let cached: Capabilities | null = null;

export function detectCapabilities(): Capabilities {
  if (cached) return cached;
  const v = document.createElement('video');
  const can = (t: string) => {
    const r = v.canPlayType(t);
    if (r === 'probably' || r === 'maybe') return true;
    try {
      return typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(t);
    } catch {
      return false;
    }
  };
  const nativeHls = !!v.canPlayType('application/vnd.apple.mpegurl');
  // 与 hls.js 的 isSupported() 判断一致，但不引入 hls.js，保持首屏体积小
  const MS = (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource || window.MediaSource;
  const mseHls = !!MS && typeof MS.isTypeSupported === 'function' && MS.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"');
  const hevc = can('video/mp4; codecs="hvc1.1.6.L120.90"') || can('video/mp4; codecs="hev1.1.6.L120.90"');
  const mse = (t: string) => {
    try {
      return !!MS && MS.isTypeSupported(t);
    } catch {
      return false;
    }
  };
  const useNativeHls = nativeHls && (isWebKit || !mseHls);
  cached = {
    nativeHls,
    useNativeHls,
    ac3Mse: mse('audio/mp4; codecs="ac-3"'),
    eac3Mse: mse('audio/mp4; codecs="ec-3"'),
    mseHls,
    h264: can('video/mp4; codecs="avc1.640029"'),
    hevc,
    // Safari 原生 HLS 支持 fMP4 分片中的 HEVC；hls.js 路线保守起见只使用 H.264
    hevcInHls: hevc && useNativeHls && isWebKit,
    av1: can('video/mp4; codecs="av01.0.08M.08"'),
    vp9: can('video/webm; codecs="vp9"') || can('video/mp4; codecs="vp09.00.10.08"'),
    aac: can('audio/mp4; codecs="mp4a.40.2"'),
    mp3: can('audio/mpeg'),
    ac3: can('audio/mp4; codecs="ac-3"'),
    eac3: can('audio/mp4; codecs="ec-3"'),
    flac: can('audio/flac') || can('audio/mp4; codecs="flac"'),
    alac: isWebKit && can('audio/mp4; codecs="alac"'),
    opus: can('audio/mp4; codecs="opus"') || can('audio/webm; codecs="opus"'),
    hdr: typeof window !== 'undefined' && !!window.matchMedia?.('(dynamic-range: high)').matches,
  };
  return cached;
}

export interface ProfileOptions {
  settings: Settings;
  /** 回退等级：0 = 尽量直通；1 = 禁用 HEVC 直通；2 = 强制转码 H.264 + AAC */
  fallbackLevel: number;
}

export function buildDeviceProfile({ settings, fallbackLevel }: ProfileOptions) {
  const c = detectCapabilities();
  const allowHevc = settings.allowHevc && fallbackLevel < 1;
  const allowDolby = settings.allowDolbyAudio && fallbackLevel < 2;

  const directVideo = ['h264'];
  if (c.hevc && allowHevc) directVideo.push('hevc');
  if (c.av1 && fallbackLevel < 1) directVideo.push('av1');

  const directAudio = ['aac', 'mp3'];
  if (c.flac) directAudio.push('flac');
  if (c.alac) directAudio.push('alac');
  if (c.opus) directAudio.push('opus');
  if (allowDolby && c.ac3) directAudio.push('ac3');
  if (allowDolby && c.eac3) directAudio.push('eac3');

  const hlsVideo = ['h264'];
  if (c.hevcInHls && allowHevc) hlsVideo.unshift('hevc');

  const hlsAudio = ['aac', 'mp3'];
  if (allowDolby && (c.useNativeHls ? c.ac3 : c.ac3Mse)) hlsAudio.push('ac3');
  if (allowDolby && (c.useNativeHls ? c.eac3 : c.eac3Mse)) hlsAudio.push('eac3');
  if (c.flac && c.useNativeHls && isIOS) hlsAudio.push('flac');

  const maxBitrate = settings.maxBitrate > 0 ? settings.maxBitrate : 200_000_000;
  const maxChannels = c.useNativeHls ? '8' : '6';

  const DirectPlayProfiles: Record<string, unknown>[] =
    fallbackLevel >= 2
      ? []
      : [
          { Container: 'mp4,m4v,mov', Type: 'Video', VideoCodec: directVideo.join(','), AudioCodec: directAudio.join(',') },
        ];
  if (c.vp9 && !isIOS && fallbackLevel < 2) {
    DirectPlayProfiles.push({ Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
  }

  const TranscodingProfiles: Record<string, unknown>[] = [];
  if (c.hevcInHls && allowHevc) {
    // HEVC 必须放在 fMP4 分片中，Safari 才能播放
    TranscodingProfiles.push({
      Container: 'mp4',
      Type: 'Video',
      AudioCodec: hlsAudio.join(','),
      VideoCodec: hlsVideo.join(','),
      Context: 'Streaming',
      Protocol: 'hls',
      MaxAudioChannels: maxChannels,
      MinSegments: '1',
      BreakOnNonKeyFrames: false,
      ManifestSubtitles: 'vtt',
    });
  }
  TranscodingProfiles.push({
    Container: 'ts',
    Type: 'Video',
    AudioCodec: hlsAudio.filter((a) => a !== 'flac').join(','),
    VideoCodec: 'h264',
    Context: 'Streaming',
    Protocol: 'hls',
    MaxAudioChannels: maxChannels,
    MinSegments: '1',
    BreakOnNonKeyFrames: false,
    ManifestSubtitles: 'vtt',
  });

  const h264Conditions = [
    { Condition: 'NotEquals', Property: 'IsAnamorphic', Value: 'true', IsRequired: false },
    { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'high|main|baseline|constrained baseline', IsRequired: false },
    { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '52', IsRequired: false },
    { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
  ];
  const CodecProfiles: Record<string, unknown>[] = [
    { Type: 'Video', Codec: 'h264', Conditions: h264Conditions },
    {
      Type: 'Video',
      Codec: 'hevc',
      Conditions: [
        { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'main|main 10', IsRequired: false },
        { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '183', IsRequired: false },
      ],
    },
    {
      Type: 'VideoAudio',
      Conditions: [{ Condition: 'LessThanEqual', Property: 'AudioChannels', Value: maxChannels, IsRequired: false }],
    },
  ];
  if (!c.hdr) {
    // 非 HDR 屏幕：让服务器做色调映射
    CodecProfiles.push({
      Type: 'Video',
      Codec: 'hevc',
      Conditions: [{ Condition: 'NotEquals', Property: 'VideoRange', Value: 'HDR', IsRequired: false }],
    });
  }

  return {
    Name: 'Lumen Web',
    MaxStreamingBitrate: maxBitrate,
    MaxStaticBitrate: maxBitrate,
    MusicStreamingTranscodingBitrate: 320_000,
    MaxStaticMusicBitrate: 320_000,
    DirectPlayProfiles,
    TranscodingProfiles,
    ContainerProfiles: [],
    CodecProfiles,
    SubtitleProfiles: [
      // 文本字幕全部外挂：SRT/VTT 由服务器转为 VTT；ASS/SSA 原样获取，由前端渲染特效
      { Format: 'vtt', Method: 'External' },
      { Format: 'ass', Method: 'External' },
      { Format: 'ssa', Method: 'External' },
      // 图形字幕（PGS/VobSub）无法在浏览器渲染，交给服务器烧录
      { Format: 'pgssub', Method: 'Encode' },
      { Format: 'dvdsub', Method: 'Encode' },
      { Format: 'dvbsub', Method: 'Encode' },
    ],
    ResponseProfiles: [{ Type: 'Video', Container: 'm4v', MimeType: 'video/mp4' }],
  };
}
