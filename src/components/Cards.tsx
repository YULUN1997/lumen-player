import { memo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { BaseItem } from '../api/types';
import type { EmbyClient } from '../api/emby';
import { useClient } from '../lib/context';
import { episodeCode, formatYearRange } from '../lib/format';
import { t } from '../lib/i18n';
import { Icon } from './Icon';

export type CardShape = 'portrait' | 'landscape' | 'square';

export function itemLink(item: BaseItem): string {
  if (item.Type === 'Person') return `/person/${item.Id}`;
  if (item.Type === 'CollectionFolder' || item.Type === 'UserView') return `/library/${item.Id}`;
  return `/item/${item.Id}`;
}

/** 选取卡片图片 */
export function cardImage(client: EmbyClient, item: BaseItem, shape: CardShape, width: number): string | null {
  const tags = item.ImageTags || {};
  if (shape === 'landscape') {
    if (item.Type === 'Episode' && tags.Primary) return client.imageUrl(item.Id, 'Primary', { maxWidth: width, tag: tags.Primary });
    if (tags.Thumb) return client.imageUrl(item.Id, 'Thumb', { maxWidth: width, tag: tags.Thumb });
    if (item.ParentThumbItemId && item.ParentThumbImageTag)
      return client.imageUrl(item.ParentThumbItemId, 'Thumb', { maxWidth: width, tag: item.ParentThumbImageTag });
    if (item.BackdropImageTags?.length) return client.imageUrl(item.Id, 'Backdrop', { maxWidth: width, tag: item.BackdropImageTags[0], index: 0 });
    if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length)
      return client.imageUrl(item.ParentBackdropItemId, 'Backdrop', { maxWidth: width, tag: item.ParentBackdropImageTags[0], index: 0 });
    if (tags.Primary) return client.imageUrl(item.Id, 'Primary', { maxWidth: width, tag: tags.Primary });
    return null;
  }
  if (tags.Primary) return client.imageUrl(item.Id, 'Primary', { maxWidth: width, tag: tags.Primary });
  if (item.Type === 'Episode' && item.SeriesId && item.SeriesPrimaryImageTag)
    return client.imageUrl(item.SeriesId, 'Primary', { maxWidth: width, tag: item.SeriesPrimaryImageTag });
  return null;
}

export function Img({ src, alt, className, fallback }: { src: string | null; alt: string; className?: string; fallback?: ReactNode }) {
  const [state, setState] = useState<'loading' | 'ok' | 'err'>(src ? 'loading' : 'err');
  return (
    <div className={`img ${className || ''} ${state}`}>
      {src && state !== 'err' && (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState('ok')}
          onError={() => setState('err')}
        />
      )}
      {state === 'err' && <div className="img-fallback">{fallback ?? <span>{alt}</span>}</div>}
    </div>
  );
}

function cardTitles(item: BaseItem, shape: CardShape): { title: string; sub: string } {
  if (item.Type === 'Episode') {
    if (shape === 'landscape' && item.SeriesName) {
      return { title: item.SeriesName, sub: [episodeCode(item), item.Name].filter(Boolean).join(' · ') };
    }
    return { title: item.Name, sub: episodeCode(item) };
  }
  if (item.Type === 'Season') return { title: item.Name, sub: item.SeriesName || '' };
  if (item.Type === 'Person') return { title: item.Name, sub: item.Role || '' };
  if (item.Type === 'CollectionFolder' || item.Type === 'UserView') return { title: item.Name, sub: '' };
  if (item.Type === 'BoxSet') return { title: item.Name, sub: item.ChildCount ? t('itemsCount', item.ChildCount) : '' };
  return { title: item.Name, sub: formatYearRange(item) };
}

function CardInner({ item, shape = 'portrait', width, hideTitle }: { item: BaseItem; shape?: CardShape; width?: number; hideTitle?: boolean }) {
  const client = useClient();
  const px = (width || (shape === 'landscape' ? 400 : 240)) * Math.min(window.devicePixelRatio || 1, 2);
  const src = cardImage(client, item, shape, px);
  const { title, sub } = cardTitles(item, shape);
  const ud = item.UserData;
  const progress = ud?.PlayedPercentage && ud.PlayedPercentage > 0 && ud.PlayedPercentage < 100 ? ud.PlayedPercentage : 0;
  const unplayed = item.Type === 'Series' || item.Type === 'Season' ? ud?.UnplayedItemCount : undefined;
  const icon = item.Type === 'Person' ? 'user' : item.Type === 'Series' || item.Type === 'Episode' ? 'tv' : item.IsFolder ? 'folder' : 'film';

  return (
    <Link to={itemLink(item)} className={`card card-${shape}`} title={item.Name}>
      <div className="card-media">
        <Img
          src={src}
          alt={item.Name}
          fallback={
            <div className="card-fallback">
              <Icon name={icon} size={28} />
              <span>{item.Name}</span>
            </div>
          }
        />
        {ud?.Played && !unplayed && (
          <span className="badge badge-played" aria-label={t('played')}>
            <Icon name="check" size={14} />
          </span>
        )}
        {!!unplayed && <span className="badge badge-count">{unplayed}</span>}
        {ud?.IsFavorite && (
          <span className="badge badge-fav">
            <Icon name="heartFilled" size={12} />
          </span>
        )}
        {progress > 0 && (
          <div className="card-progress">
            <div style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>
      {!hideTitle && (
        <div className="card-text">
          <div className="card-title">{title}</div>
          {sub && <div className="card-sub">{sub}</div>}
        </div>
      )}
    </Link>
  );
}

export const Card = memo(CardInner);

/** 横向滚动的一行卡片 */
export function Row({
  title,
  items,
  shape = 'portrait',
  link,
}: {
  title: string;
  items: BaseItem[];
  shape?: CardShape;
  link?: string;
}) {
  if (!items.length) return null;
  return (
    <section className="row">
      <div className="row-head">
        <h2>{title}</h2>
        {link && (
          <Link to={link} className="row-more">
            {t('seeAll')} <Icon name="chevronRight" size={16} />
          </Link>
        )}
      </div>
      <div className={`row-scroll row-${shape}`}>
        {items.map((it) => (
          <Card key={it.Id} item={it} shape={shape} />
        ))}
      </div>
    </section>
  );
}

export function RowSkeleton({ shape = 'portrait' }: { shape?: CardShape }) {
  return (
    <section className="row">
      <div className="row-head">
        <div className="skeleton skeleton-title" />
      </div>
      <div className={`row-scroll row-${shape}`}>
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className={`card card-${shape}`}>
            <div className="card-media skeleton" />
          </div>
        ))}
      </div>
    </section>
  );
}
