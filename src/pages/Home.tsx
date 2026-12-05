import { Link, useNavigate } from 'react-router-dom';
import type { BaseItem } from '../api/types';
import { Card, Img, Row, RowSkeleton } from '../components/Cards';
import { ErrorState } from '../components/Common';
import { Icon } from '../components/Icon';
import { isVideoLibrary } from '../components/Layout';
import { useAsync, useClient } from '../lib/context';
import { formatRuntime, formatYearRange } from '../lib/format';
import { t } from '../lib/i18n';

export default function Home() {
  const client = useClient();
  const views = useAsync(() => client.getViews(), [client]);
  const resume = useAsync(() => client.getResume(), [client]);
  const nextUp = useAsync(() => client.getNextUp(), [client]);

  const libs = (views.data?.Items || []).filter((v) => isVideoLibrary(v.CollectionType));

  if (views.error) return <ErrorState onRetry={views.reload} />;

  return (
    <div className="page home">
      <Hero libs={libs} />
      {resume.loading && !resume.data ? <RowSkeleton shape="landscape" /> : <Row title={t('continueWatching')} items={resume.data?.Items || []} shape="landscape" />}
      <Row title={t('nextUp')} items={nextUp.data?.Items || []} shape="landscape" />
      {libs.length > 0 && (
        <section className="row">
          <div className="row-head">
            <h2>{t('myMedia')}</h2>
          </div>
          <div className="row-scroll row-landscape">
            {libs.map((l) => (
              <Card key={l.Id} item={l} shape="landscape" />
            ))}
          </div>
        </section>
      )}
      {views.loading && !views.data && (
        <>
          <RowSkeleton />
          <RowSkeleton />
        </>
      )}
      {libs
        .filter((l) => l.CollectionType !== 'boxsets')
        .map((l) => (
          <LatestRow key={l.Id} lib={l} />
        ))}
    </div>
  );
}

function LatestRow({ lib }: { lib: BaseItem }) {
  const client = useClient();
  const latest = useAsync(() => client.getLatest(lib.Id), [client, lib.Id]);
  if (latest.loading && !latest.data) return <RowSkeleton />;
  const shape = lib.CollectionType === 'homevideos' ? 'landscape' : 'portrait';
  return <Row title={t('latestIn', lib.Name)} items={latest.data || []} shape={shape} link={`/library/${lib.Id}`} />;
}

/** 首页顶部大图：随机挑选一部有背景图的电影或剧集 */
function Hero({ libs }: { libs: BaseItem[] }) {
  const client = useClient();
  const navigate = useNavigate();
  const featured = useAsync(async () => {
    if (!libs.length) return null;
    const r = await client.getItems({
      IncludeItemTypes: 'Movie,Series',
      Recursive: true,
      SortBy: 'Random',
      Limit: 1,
      ImageTypes: 'Backdrop',
      Filters: 'IsUnplayed',
      EnableImageTypes: 'Primary,Backdrop,Logo,Thumb',
      Fields: 'Overview,Genres,ProductionYear,RunTimeTicks,OfficialRating,CommunityRating',
    });
    return r.Items[0] || null;
  }, [client, libs.length]);

  const item = featured.data;
  if (!item) return <div className="hero hero-empty" />;
  const backdrop = item.BackdropImageTags?.length
    ? client.imageUrl(item.Id, 'Backdrop', { maxWidth: 1920, tag: item.BackdropImageTags[0], index: 0 })
    : null;
  const logo = item.ImageTags?.Logo ? client.imageUrl(item.Id, 'Logo', { maxWidth: 600, tag: item.ImageTags.Logo }) : null;

  return (
    <section className="hero">
      <Img className="hero-bg" src={backdrop} alt="" fallback={<span />} />
      <div className="hero-shade" />
      <div className="hero-content">
        {logo ? <img className="hero-logo" src={logo} alt={item.Name} /> : <h1 className="hero-title">{item.Name}</h1>}
        <div className="meta-line">
          {[formatYearRange(item), item.OfficialRating, item.RunTimeTicks ? formatRuntime(item.RunTimeTicks) : '', item.Genres?.slice(0, 3).join(' / ')]
            .filter(Boolean)
            .map((s, i) => (
              <span key={i}>{s}</span>
            ))}
          {item.CommunityRating ? <span className="rating">★ {item.CommunityRating.toFixed(1)}</span> : null}
        </div>
        {item.Overview && <p className="hero-overview">{item.Overview}</p>}
        <div className="hero-actions">
          {item.Type === 'Movie' && (
            <button className="btn btn-primary" onClick={() => navigate(`/play/${item.Id}`)}>
              <Icon name="play" size={20} /> {t('play')}
            </button>
          )}
          <Link className="btn btn-secondary" to={`/item/${item.Id}`}>
            <Icon name="info" size={20} /> {t('more')}
          </Link>
        </div>
      </div>
    </section>
  );
}
