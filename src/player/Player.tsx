import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { BaseItem, MediaStream } from '../api/types';
import { OptionList, Sheet, Spinner } from '../components/Common';
import { Icon } from '../components/Icon';
import { useApp, useClient } from '../lib/context';
import { episodeCode, formatBitrate, formatClock, formatEndsAt, resolutionLabel, secondsToTicks, streamLabel, ticksToSeconds } from '../lib/format';
import { t } from '../lib/i18n';
import { canElementFullscreen, enterFullscreen, exitFullscreen, fullscreenElement, isIOS, isTouch, isWebKit } from '../lib/platform';
import { trackDesc } from '../pages/Item';
import { parseBif, releaseBif, type BifIndex } from './bif';
import { transcoderAvailable } from './audio/kinds';
import { buildDeviceProfile, detectCapabilities } from './deviceProfile';
import { analyzeTranscodeUrl, isMatroska, planStream, remuxPlan, StreamAttachment, type StreamPlan } from './engine';
import { SeekBar } from './SeekBar';
import { activeCues, isTextSubtitle, SubtitleController, subtitleKind } from './subtitles';
import { PgsRenderer } from './pgs';
import { embeddedCodecSupported } from './mkv/subs';
import { mseSummary } from './mkv/remux';

type SheetKind = null | 'audio' | 'sub' | 'settings' | 'speed' | 'quality';

interface StartOpts {
  startSec: number;
  audioIdx?: number;
  subIdx: number;
  sourceId?: string;
  fallbackLevel: number;
  maxBitrate: number;
  /** 重试时是否自动播放（未指定时沿用当前播放状态） */
  autoplay?: boolean;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const QUALITIES = [0, 120_000_000, 60_000_000, 40_000_000, 20_000_000, 10_000_000, 6_000_000, 3_000_000, 1_500_000];
const VOLUME_KEY = 'lumen.volume';

type VideoEl = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitSetPresentationMode?: (m: string) => void;
  webkitPresentationMode?: string;
  webkitSupportsPresentationMode?: (m: string) => boolean;
  webkitShowPlaybackTargetPicker?: () => void;
};

/** 需要浏览器内转码（DTS / TrueHD → AAC）的音轨 */
function audioNeedsTranscode(codec: string | undefined): boolean {
  return /dts|dca|truehd|mlp/.test((codec || '').toLowerCase());
}

/** 浏览器能否解码这条音轨（本地转封装时：AAC / AC3 / EAC3 直接播放，DTS / TrueHD 在浏览器里转码） */
function audioDecodable(codec: string | undefined, remux: boolean): boolean {
  const c = (codec || '').toLowerCase();
  const caps = detectCapabilities();
  if (audioNeedsTranscode(c)) return remux && transcoderAvailable();
  if (c === 'eac3') return remux ? caps.eac3Mse : caps.eac3;
  if (c === 'ac3') return remux ? caps.ac3Mse : caps.ac3;
  if (c === 'aac') return true;
  return !remux;
}

export default function PlayerRoute() {
  const { id = '' } = useParams();
  return <Player key={id} itemId={id} />;
}

function Player({ itemId }: { itemId: string }) {
  const client = useClient();
  const { settings, toast: appToast } = useApp();
  // 最近的提示保留在播放信息面板里，方便事后查看（提示条一闪而过时没看清）
  const notices = useRef<string[]>([]);
  const toast = useCallback(
    (msg: string) => {
      const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      notices.current = [...notices.current, `${time}  ${msg}`].slice(-6);
      appToast(msg);
    },
    [appToast],
  );
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const videoRef = useRef<VideoEl>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const assRef = useRef<HTMLDivElement>(null);
  const pgsCanvasRef = useRef<HTMLCanvasElement>(null);
  const pgsRef = useRef<PgsRenderer | null>(null);
  const attachRef = useRef<StreamAttachment | null>(null);
  const subsRef = useRef<SubtitleController | null>(null);
  const optsRef = useRef<StartOpts | null>(null);
  const planRef = useRef<StreamPlan | null>(null);
  const startToken = useRef(0);
  const watchdog = useRef(0);

  const [item, setItem] = useState<BaseItem | null>(null);
  const [plan, setPlan] = useState<StreamPlan | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [current, setCurrent] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [controls, setControls] = useState(true);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [remuxDebug, setRemuxDebug] = useState('');
  /** 本地转封装失败的原因：降级后最终仍失败时一并显示，方便排查 */
  const remuxFailNote = useRef('');
  const [audioIdx, setAudioIdx] = useState<number | undefined>(undefined);
  const [subIdx, setSubIdx] = useState(-1);
  const [rate, setRate] = useState(1);
  const [quality, setQuality] = useState(settings.maxBitrate);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem(VOLUME_KEY) ?? 1));
  const [muted, setMuted] = useState(false);
  const [isFs, setIsFs] = useState(false);
  const [airplay, setAirplay] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [cueHtml, setCueHtml] = useState('');
  const [nextEp, setNextEp] = useState<BaseItem | null>(null);
  const [upNext, setUpNext] = useState<{ remaining: number } | null>(null);
  const upNextDismissed = useRef(false);
  const [bif, setBif] = useState<BifIndex | null>(null);
  const bifRequested = useRef(false);
  const [seekFlash, setSeekFlash] = useState<null | { dir: 'back' | 'fwd'; key: number }>(null);

  const caps = useMemo(() => detectCapabilities(), []);
  const step = settings.seekStep || 10;

  // ---------------- 时长 / 章节 ----------------
  const runtime = ticksToSeconds(plan?.mediaSource.RunTimeTicks || item?.RunTimeTicks);
  const duration = runtime > 0 ? runtime : isFinite(videoDuration) ? videoDuration : 0;
  const chapters = item?.Chapters || [];
  const introStart = chapters.find((c) => c.MarkerType === 'IntroStart');
  const introEnd = chapters.find((c) => c.MarkerType === 'IntroEnd');
  const creditsStart = chapters.find((c) => c.MarkerType === 'CreditsStart');
  const markers = chapters
    .filter((c) => !c.MarkerType || c.MarkerType === 'Chapter')
    .map((c) => ticksToSeconds(c.StartPositionTicks))
    .filter((s) => s > 1 && s < duration - 1);

  // ---------------- 播放上报 ----------------
  const reportBody = useCallback(
    (event?: string): Record<string, unknown> => {
      const v = videoRef.current;
      const p = planRef.current;
      const o = optsRef.current;
      // 续播跳转完成前，上报目标位置，避免把服务器上的续播进度覆盖成 0
      const cur = v?.currentTime || 0;
      const pos = o && o.startSec > 0 && cur < 0.5 ? o.startSec : cur;
      return {
        ItemId: itemId,
        MediaSourceId: p?.mediaSource.Id,
        PlaySessionId: p?.playSessionId,
        PositionTicks: secondsToTicks(pos),
        IsPaused: v ? v.paused : true,
        IsMuted: v?.muted || false,
        VolumeLevel: Math.round((v?.volume ?? 1) * 100),
        PlaybackRate: v?.playbackRate || 1,
        AudioStreamIndex: o?.audioIdx,
        SubtitleStreamIndex: o && o.subIdx >= 0 ? o.subIdx : undefined,
        PlayMethod: p?.method,
        CanSeek: true,
        EventName: event,
        RepeatMode: 'RepeatNone',
      };
    },
    [itemId],
  );

  const stopSession = useCallback(
    (final: boolean) => {
      const p = planRef.current;
      if (p) {
        client.reportStopped(reportBody());
        if (p.method !== 'DirectPlay') client.stopEncoding(p.playSessionId);
      }
      window.clearTimeout(watchdog.current);
      attachRef.current?.destroy();
      attachRef.current = null;
      if (final) {
        subsRef.current?.clear();
        pgsRef.current?.clear();
      }
      planRef.current = null;
    },
    [client, reportBody],
  );

  // ---------------- 字幕 ----------------
  const applySubtitle = useCallback(
    async (p: StreamPlan, index: number) => {
      const ctrl = subsRef.current;
      if (!ctrl) return;
      ctrl.clear();
      setCueHtml('');
      const store = p.remux ? attachRef.current?.embeddedSubs : null;
      if (index < 0) {
        store?.unselect();
        pgsRef.current?.clear();
        return;
      }
      const s = p.mediaSource.MediaStreams.find((m) => m.Type === 'Subtitle' && m.Index === index);
      // 本地转封装：内嵌字幕直接从 MKV 里读出（不需要服务器提取或烧录）
      if (store && s && !s.IsExternal && store.has(index)) {
        if (store.kindOf(index) === 'pgs') {
          if (pgsRef.current) store.selectPgs(index, pgsRef.current);
        } else {
          pgsRef.current?.clear();
          const live = store.selectText(index);
          if (live) ctrl.attachLive(live);
        }
        attachRef.current?.loadSubtitleAt(videoRef.current?.currentTime || 0);
        return;
      }
      store?.unselect();
      pgsRef.current?.clear();
      if (!s || !isTextSubtitle(s.Codec, s.IsTextSubtitleStream)) return; // 图形字幕已由服务器烧录
      const kind = subtitleKind(s.Codec);
      const url =
        s.DeliveryUrl && s.DeliveryMethod === 'External' && (kind === 'vtt' ? /\.vtt/i.test(s.DeliveryUrl) : /\.(ass|ssa)/i.test(s.DeliveryUrl))
          ? client.absolute(s.DeliveryUrl)
          : client.url(`/Videos/${itemId}/${p.mediaSource.Id}/Subtitles/${index}/Stream.${kind === 'ass' ? 'ass' : 'vtt'}`, {
              api_key: client.accessToken,
            });
      try {
        await ctrl.load(kind, url);
      } catch {
        toast(`${t('subtitles')}: ${t('loadFailed')}`);
      }
    },
    [client, itemId, toast],
  );

  // ---------------- 启动 / 重启串流 ----------------
  const start = useCallback(
    async (o: StartOpts, it: BaseItem) => {
      const token = ++startToken.current;
      const video = videoRef.current;
      if (!video) return;
      const wasPlaying = o.autoplay ?? (planRef.current ? !video.paused || video.dataset.lumenRebuffer === '1' : true);
      delete video.dataset.lumenRebuffer;
      stopSession(false);
      optsRef.current = { ...o, autoplay: undefined };
      setStatus('loading');
      setWaiting(true);
      setErrorMsg('');

      const srcInfo = it.MediaSources?.find((m) => m.Id === o.sourceId) || it.MediaSources?.[0];
      const selectedSub = srcInfo?.MediaStreams.find((m) => m.Type === 'Subtitle' && m.Index === o.subIdx);
      // 内嵌字幕（PGS / SRT / ASS）：本地转封装时直接从 MKV 读出并在网页里显示，不需要服务器提取或烧录
      const subLocal =
        !!selectedSub && embeddedCodecSupported(selectedSub.Codec) && !selectedSub.IsExternal && settings.localRemux && o.fallbackLevel === 0 && isMatroska(srcInfo?.Container);
      const burnIn = !!selectedSub && !isTextSubtitle(selectedSub.Codec, selectedSub.IsTextSubtitleStream) && !subLocal;
      const defaultAudio = srcInfo?.DefaultAudioStreamIndex ?? srcInfo?.MediaStreams.find((m) => m.Type === 'Audio')?.Index;
      // 浏览器无法在直接播放的文件里切换音轨：非默认音轨时改走转封装
      const nonDefaultAudio = o.audioIdx !== undefined && defaultAudio !== undefined && o.audioIdx !== defaultAudio;
      // MKV：优先在浏览器里转封装（不依赖服务器转码，可自由选择音轨）
      const wantRemux = settings.localRemux && o.fallbackLevel === 0 && !burnIn && isMatroska(srcInfo?.Container);

      try {
        const profile = buildDeviceProfile({ settings: { ...settings, maxBitrate: o.maxBitrate }, fallbackLevel: o.fallbackLevel });
        const info = await client.getPlaybackInfo(itemId, profile, {
          mediaSourceId: o.sourceId,
          audioStreamIndex: o.audioIdx,
          subtitleStreamIndex: burnIn ? o.subIdx : undefined,
          maxBitrate: o.maxBitrate || undefined,
          enableDirectPlay: !wantRemux && (nonDefaultAudio || burnIn || o.fallbackLevel >= 2) ? false : undefined,
        });
        if (token !== startToken.current) return;
        if (info.ErrorCode && !wantRemux) throw new Error(info.ErrorCode);
        const rp = wantRemux ? remuxPlan(client, itemId, info, o.sourceId) : null;
        if (rp) {
          rp.audioOrder = o.audioIdx ?? rp.mediaSource.DefaultAudioStreamIndex ?? defaultAudio;
        }
        const p = rp || planStream(client, itemId, info, o.sourceId);
        planRef.current = p;
        setPlan(p);
        if (o.audioIdx === undefined) {
          const def = p.mediaSource.DefaultAudioStreamIndex ?? p.mediaSource.MediaStreams.find((m) => m.Type === 'Audio')?.Index;
          optsRef.current = { ...o, audioIdx: def };
          setAudioIdx(def);
        }

        const att = new StreamAttachment(video, (reason) => handleFatal(reason));
        attachRef.current = att;
        pgsRef.current?.clear();
        // 启动看门狗（覆盖整个加载过程）：长时间没有画面时按失败处理（自动降级或报错），不再无限转圈
        window.clearTimeout(watchdog.current);
        watchdog.current = window.setTimeout(() => {
          if (token !== startToken.current || video.readyState >= 2 || video.error) return;
          const why = p.remux ? `${t('startupTimeout')} (${att.remuxDebug()})` : t('startupTimeout');
          console.warn('[player] startup timeout', why);
          handleFatal(why);
        }, o.fallbackLevel === 0 ? 30_000 : 20_000);
        await att.attach(p, o.startSec);
        if (token !== startToken.current) return;
        if (att.remuxRestartedFrom > 0) {
          toast(t('noRangeFromStart', formatClock(att.remuxRestartedFrom)));
          optsRef.current = { ...(optsRef.current as StartOpts), startSec: 0 };
        }
        const ra = att.remuxAudio;
        if (ra) {
          if (ra.playing !== undefined && ra.playing !== optsRef.current?.audioIdx) {
            optsRef.current = { ...(optsRef.current as StartOpts), audioIdx: ra.playing };
            setAudioIdx(ra.playing);
          }
          if (ra.skippedCodec && ra.transcodeError) {
            toast(
              ra.playing !== undefined
                ? t('audioTcFailedSwitched', ra.skippedCodec, ra.transcodeError, ra.playingCodec || '')
                : t('audioTcFailed', ra.skippedCodec, ra.transcodeError),
            );
          } else if (ra.skippedCodec) {
            const noBrowser = /DTS|TRUEHD|MLP/i.test(ra.skippedCodec) && !transcoderAvailable();
            toast(
              ra.playing !== undefined
                ? t(noBrowser ? 'audioSwitchedNoBrowser' : 'audioSwitched', ra.skippedCodec, ra.playingCodec || '')
                : noBrowser
                  ? t('audioNoBrowser', ra.skippedCodec)
                  : isWebKit
                    ? t('audioUnsupportedHere', ra.skippedCodec)
                    : t('audioUnsupported', ra.skippedCodec),
            );
          }
        }

        video.playbackRate = rate;
        applySubtitle(p, o.subIdx);
        client.reportPlaying(reportBody());
        setStatus('ready');
        if (wasPlaying) {
          video.play().catch((err: DOMException) => {
            if (err?.name === 'NotAllowedError') {
              setNeedsTap(true);
              setWaiting(false);
            }
          });
        }
      } catch (e) {
        if (token !== startToken.current) return;
        const msg = (e as Error)?.message || '';
        if (planRef.current?.remux) {
          remuxFailNote.current = `本地转封装失败：${msg} · ${attachRef.current?.remuxDebug() || ''}`;
          console.warn('[player]', remuxFailNote.current);
        }
        if (o.fallbackLevel < 2 && !/NotAllowed|unauthorized/.test(msg)) {
          toast(o.fallbackLevel === 0 && remuxFailNote.current ? `${t('retryingCompat')}\n${msg}` : t('retryingCompat'));
          start({ ...o, fallbackLevel: o.fallbackLevel + 1, autoplay: wasPlaying }, it);
          return;
        }
        setErrorMsg([msg, remuxFailNote.current].filter(Boolean).join('\n'));
        setStatus('error');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, itemId, settings, rate, stopSession, applySubtitle, reportBody, toast],
  );

  // 播放信息面板打开时，每秒刷新转封装诊断
  useEffect(() => {
    if (!showInfo) return;
    const tick = () => setRemuxDebug(attachRef.current?.remuxDebug() || '');
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [showInfo]);

  const startRef = useRef(start);
  startRef.current = start;
  const itemRef = useRef(item);
  itemRef.current = item;

  /** 播放出错：自动降级到更兼容的模式重试 */
  const handleFatal = useCallback(
    (reason: string) => {
      const o = optsRef.current;
      const it = itemRef.current;
      const v = videoRef.current;
      if (!o || !it || !v) return;
      const pos = v && v.currentTime > 1 ? v.currentTime : o.startSec;
      if (planRef.current?.remux) remuxFailNote.current = `本地转封装失败：${reason} · ${attachRef.current?.remuxDebug() || ''}`;
      if (o.fallbackLevel < 2) {
        toast(t('retryingCompat'));
        startRef.current({ ...o, startSec: pos, fallbackLevel: o.fallbackLevel + 1, autoplay: v ? !v.paused || v.currentTime < 0.5 || v.dataset.lumenRebuffer === '1' : true }, it);
      } else {
        setErrorMsg([reason, remuxFailNote.current].filter(Boolean).join('\n'));
        setStatus('error');
      }
    },
    [toast],
  );

  // ---------------- 初始化 ----------------
  useEffect(() => {
    let alive = true;
    const video = videoRef.current!;
    subsRef.current = new SubtitleController(video, assRef.current!);
    pgsRef.current = new PgsRenderer(video, pgsCanvasRef.current!);
    video.volume = Math.min(1, Math.max(0, volume));

    (async () => {
      try {
        const it = await client.getItem(itemId);
        if (!alive) return;
        setItem(it);
        const sourceId = params.get('source') || undefined;
        const src = it.MediaSources?.find((m) => m.Id === sourceId) || it.MediaSources?.[0];
        const audioParam = params.get('audio');
        const subParam = params.get('sub');
        const a = audioParam !== null ? Number(audioParam) : src?.DefaultAudioStreamIndex;
        const s = subParam !== null ? Number(subParam) : src?.DefaultSubtitleStreamIndex ?? -1;
        const startParam = params.get('start');
        const resume = ticksToSeconds(it.UserData?.PlaybackPositionTicks);
        const startSec = startParam !== null ? Number(startParam) : resume > 30 ? resume : 0;
        setAudioIdx(a);
        setSubIdx(s);
        start({ startSec, audioIdx: a, subIdx: s, sourceId: src?.Id, fallbackLevel: 0, maxBitrate: settings.maxBitrate }, it);

        // 下一集
        if (it.Type === 'Episode' && it.SeriesId) {
          client
            .getEpisodes(it.SeriesId)
            .then((r) => {
              const idx = r.Items.findIndex((e) => e.Id === it.Id);
              if (alive && idx >= 0 && r.Items[idx + 1]) setNextEp(r.Items[idx + 1]);
            })
            .catch(() => undefined);
        }
      } catch (e) {
        if (!alive) return;
        setErrorMsg((e as Error)?.message || '');
        setStatus('error');
      }
    })();

    const onHide = () => {
      const p = planRef.current;
      if (!p) return;
      client.reportStopped(reportBody());
      if (p.method !== 'DirectPlay') client.stopEncoding(p.playSessionId);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      alive = false;
      startToken.current++; // 作废正在进行的启动/重试
      pgsRef.current?.destroy();
      window.removeEventListener('pagehide', onHide);
      stopSession(true);
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  useEffect(() => () => releaseBif(bif), [bif]);

  // ---------------- video 事件 ----------------
  useEffect(() => {
    const v = videoRef.current!;
    const onPlay = () => {
      setPlaying(true);
      setNeedsTap(false);
    };
    const onPause = () => {
      // 播放器为了攒缓冲而暂停：界面仍按“缓冲中”显示
      if (v.dataset.lumenRebuffer === '1') {
        setWaiting(true);
        return;
      }
      setPlaying(false);
      if (planRef.current) client.reportProgress(reportBody('Pause'));
    };
    const onPlaying = () => {
      setWaiting(false);
      if (planRef.current) client.reportProgress(reportBody('Unpause'));
    };
    const onWaiting = () => setWaiting(true);
    const onCanPlay = () => {
      if (v.dataset.lumenRebuffer !== '1') setWaiting(false);
    };
    const onTime = () => {
      setCurrent(v.currentTime);
      const b = v.buffered;
      let end = 0;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= v.currentTime + 0.5 && b.end(i) > end) end = b.end(i);
      setBufferedEnd(end);
    };
    const onDur = () => setVideoDuration(v.duration);
    const onError = () => {
      if (!planRef.current || !v.error || attachRef.current?.attaching) return;
      handleFatal(`MediaError ${v.error.code}`);
    };
    const onVolume = () => {
      setVolume(v.volume);
      setMuted(v.muted);
      localStorage.setItem(VOLUME_KEY, String(v.volume));
    };
    const onRate = () => setRate(v.playbackRate);
    const onBeginFs = () => {
      subsRef.current?.setNativeVisible(true);
      setIsFs(true);
    };
    const onEndFs = () => {
      subsRef.current?.setNativeVisible(false);
      setIsFs(false);
    };
    const events: [string, EventListener][] = [
      ['play', onPlay],
      ['pause', onPause],
      ['playing', onPlaying],
      ['waiting', onWaiting],
      ['canplay', onCanPlay],
      ['timeupdate', onTime],
      ['progress', onTime],
      ['durationchange', onDur],
      ['error', onError],
      ['volumechange', onVolume],
      ['ratechange', onRate],
      ['webkitbeginfullscreen', onBeginFs],
      ['webkitendfullscreen', onEndFs],
    ];
    events.forEach(([e, f]) => v.addEventListener(e, f));
    return () => events.forEach(([e, f]) => v.removeEventListener(e, f));
  }, [client, reportBody, handleFatal]);

  // 定时上报进度
  useEffect(() => {
    const timer = setInterval(() => {
      const v = videoRef.current;
      if (planRef.current && v && !v.paused) client.reportProgress(reportBody('TimeUpdate'));
    }, 10_000);
    return () => clearInterval(timer);
  }, [client, reportBody]);

  // VTT 字幕绘制
  useEffect(() => {
    let raf = 0;
    let last = '';
    const loop = () => {
      const ctrl = subsRef.current;
      const v = videoRef.current;
      if (ctrl && v) ctrl.tick(v.currentTime);
      if (ctrl && v && ctrl.kind === 'vtt') {
        const html = activeCues(ctrl.cues, v.currentTime)
          .map((c) => c.html)
          .join('<br>');
        if (html !== last) {
          last = html;
          setCueHtml(html);
        }
      } else if (last) {
        last = '';
        setCueHtml('');
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 全屏状态
  useEffect(() => {
    const onFs = () => setIsFs(!!fullscreenElement());
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  // AirPlay
  useEffect(() => {
    const v = videoRef.current!;
    if (!(window as unknown as { WebKitPlaybackTargetAvailabilityEvent?: unknown }).WebKitPlaybackTargetAvailabilityEvent) return;
    const on = (e: Event) => setAirplay((e as Event & { availability: string }).availability === 'available');
    v.addEventListener('webkitplaybacktargetavailabilitychanged', on);
    return () => v.removeEventListener('webkitplaybacktargetavailabilitychanged', on);
  }, []);

  // ---------------- 控制 ----------------
  const hideTimer = useRef<number>();
  const poke = useCallback(() => {
    setControls(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused) setControls(false);
    }, 3500);
  }, []);
  useEffect(() => {
    if (!playing || sheet || scrub !== null) {
      setControls(true);
      window.clearTimeout(hideTimer.current);
    } else poke();
  }, [playing, sheet, scrub, poke]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.dataset.lumenRebuffer === '1') {
      // 缓冲中用户点了暂停：取消自动继续
      delete v.dataset.lumenRebuffer;
      setPlaying(false);
      setWaiting(false);
      return;
    }
    if (v.paused) v.play().catch(() => setNeedsTap(true));
    else v.pause();
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const target = Math.max(0, Math.min(sec, (duration || v.duration || 0) - 0.5));
      v.currentTime = target;
      setCurrent(target);
      if (planRef.current) client.reportProgress(reportBody('TimeUpdate'));
    },
    [duration, client, reportBody],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      seekTo(v.currentTime + delta);
      setSeekFlash({ dir: delta < 0 ? 'back' : 'fwd', key: Date.now() });
    },
    [seekTo],
  );

  const toggleFullscreen = useCallback(() => {
    const v = videoRef.current;
    if (canElementFullscreen()) {
      if (fullscreenElement()) exitFullscreen();
      else if (rootRef.current) enterFullscreen(rootRef.current);
    } else if (v?.webkitEnterFullscreen) {
      v.webkitEnterFullscreen(); // iPhone：只能使用系统播放器全屏
    }
  }, []);

  const togglePip = useCallback(async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled) await v.requestPictureInPicture();
      else if (v.webkitSetPresentationMode)
        v.webkitSetPresentationMode(v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    } catch {
      /* ignore */
    }
  }, []);
  const pipSupported =
    typeof document !== 'undefined' &&
    (document.pictureInPictureEnabled || !!(videoRef.current?.webkitSupportsPresentationMode?.('picture-in-picture') ?? isIOS));

  const goBack = useCallback(() => {
    if (fullscreenElement()) exitFullscreen();
    if (window.history.length > 1) navigate(-1);
    else navigate(`/item/${itemId}`, { replace: true });
  }, [navigate, itemId]);

  const goNext = useCallback(() => {
    if (!nextEp) return;
    navigate(`/play/${nextEp.Id}?start=0`, { replace: true });
  }, [nextEp, navigate]);

  const restartWith = useCallback(
    (patch: Partial<StartOpts>) => {
      const o = optsRef.current;
      const it = itemRef.current;
      const v = videoRef.current;
      if (!o || !it) return;
      start({ ...o, ...patch, startSec: v && v.currentTime > 0 ? v.currentTime : o.startSec, fallbackLevel: patch.fallbackLevel ?? o.fallbackLevel }, it);
    },
    [start],
  );

  const changeAudio = (idx: number) => {
    setSheet(null);
    if (idx === audioIdx) return;
    setAudioIdx(idx);
    restartWith({ audioIdx: idx });
  };

  const changeSub = (idx: number) => {
    setSheet(null);
    if (idx === subIdx) return;
    const prev = subIdx;
    setSubIdx(idx);
    const p = planRef.current;
    const o = optsRef.current;
    if (!p || !o) return;
    const streams = p.mediaSource.MediaStreams;
    const store = p.remux ? attachRef.current?.embeddedSubs : null;
    // 需要服务器烧录的字幕：图形字幕，且不能在本地显示
    const needsBurn = (i: number) => {
      const s = streams.find((m) => m.Type === 'Subtitle' && m.Index === i);
      if (!s || isTextSubtitle(s.Codec, s.IsTextSubtitleStream)) return false;
      return !(store && !s.IsExternal && store.has(i));
    };
    optsRef.current = { ...o, subIdx: idx };
    if (needsBurn(idx) || (prev >= 0 && needsBurn(prev) && !p.remux)) {
      if (needsBurn(idx)) toast(t('burnInNotice'));
      restartWith({ subIdx: idx }); // 需要服务器烧录（或取消烧录）
    } else {
      applySubtitle(p, idx);
    }
  };

  const changeQuality = (b: number) => {
    setSheet(null);
    if (b === quality) return;
    setQuality(b);
    restartWith({ maxBitrate: b });
  };

  const requestBif = useCallback(() => {
    if (bifRequested.current) return;
    bifRequested.current = true;
    const p = planRef.current;
    fetch(client.url(`/Videos/${itemId}/index.bif`, { width: 320, MediaSourceId: p?.mediaSource.Id, api_key: client.accessToken }))
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => buf && setBif(parseBif(buf)))
      .catch(() => undefined);
  }, [client, itemId]);

  // ---------------- 片头 / 下一集 ----------------
  const inIntro =
    settings.showSkipIntro &&
    !!introStart &&
    !!introEnd &&
    current >= ticksToSeconds(introStart.StartPositionTicks) &&
    current < ticksToSeconds(introEnd.StartPositionTicks) - 1;

  useEffect(() => {
    if (!nextEp || !settings.autoPlayNext || !duration || upNextDismissed.current) return;
    const trigger = creditsStart ? ticksToSeconds(creditsStart.StartPositionTicks) : duration - 20;
    if (current >= trigger && current < duration - 0.5 && playing) {
      setUpNext((u) => u || { remaining: Math.min(15, Math.max(5, Math.round(duration - current))) });
    } else if (current < trigger) setUpNext(null);
  }, [current, duration, nextEp, settings.autoPlayNext, creditsStart, playing]);

  useEffect(() => {
    if (!upNext) return;
    if (upNext.remaining <= 0) {
      goNext();
      return;
    }
    const timer = setTimeout(() => setUpNext((u) => (u ? { remaining: u.remaining - 1 } : u)), 1000);
    return () => clearTimeout(timer);
  }, [upNext, goNext]);

  useEffect(() => {
    const v = videoRef.current!;
    const onEnded = () => {
      if (nextEp && settings.autoPlayNext && !upNextDismissed.current) goNext();
      else goBack();
    };
    v.addEventListener('ended', onEnded);
    return () => v.removeEventListener('ended', onEnded);
  }, [nextEp, settings.autoPlayNext, goNext, goBack]);

  // ---------------- 锁屏 / 控制中心 ----------------
  useEffect(() => {
    if (!item || !('mediaSession' in navigator)) return;
    const art = item.ImageTags?.Primary
      ? client.imageUrl(item.Id, 'Primary', { maxWidth: 512, tag: item.ImageTags.Primary })
      : item.SeriesId && item.SeriesPrimaryImageTag
        ? client.imageUrl(item.SeriesId, 'Primary', { maxWidth: 512, tag: item.SeriesPrimaryImageTag })
        : undefined;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.Name,
      artist: item.SeriesName ? `${item.SeriesName} ${episodeCode(item)}` : item.ProductionYear ? String(item.ProductionYear) : '',
      artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
    const ms = navigator.mediaSession;
    const set = (a: MediaSessionAction, h: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(a, h);
      } catch {
        /* 不支持的动作 */
      }
    };
    set('play', () => videoRef.current?.play());
    set('pause', () => {
      const v = videoRef.current;
      if (!v) return;
      delete v.dataset.lumenRebuffer;
      v.pause();
    });
    set('seekbackward', (d) => seekBy(-(d.seekOffset || step)));
    set('seekforward', (d) => seekBy(d.seekOffset || step));
    set('seekto', (d) => d.seekTime !== undefined && seekTo(d.seekTime));
    set('nexttrack', nextEp ? () => goNext() : null);
  }, [item, client, seekBy, seekTo, nextEp, goNext, step]);

  useEffect(() => {
    if (!('mediaSession' in navigator) || !duration) return;
    try {
      navigator.mediaSession.setPositionState({ duration, position: Math.min(current, duration), playbackRate: rate });
    } catch {
      /* ignore */
    }
  }, [current, duration, rate]);

  // ---------------- 键盘 ----------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet || e.metaKey || e.ctrlKey || e.altKey) return;
      const v = videoRef.current;
      if (!v) return;
      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
          togglePlay();
          break;
        case 'ArrowLeft':
        case 'j':
          seekBy(-step);
          break;
        case 'ArrowRight':
        case 'l':
          seekBy(step);
          break;
        case 'ArrowUp':
          v.volume = Math.min(1, v.volume + 0.1);
          break;
        case 'ArrowDown':
          v.volume = Math.max(0, v.volume - 0.1);
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
        case 'm':
        case 'M':
          v.muted = !v.muted;
          break;
        case 'n':
        case 'N':
          goNext();
          break;
        case 'c':
        case 'C':
          setSheet('sub');
          break;
        case 'i':
        case 'I':
          setShowInfo((s) => !s);
          break;
        case 'Escape':
          if (!fullscreenElement()) goBack();
          break;
        default:
          return;
      }
      e.preventDefault();
      poke();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheet, togglePlay, seekBy, toggleFullscreen, goNext, goBack, poke, step]);

  // ---------------- 手势 ----------------
  const tapState = useRef<{ t: number; x: number; timer?: number }>({ t: 0, x: 0 });
  const onSurfaceUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') {
      if (e.button !== 0) return;
      togglePlay();
      poke();
      return;
    }
    const now = Date.now();
    const rect = e.currentTarget.getBoundingClientRect();
    const zone = (e.clientX - rect.left) / rect.width;
    const ts = tapState.current;
    if (now - ts.t < 300 && Math.abs(e.clientX - ts.x) < 80 && (zone < 0.35 || zone > 0.65)) {
      window.clearTimeout(ts.timer);
      ts.t = 0;
      seekBy(zone < 0.5 ? -step : step);
      return;
    }
    ts.t = now;
    ts.x = e.clientX;
    window.clearTimeout(ts.timer);
    ts.timer = window.setTimeout(() => {
      if (controls) setControls(false);
      else poke();
    }, 260);
  };

  // ---------------- 视图 ----------------
  const ms = plan?.mediaSource;
  const streams: MediaStream[] = ms?.MediaStreams || item?.MediaSources?.[0]?.MediaStreams || [];
  const audioStreams = streams.filter((s) => s.Type === 'Audio');
  const subStreams = streams.filter((s) => s.Type === 'Subtitle');
  const videoStream = streams.find((s) => s.Type === 'Video');
  const shownTime = scrub ?? current;
  const title = item?.Type === 'Episode' ? item.SeriesName || item.Name : item?.Name || '';
  const subtitle = item?.Type === 'Episode' ? [episodeCode(item), item.Name].filter(Boolean).join(' · ') : item?.ProductionYear ? String(item.ProductionYear) : '';
  const methodLabel = plan
    ? plan.remux
      ? t('localRemuxLabel')
      : plan.method === 'DirectPlay'
      ? t('directPlay')
      : plan.method === 'DirectStream'
        ? t('directStream') + (plan.audioTranscoded ? ` + ${t('audio')} ${t('transcode')}` : '')
        : t('transcode')
    : '';
  const showControls = controls || !playing || status !== 'ready';

  return (
    <div
      ref={rootRef}
      className={`player ${showControls ? 'controls-on' : 'controls-off'} sub-size-${settings.subtitleSize} sub-bg-${settings.subtitleBackground}`}
      onPointerMove={(e) => e.pointerType === 'mouse' && poke()}
    >
      <video
        ref={videoRef}
        className="player-video"
        playsInline
        preload="auto"
        x-webkit-airplay="allow"
        // eslint-disable-next-line react/no-unknown-property
        webkit-playsinline="true"
      />
      <div ref={assRef} className="ass-layer" />
      <canvas ref={pgsCanvasRef} className="pgs-layer" />
      {cueHtml && (
        <div className="vtt-layer" aria-live="off">
          <span className="subtitle-cue" dangerouslySetInnerHTML={{ __html: cueHtml }} />
        </div>
      )}

      <div className="player-surface" onPointerUp={onSurfaceUp} onDoubleClick={() => !isTouch && toggleFullscreen()} />

      {seekFlash && (
        <div key={seekFlash.key} className={`seek-flash ${seekFlash.dir}`}>
          <Icon name={seekFlash.dir === 'back' ? 'replay' : 'forwardCircle'} size={34} />
          <span>{step}s</span>
        </div>
      )}

      {(status === 'loading' || (waiting && playing)) && status !== 'error' && (
        <div className="player-center">
          <Spinner size={56} />
        </div>
      )}

      {needsTap && status === 'ready' && (
        <button className="player-bigplay" onClick={togglePlay} aria-label={t('play')}>
          <Icon name="play" size={44} />
        </button>
      )}

      {status === 'error' && (
        <div className="player-error">
          <Icon name="info" size={40} />
          <h3>{t('playbackError')}</h3>
          <p>{t('playbackErrorDesc')}</p>
          {errorMsg && <code>{errorMsg}</code>}
          <div className="row-actions">
            <button
              className="btn btn-primary"
              onClick={() => item && start({ ...(optsRef.current as StartOpts), fallbackLevel: 1, startSec: current }, item)}
            >
              {t('retry')}
            </button>
            <button className="btn btn-secondary" onClick={goBack}>
              {t('back')}
            </button>
          </div>
        </div>
      )}

      {/* 顶栏 */}
      <div className="player-top">
        <button className="icon-btn glass" onClick={goBack} aria-label={t('back')}>
          <Icon name="back" size={24} />
        </button>
        <div className="player-title">
          <div className="ellipsis">{title}</div>
          {subtitle && <small className="ellipsis">{subtitle}</small>}
        </div>
        {airplay && (
          <button className="icon-btn" onClick={() => videoRef.current?.webkitShowPlaybackTargetPicker?.()} aria-label="AirPlay">
            <Icon name="airplay" size={22} />
          </button>
        )}
        <button className="icon-btn" onClick={() => setShowInfo((s) => !s)} aria-label={t('playbackInfo')}>
          <Icon name="info" size={22} />
        </button>
      </div>

      {/* 中间按钮 */}
      {status === 'ready' && !needsTap && (
        <div className="player-mid">
          <button className="icon-btn mid-btn" onClick={() => seekBy(-step)} aria-label={t('rewind')}>
            <Icon name="replay" size={34} />
            <span className="mid-step">{step}</span>
          </button>
          <button className="icon-btn mid-btn mid-play" onClick={togglePlay} aria-label={playing ? t('pause') : t('play')}>
            {!(waiting && playing) && <Icon name={playing ? 'pause' : 'play'} size={44} />}
          </button>
          <button className="icon-btn mid-btn" onClick={() => seekBy(step)} aria-label={t('forward')}>
            <Icon name="forwardCircle" size={34} />
            <span className="mid-step">{step}</span>
          </button>
        </div>
      )}

      {/* 跳过片头 */}
      {inIntro && introEnd && (
        <button className="skip-btn" onClick={() => seekTo(ticksToSeconds(introEnd.StartPositionTicks))}>
          {t('skipIntro')}
        </button>
      )}

      {/* 下一集 */}
      {upNext && nextEp && (
        <div className="upnext">
          <div className="upnext-text">
            <small>{t('upNextIn', upNext.remaining)}</small>
            <strong className="ellipsis">
              {episodeCode(nextEp)} · {nextEp.Name}
            </strong>
          </div>
          <button className="btn btn-primary" onClick={goNext}>
            <Icon name="play" size={18} /> {t('playNow')}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => {
              upNextDismissed.current = true;
              setUpNext(null);
            }}
          >
            {t('cancel')}
          </button>
        </div>
      )}

      {/* 底栏 */}
      <div className="player-bottom">
        <div className="time-row">
          <span className="time">{formatClock(shownTime)}</span>
          <SeekBar
            duration={duration}
            current={current}
            bufferedEnd={bufferedEnd}
            markers={markers}
            bif={bif}
            onSeek={seekTo}
            onScrub={setScrub}
            onRequestBif={requestBif}
          />
          <span className="time">-{formatClock(Math.max(0, duration - shownTime))}</span>
        </div>
        <div className="button-row">
          <button className="icon-btn hide-touch" onClick={togglePlay} aria-label={playing ? t('pause') : t('play')}>
            <Icon name={playing ? 'pause' : 'play'} size={26} />
          </button>
          {!isIOS && (
            <div className="volume">
              <button
                className="icon-btn"
                onClick={() => videoRef.current && (videoRef.current.muted = !videoRef.current.muted)}
                aria-label={muted ? t('unmute') : t('mute')}
              >
                <Icon name={muted || volume === 0 ? 'volumeOff' : 'volume'} size={24} />
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const v = videoRef.current;
                  if (!v) return;
                  v.volume = Number(e.target.value);
                  v.muted = false;
                }}
                aria-label={t('mute')}
              />
            </div>
          )}
          <span className="ends-at hide-sm">{duration ? formatEndsAt(Math.max(0, duration - current) / rate) : ''}</span>
          <div className="grow" />
          {nextEp && (
            <button className="icon-btn" onClick={goNext} aria-label={t('nextEpisode')} title={t('nextEpisode')}>
              <Icon name="next" size={24} />
            </button>
          )}
          {subStreams.length > 0 && (
            <button className={`icon-btn ${subIdx >= 0 ? 'active' : ''}`} onClick={() => setSheet('sub')} aria-label={t('subtitles')} title={t('subtitles')}>
              <Icon name="subtitles" size={24} />
            </button>
          )}
          {audioStreams.length > 1 && (
            <button className="icon-btn" onClick={() => setSheet('audio')} aria-label={t('audio')} title={t('audio')}>
              <Icon name="audio" size={24} />
            </button>
          )}
          <button className="icon-btn" onClick={() => setSheet('settings')} aria-label={t('settings')} title={t('settings')}>
            <Icon name="settings" size={24} />
          </button>
          {pipSupported && (
            <button className="icon-btn" onClick={togglePip} aria-label={t('pip')} title={t('pip')}>
              <Icon name="pip" size={24} />
            </button>
          )}
          <button className="icon-btn" onClick={toggleFullscreen} aria-label={isFs ? t('exitFullscreen') : t('fullscreen')} title={t('fullscreen')}>
            <Icon name={isFs ? 'fullscreenExit' : 'fullscreen'} size={24} />
          </button>
        </div>
      </div>

      {/* 播放信息 */}
      {showInfo && plan && (
        <div className="player-info" onClick={() => setShowInfo(false)}>
          <InfoRow k={t('playMethod')} v={methodLabel} />
          <InfoRow k={t('container')} v={(ms?.Container || '').toUpperCase()} />
          <InfoRow
            k={t('videoCodec')}
            v={[videoStream?.Codec?.toUpperCase(), resolutionLabel(videoStream?.Width, videoStream?.Height), videoStream?.VideoRange].filter(Boolean).join(' · ')}
          />
          <InfoRow k={t('audioCodec')} v={(() => {
            const a = audioStreams.find((s) => s.Index === audioIdx);
            return a ? streamLabel(a) : '';
          })()} />
          <InfoRow k={t('bitrate')} v={formatBitrate(ms?.Bitrate)} />
          {plan.remux && <InfoRow k="Remux" v={remuxDebug} />}
          {!plan.remux && remuxFailNote.current && <InfoRow k={t('remuxFailed')} v={remuxFailNote.current} />}
          <InfoRow k="Engine" v={plan.remux ? 'MSE remux (MKV → fMP4)' : plan.isHls ? (caps.useNativeHls ? 'Native HLS' : 'hls.js') : 'Progressive'} />
          {plan.method !== 'DirectPlay' && <InfoRow k="Reasons" v={analyzeTranscodeUrl(plan.url).reasons.join(', ')} />}
          {videoRef.current && videoRef.current.videoWidth > 0 && (
            <InfoRow k={t('resolution')} v={`${videoRef.current.videoWidth}×${videoRef.current.videoHeight}`} />
          )}
          <InfoRow k={t('deviceSupport')} v={mseSummary()} />
          {notices.current.length > 0 && <InfoRow k={t('recentNotices')} v={notices.current.join('\n')} />}
        </div>
      )}

      <Sheet open={sheet === 'audio'} title={t('audio')} onClose={() => setSheet(null)} className="player-sheet">
        <OptionList
          options={audioStreams.map((s) => ({
            value: s.Index,
            label: streamLabel(s),
            desc: [
              trackDesc(s),
              !audioDecodable(s.Codec, !!plan?.remux) ? t('audioCannotDecode') : plan?.remux && audioNeedsTranscode(s.Codec) ? t('audioTranscoded') : '',
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
          value={audioIdx ?? -1}
          onChange={changeAudio}
        />
      </Sheet>
      <Sheet open={sheet === 'sub'} title={t('subtitles')} onClose={() => setSheet(null)} className="player-sheet">
        <OptionList
          options={[{ value: -1, label: t('off') }, ...subStreams.map((s) => ({ value: s.Index, label: streamLabel(s), desc: trackDesc(s) }))]}
          value={subIdx}
          onChange={changeSub}
        />
      </Sheet>
      <Sheet open={sheet === 'settings'} title={t('settings')} onClose={() => setSheet(null)} className="player-sheet">
        <div className="option-list">
          <button className="option" onClick={() => setSheet('speed')}>
            <span className="option-text">
              <span>{t('speed')}</span>
            </span>
            <span className="muted">{rate === 1 ? t('normal') : `${rate}×`}</span>
          </button>
          <button className="option" onClick={() => setSheet('quality')}>
            <span className="option-text">
              <span>{t('quality')}</span>
            </span>
            <span className="muted">{quality ? `${quality / 1_000_000} Mbps` : t('qualityOriginal')}</span>
          </button>
          <button
            className="option"
            onClick={() => {
              setShowInfo(true);
              setSheet(null);
            }}
          >
            <span className="option-text">
              <span>{t('playbackInfo')}</span>
            </span>
            <span className="muted">{methodLabel}</span>
          </button>
        </div>
      </Sheet>
      <Sheet open={sheet === 'speed'} title={t('speed')} onClose={() => setSheet(null)} className="player-sheet">
        <OptionList
          options={SPEEDS.map((s) => ({ value: s, label: s === 1 ? t('normal') : `${s}×` }))}
          value={rate}
          onChange={(s) => {
            if (videoRef.current) videoRef.current.playbackRate = s;
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'quality'} title={t('quality')} onClose={() => setSheet(null)} className="player-sheet">
        <OptionList
          options={QUALITIES.map((q) => ({ value: q, label: q ? `${q / 1_000_000} Mbps` : t('qualityOriginal') }))}
          value={quality}
          onChange={changeQuality}
        />
      </Sheet>
    </div>
  );
}

function InfoRow({ k, v }: { k: string; v?: string }) {
  if (!v) return null;
  return (
    <div className="info-row">
      <span>{k}</span>
      <strong>{v}</strong>
    </div>
  );
}
