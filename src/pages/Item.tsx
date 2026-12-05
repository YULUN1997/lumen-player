import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { BaseItem, MediaSource, MediaStream } from '../api/types';
import { Card, Img, Row } from '../components/Cards';
import { CenterSpinner, ErrorState, OptionList, Sheet } from '../components/Common';
import { Icon } from '../components/Icon';
import { LibraryGrid } from './Library';
import { useApp, useAsync, useClient } from '../lib/context';
import {
  episodeCode,
  formatClock,
  formatEndsAt,
  formatRuntime,
  formatYearRange,
  resolutionLabel,
  seasonName,
  streamLabel,
  ticksToSeconds,
} from '../lib/format';
import { t } from '../lib/i18n';

const PLAYABLE = new Set(['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer']);

export default function ItemPage() {
  const { id = '' } = useParams();
  const client = useClient();
  const item = useAsync(() => client.getItem(id), [client, id]);
  if (item.error) return <ErrorState onRetry={item.reload} />;
  if (!item.data || item.data.Id !== id) return <CenterSpinner />;
  return <ItemDetail key={id} item={item.data} setItem={(u) => item.setData((d) => (d ? u(d) : d))} />;
}

function ItemDetail({ item, setItem }: { item: BaseItem; setItem: (u: (d: BaseItem) => BaseItem) => void }) {
  const client = useClient();
  const { toast } = useApp();
  const navigate = useNavigate();
  const playable = PLAYABLE.has(item.Type) && item.MediaType === 'Video';
  const isSeries = item.Type === 'Series';
  const isSeason = item.Type === 'Season';
  const isContainer = !playable && !isSeries && !isSeason && !!item.IsFolder;

  // ---- 版本 / 音轨 / 字幕选择 ----
  const sources = item.MediaSources || [];
  const [sourceId, setSourceId] = useState(sources[0]?.Id);
  const source: MediaSource | undefined = sources.find((s) => s.Id === sourceId) || sources[0];
  const streams = source?.MediaStreams || item.MediaStreams || [];
  const audioStreams = streams.filter((s) => s.Type === 'Audio');
  const subStreams = streams.filter((s) => s.Type === 'Subtitle');
  const videoStream = streams.find((s) => s.Type === 'Video');
  const [audioIdx, setAudioIdx] = useState<number | undefined>(source?.DefaultAudioStreamIndex ?? audioStreams[0]?.Index);
  const [subIdx, setSubIdx] = useState<number>(source?.DefaultSubtitleStreamIndex ?? -1);
  useEffect(() => {
    setAudioIdx(source?.DefaultAudioStreamIndex ?? audioStreams[0]?.Index);
    setSubIdx(source?.DefaultSubtitleStreamIndex ?? -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceId]);
  const [sheet, setSheet] = useState<null | 'version' | 'audio' | 'sub'>(null);

  // ---- 剧集：下一集 ----
  const nextUp = useAsync(async () => {
    if (!isSeries) return null;
    const r = await client.getNextUp(1, item.Id);
    if (r.Items[0]) return r.Items[0];
    const eps = await client.getEpisodes(item.Id);
    return eps.Items[0] || null;
  }, [client, item.Id, isSeries]);

  const ud = item.UserData || {};
  const resumeSec = ticksToSeconds(ud.PlaybackPositionTicks);
  const runtimeSec = ticksToSeconds(item.RunTimeTicks);

  function play(fromStart = false, target: BaseItem = item) {
    const q = new URLSearchParams();
    if (target.Id === item.Id) {
      if (source && sources.length > 1) q.set('source', source.Id);
      if (audioIdx !== undefined) q.set('audio', String(audioIdx));
      q.set('sub', String(subIdx));
    }
    if (fromStart) q.set('start', '0');
    navigate(`/play/${target.Id}?${q.toString()}`);
  }

  async function toggleFavorite() {
    const v = !ud.IsFavorite;
    setItem((d) => ({ ...d, UserData: { ...d.UserData, IsFavorite: v } }));
    try {
      await client.setFavorite(item.Id, v);
    } catch {
      setItem((d) => ({ ...d, UserData: { ...d.UserData, IsFavorite: !v } }));
      toast(t('loadFailed'));
    }
  }

  async function togglePlayed() {
    const v = !ud.Played;
    setItem((d) => ({ ...d, UserData: { ...d.UserData, Played: v, PlaybackPositionTicks: 0, PlayedPercentage: 0 } }));
    try {
      await client.setPlayed(item.Id, v);
    } catch {
      setItem((d) => ({ ...d, UserData: { ...d.UserData, Played: !v } }));
      toast(t('loadFailed'));
    }
  }

  // ---- 图片 ----
  const backdrop = item.BackdropImageTags?.length
    ? client.imageUrl(item.Id, 'Backdrop', { maxWidth: 1920, tag: item.BackdropImageTags[0], index: 0 })
    : item.ParentBackdropItemId && item.ParentBackdropImageTags?.length
      ? client.imageUrl(item.ParentBackdropItemId, 'Backdrop', { maxWidth: 1920, tag: item.ParentBackdropImageTags[0], index: 0 })
      : null;
  const logo = item.ImageTags?.Logo
    ? client.imageUrl(item.Id, 'Logo', { maxWidth: 700, tag: item.ImageTags.Logo })
    : item.ParentLogoItemId && item.ParentLogoImageTag
      ? client.imageUrl(item.ParentLogoItemId, 'Logo', { maxWidth: 700, tag: item.ParentLogoImageTag })
      : null;
  const isLandscapePrimary = item.Type === 'Episode' || item.Type === 'Video' || (item.PrimaryImageAspectRatio || 0) > 1.2;
  const poster = item.ImageTags?.Primary
    ? client.imageUrl(item.Id, 'Primary', { maxWidth: isLandscapePrimary ? 640 : 400, tag: item.ImageTags.Primary })
    : null;

  const metaParts = [
    item.Type === 'Episode' ? episodeCode(item) : '',
    formatYearRange(item),
    item.OfficialRating ? <span className="tag" key="r">{item.OfficialRating}</span> : '',
    runtimeSec ? formatRuntime(item.RunTimeTicks) : '',
    playable && runtimeSec ? formatEndsAt(runtimeSec - resumeSec) : '',
  ].filter(Boolean);

  const people = (item.People || []).slice(0, 30).map(
    (p) => ({ Id: p.Id, Name: p.Name, Type: 'Person', Role: p.Role || p.Type, ImageTags: p.PrimaryImageTag ? { Primary: p.PrimaryImageTag } : {} }) as BaseItem,
  );

  return (
    <div className={`page detail detail-${item.Type.toLowerCase()}`}>
      <div className="detail-backdrop">
        <Img src={backdrop} alt="" fallback={<span />} />
        <div className="detail-shade" />
      </div>
      <div className="detail-topbar">
        <button className="icon-btn glass" onClick={() => history.back()} aria-label={t('back')}>
          <Icon name="back" size={22} />
        </button>
      </div>

      <div className="detail-main">
        {poster && !isSeries && (
          <div className={`detail-poster ${isLandscapePrimary ? 'landscape' : ''}`}>
            <Img src={poster} alt={item.Name} />
          </div>
        )}
        {poster && isSeries && (
          <div className="detail-poster">
            <Img src={poster} alt={item.Name} />
          </div>
        )}
        <div className="detail-info">
          {(item.Type === 'Episode' || isSeason) && item.SeriesId && (
            <Link to={`/item/${item.SeriesId}`} className="detail-series-link">
              {item.SeriesName}
              {item.Type === 'Episode' && item.SeasonName ? ` · ${item.SeasonName}` : ''}
            </Link>
          )}
          {logo && item.Type !== 'Episode' && !isSeason ? (
            <img className="detail-logo" src={logo} alt={item.Name} />
          ) : (
            <h1 className="detail-title">{item.Name}</h1>
          )}
          <div className="meta-line">
            {metaParts.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : p))}
            {item.CommunityRating ? <span className="rating">★ {item.CommunityRating.toFixed(1)}</span> : null}
            {item.CriticRating ? <span className="rating critic">🍅 {item.CriticRating}%</span> : null}
          </div>
          {playable && videoStream && <MediaBadges video={videoStream} audio={audioStreams.find((a) => a.Index === audioIdx)} source={source} />}
          {item.Genres && item.Genres.length > 0 && <div className="genres">{item.Genres.slice(0, 5).join(' · ')}</div>}

          <div className="detail-actions">
            {playable && (
              <button className="btn btn-primary btn-lg" onClick={() => play(false)}>
                <Icon name="play" size={22} />
                {resumeSec > 30 ? t('resumeFrom', formatClock(resumeSec)) : t('play')}
              </button>
            )}
            {isSeries && nextUp.data && (
              <button className="btn btn-primary btn-lg" onClick={() => play(false, nextUp.data!)}>
                <Icon name="play" size={22} />
                {nextUp.data.UserData?.PlaybackPositionTicks ? t('resume') : t('play')} {episodeCode(nextUp.data)}
              </button>
            )}
            {playable && resumeSec > 30 && (
              <button className="btn btn-secondary btn-icon-text" onClick={() => play(true)} title={t('playFromStart')}>
                <Icon name="replay" size={20} />
                <span className="hide-sm">{t('playFromStart')}</span>
              </button>
            )}
            {item.Type !== 'CollectionFolder' && (
              <>
                <button
                  className={`btn btn-round ${ud.Played ? 'on' : ''}`}
                  onClick={togglePlayed}
                  aria-pressed={!!ud.Played}
                  title={ud.Played ? t('markUnplayed') : t('markPlayed')}
                >
                  <Icon name="check" size={22} />
                </button>
                <button
                  className={`btn btn-round ${ud.IsFavorite ? 'on fav' : ''}`}
                  onClick={toggleFavorite}
                  aria-pressed={!!ud.IsFavorite}
                  title={ud.IsFavorite ? t('unfavorite') : t('favorite')}
                >
                  <Icon name={ud.IsFavorite ? 'heartFilled' : 'heart'} size={22} />
                </button>
              </>
            )}
            {item.RemoteTrailers?.[0] && (
              <a className="btn btn-round" href={item.RemoteTrailers[0].Url} target="_blank" rel="noreferrer" title={t('trailer')}>
                <Icon name="film" size={22} />
              </a>
            )}
          </div>

          {playable && (sources.length > 1 || audioStreams.length > 1 || subStreams.length > 0) && (
            <div className="track-pickers">
              {sources.length > 1 && (
                <button className="picker" onClick={() => setSheet('version')}>
                  <small>{t('version')}</small>
                  <span className="ellipsis">{source?.Name || source?.Container}</span>
                  <Icon name="chevronDown" size={16} />
                </button>
              )}
              {audioStreams.length > 0 && (
                <button className="picker" onClick={() => setSheet('audio')}>
                  <small>{t('audio')}</small>
                  <span className="ellipsis">{streamLabel(audioStreams.find((a) => a.Index === audioIdx) || audioStreams[0])}</span>
                  <Icon name="chevronDown" size={16} />
                </button>
              )}
              {subStreams.length > 0 && (
                <button className="picker" onClick={() => setSheet('sub')}>
                  <small>{t('subtitles')}</small>
                  <span className="ellipsis">{subIdx < 0 ? t('off') : streamLabel(subStreams.find((s) => s.Index === subIdx) || subStreams[0])}</span>
                  <Icon name="chevronDown" size={16} />
                </button>
              )}
            </div>
          )}

          {item.Taglines?.[0] && <p className="tagline">{item.Taglines[0]}</p>}
          {item.Overview && <Overview text={item.Overview} />}
          {item.Studios && item.Studios.length > 0 && <div className="muted small">{item.Studios.map((s) => s.Name).join(' · ')}</div>}
        </div>
      </div>

      {isSeries && <SeriesSeasons series={item} />}
      {isSeason && item.SeriesId && <EpisodeList seriesId={item.SeriesId} seasonId={item.Id} />}
      {item.Type === 'Episode' && item.SeriesId && item.SeasonId && (
        <section className="section">
          <h2 className="section-title">{item.SeasonName || t('episodes')}</h2>
          <EpisodeList seriesId={item.SeriesId} seasonId={item.SeasonId} currentId={item.Id} compact />
        </section>
      )}
      {isContainer && (
        <section className="section">
          <h2 className="section-title">{item.Type === 'BoxSet' ? t('inCollection') : item.Name}</h2>
          <LibraryGrid parent={{ ...item, CollectionType: undefined }} showHeader={false} />
        </section>
      )}
      {people.length > 0 && <Row title={t('cast')} items={people} shape="portrait" />}
      {(playable || isSeries) && item.Type !== 'Episode' && <SimilarRow id={item.Id} />}

      <Sheet open={sheet === 'version'} title={t('version')} onClose={() => setSheet(null)}>
        <OptionList
          options={sources.map((s) => ({ value: s.Id, label: s.Name || s.Container || s.Id, desc: describeSource(s) }))}
          value={source?.Id || ''}
          onChange={(v) => {
            setSourceId(v);
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'audio'} title={t('audio')} onClose={() => setSheet(null)}>
        <OptionList
          options={audioStreams.map((s) => ({ value: s.Index, label: streamLabel(s), desc: trackDesc(s) }))}
          value={audioIdx ?? -1}
          onChange={(v) => {
            setAudioIdx(v);
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'sub'} title={t('subtitles')} onClose={() => setSheet(null)}>
        <OptionList
          options={[{ value: -1, label: t('off') }, ...subStreams.map((s) => ({ value: s.Index, label: streamLabel(s), desc: trackDesc(s) }))]}
          value={subIdx}
          onChange={(v) => {
            setSubIdx(v);
            setSheet(null);
          }}
        />
      </Sheet>
    </div>
  );
}

export function trackDesc(s: MediaStream): string {
  const parts: string[] = [];
  if (s.Codec) parts.push(s.Codec.toUpperCase());
  if (s.ChannelLayout) parts.push(s.ChannelLayout);
  if (s.IsDefault) parts.push(t('default'));
  if (s.IsForced) parts.push(t('forced'));
  if (s.IsExternal) parts.push(t('external'));
  return parts.join(' · ');
}

function describeSource(s: MediaSource): string {
  const v = s.MediaStreams?.find((m) => m.Type === 'Video');
  return [resolutionLabel(v?.Width, v?.Height), v?.Codec?.toUpperCase(), s.Container?.toUpperCase(), s.Size ? `${(s.Size / 1024 ** 3).toFixed(1)} GB` : '']
    .filter(Boolean)
    .join(' · ');
}

function MediaBadges({ video, audio, source }: { video: MediaStream; audio?: MediaStream; source?: MediaSource }) {
  const res = resolutionLabel(video.Width, video.Height);
  const hdr = video.ExtendedVideoType && video.ExtendedVideoType !== 'None' ? video.ExtendedVideoType : video.VideoRange === 'HDR' ? 'HDR' : '';
  const badges = [
    res,
    hdr === 'DolbyVision' ? 'Dolby Vision' : hdr,
    video.Codec?.toUpperCase(),
    audio?.Codec ? audio.Codec.toUpperCase() + (audio.Channels ? ` ${audio.Channels > 2 ? `${audio.Channels - 1}.1` : `${audio.Channels}.0`}` : '') : '',
    source?.Container?.toUpperCase(),
  ].filter(Boolean);
  return (
    <div className="badges">
      {badges.map((b) => (
        <span key={b} className="media-badge">
          {b}
        </span>
      ))}
    </div>
  );
}

function Overview({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 220;
  return (
    <div className="overview">
      <p className={open || !long ? '' : 'clamp'}>{text}</p>
      {long && (
        <button className="link-btn" onClick={() => setOpen(!open)}>
          {open ? t('less') : t('more')}
        </button>
      )}
    </div>
  );
}

function SimilarRow({ id }: { id: string }) {
  const client = useClient();
  const similar = useAsync(() => client.getSimilar(id), [client, id]);
  return <Row title={t('similar')} items={similar.data?.Items || []} />;
}

function SeriesSeasons({ series }: { series: BaseItem }) {
  const client = useClient();
  const seasons = useAsync(() => client.getSeasons(series.Id), [client, series.Id]);
  const key = `lumen.season.${series.Id}`;
  const [selected, setSelected] = useState<string | null>(() => sessionStorage.getItem(key));
  const list = seasons.data?.Items || [];
  const current = list.find((s) => s.Id === selected) || list.find((s) => (s.IndexNumber ?? 0) > 0) || list[0];
  useEffect(() => {
    if (current) sessionStorage.setItem(key, current.Id);
  }, [current, key]);

  if (seasons.error) return <ErrorState onRetry={seasons.reload} />;
  if (!list.length) return null;
  return (
    <section className="section">
      <div className="season-tabs" role="tablist">
        {list.map((s) => (
          <button
            key={s.Id}
            role="tab"
            aria-selected={s.Id === current?.Id}
            className={`season-tab ${s.Id === current?.Id ? 'active' : ''}`}
            onClick={() => setSelected(s.Id)}
          >
            {seasonName(s)}
            {!!s.UserData?.UnplayedItemCount && <span className="dot" />}
          </button>
        ))}
      </div>
      {current && <EpisodeList seriesId={series.Id} seasonId={current.Id} />}
    </section>
  );
}

function EpisodeList({ seriesId, seasonId, currentId, compact }: { seriesId: string; seasonId: string; currentId?: string; compact?: boolean }) {
  const client = useClient();
  const navigate = useNavigate();
  const eps = useAsync(() => client.getEpisodes(seriesId, seasonId), [client, seriesId, seasonId]);
  const items = eps.data?.Items || [];
  const listRef = useMemo(() => ({ current: null as HTMLDivElement | null }), []);
  useEffect(() => {
    if (!currentId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-id="${currentId}"]`);
    if (el) listRef.current.scrollLeft = el.offsetLeft - 16;
  }, [currentId, items.length, listRef]);

  if (eps.error) return <ErrorState onRetry={eps.reload} />;
  if (eps.loading && !items.length)
    return (
      <div className="episode-list">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="episode skeleton-episode">
            <div className="episode-thumb skeleton" />
          </div>
        ))}
      </div>
    );

  if (compact)
    return (
      <div className="row-scroll row-landscape" ref={(el) => (listRef.current = el)}>
        {items.map((ep) => (
          <div key={ep.Id} data-id={ep.Id} className={ep.Id === currentId ? 'current-ep' : ''}>
            <Card item={ep} shape="landscape" />
          </div>
        ))}
      </div>
    );

  return (
    <div className="episode-list">
      {items.map((ep) => {
        const thumb = ep.ImageTags?.Primary ? client.imageUrl(ep.Id, 'Primary', { maxWidth: 480, tag: ep.ImageTags.Primary }) : null;
        const pct = ep.UserData?.PlayedPercentage || 0;
        return (
          <div key={ep.Id} className="episode">
            <button className="episode-thumb" onClick={() => navigate(`/play/${ep.Id}`)} aria-label={`${t('play')} ${ep.Name}`}>
              <Img src={thumb} alt={ep.Name} fallback={<Icon name="tv" size={28} />} />
              <span className="episode-play">
                <Icon name="play" size={22} />
              </span>
              {pct > 0 && pct < 100 && (
                <div className="card-progress">
                  <div style={{ width: `${pct}%` }} />
                </div>
              )}
              {ep.UserData?.Played && (
                <span className="badge badge-played">
                  <Icon name="check" size={14} />
                </span>
              )}
            </button>
            <Link to={`/item/${ep.Id}`} className="episode-text">
              <div className="episode-title">
                <span className="ep-num">{ep.IndexNumber !== undefined ? `${ep.IndexNumber}. ` : ''}</span>
                {ep.Name}
              </div>
              <div className="muted small">
                {[ep.RunTimeTicks ? formatRuntime(ep.RunTimeTicks) : '', ep.PremiereDate ? new Date(ep.PremiereDate).toLocaleDateString() : '']
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {ep.Overview && <p className="episode-overview">{ep.Overview}</p>}
            </Link>
          </div>
        );
      })}
    </div>
  );
}
