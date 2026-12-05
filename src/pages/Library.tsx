import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { BaseItem } from '../api/types';
import type { Query } from '../api/emby';
import { Card, type CardShape } from '../components/Cards';
import { CenterSpinner, Empty, ErrorState, OptionList, Sheet, Spinner, useInView } from '../components/Common';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/Layout';
import { useAsync, useClient } from '../lib/context';
import { t, type I18nKey } from '../lib/i18n';

const PAGE = 60;

type SortKey = 'SortName' | 'DateCreated' | 'PremiereDate' | 'CommunityRating' | 'Runtime' | 'Random';
type FilterKey = 'all' | 'IsUnplayed' | 'IsPlayed' | 'IsFavorite';

const sortOptions: { value: SortKey; label: I18nKey }[] = [
  { value: 'SortName', label: 'sortName' },
  { value: 'DateCreated', label: 'sortDateAdded' },
  { value: 'PremiereDate', label: 'sortPremiere' },
  { value: 'CommunityRating', label: 'sortRating' },
  { value: 'Runtime', label: 'sortRuntime' },
  { value: 'Random', label: 'sortRandom' },
];
const filterOptions: { value: FilterKey; label: I18nKey }[] = [
  { value: 'all', label: 'filterAll' },
  { value: 'IsUnplayed', label: 'filterUnplayed' },
  { value: 'IsPlayed', label: 'filterPlayed' },
  { value: 'IsFavorite', label: 'filterFavorite' },
];

/** 会话内缓存，返回列表页时不重新加载、并能恢复滚动位置 */
const listCache = new Map<string, { items: BaseItem[]; total: number }>();
const prefsKey = (id: string) => `lumen.lib.${id}`;

export default function LibraryPage() {
  const { id = '' } = useParams();
  const client = useClient();
  const view = useAsync(() => client.getItem(id), [client, id]);
  if (view.error) return <ErrorState onRetry={view.reload} />;
  if (!view.data) return <CenterSpinner />;
  return <LibraryGrid parent={view.data} />;
}

export function libraryQuery(parent: BaseItem): { query: Query; shape: CardShape } {
  switch (parent.CollectionType) {
    case 'movies':
      return { query: { ParentId: parent.Id, IncludeItemTypes: 'Movie', Recursive: true }, shape: 'portrait' };
    case 'tvshows':
      return { query: { ParentId: parent.Id, IncludeItemTypes: 'Series', Recursive: true }, shape: 'portrait' };
    case 'boxsets':
      return { query: { ParentId: parent.Id, IncludeItemTypes: 'BoxSet', Recursive: true }, shape: 'portrait' };
    case 'musicvideos':
      return { query: { ParentId: parent.Id, IncludeItemTypes: 'MusicVideo', Recursive: true }, shape: 'landscape' };
    case 'homevideos':
      return { query: { ParentId: parent.Id }, shape: 'landscape' };
    default:
      return { query: { ParentId: parent.Id }, shape: 'portrait' };
  }
}

export function LibraryGrid({ parent, showHeader = true }: { parent: BaseItem; showHeader?: boolean }) {
  const client = useClient();
  const { query: baseQuery, shape } = libraryQuery(parent);
  const saved = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(prefsKey(parent.Id)) || 'null') as { sort: SortKey; asc: boolean; filter: FilterKey } | null;
    } catch {
      return null;
    }
  })();
  const [sort, setSort] = useState<SortKey>(saved?.sort || (parent.CollectionType ? 'SortName' : 'SortName'));
  const [asc, setAsc] = useState(saved?.asc ?? true);
  const [filter, setFilter] = useState<FilterKey>(saved?.filter || 'all');
  const [sheet, setSheet] = useState(false);

  const cacheKey = JSON.stringify([parent.Id, sort, asc, filter]);
  const initial = listCache.get(cacheKey);
  const [items, setItems] = useState<BaseItem[]>(initial?.items || []);
  const [total, setTotal] = useState(initial?.total ?? -1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const reqId = useRef(0);

  useEffect(() => {
    sessionStorage.setItem(prefsKey(parent.Id), JSON.stringify({ sort, asc, filter }));
  }, [parent.Id, sort, asc, filter]);

  const load = useCallback(
    async (start: number) => {
      const my = ++reqId.current;
      setLoading(true);
      setError(false);
      try {
        const sortBy = sort === 'SortName' ? 'SortName' : sort === 'Random' ? 'Random' : `${sort},SortName`;
        const r = await client.getItems({
          ...baseQuery,
          SortBy: sortBy,
          SortOrder: asc ? 'Ascending' : 'Descending',
          Filters: filter === 'all' ? undefined : filter,
          StartIndex: start,
          Limit: PAGE,
        });
        if (my !== reqId.current) return;
        setItems((prev) => {
          const next = start === 0 ? r.Items : [...prev, ...r.Items];
          listCache.set(cacheKey, { items: next, total: r.TotalRecordCount });
          return next;
        });
        setTotal(r.TotalRecordCount);
      } catch {
        if (my === reqId.current) setError(true);
      } finally {
        if (my === reqId.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, cacheKey],
  );

  useEffect(() => {
    const c = listCache.get(cacheKey);
    if (c) {
      setItems(c.items);
      setTotal(c.total);
    } else {
      setItems([]);
      setTotal(-1);
      load(0);
    }
  }, [cacheKey, load]);

  const hasMore = total < 0 || items.length < total;
  const sentinel = useInView(() => {
    if (!loading && hasMore && !error && items.length) load(items.length);
  }, hasMore && !loading);

  const sortLabel = t(sortOptions.find((s) => s.value === sort)!.label);

  return (
    <div className="page library">
      {showHeader && (
        <PageHeader
          title={parent.Name}
          back
          right={
            <button className="chip" onClick={() => setSheet(true)}>
              <Icon name="sort" size={16} /> {sortLabel}
              {filter !== 'all' && ` · ${t(filterOptions.find((f) => f.value === filter)!.label)}`}
            </button>
          }
        />
      )}
      {total >= 0 && <div className="count muted">{t('itemsCount', total)}</div>}
      {error && !items.length ? (
        <ErrorState onRetry={() => load(0)} />
      ) : total === 0 ? (
        <Empty />
      ) : (
        <div className={`grid grid-${shape}`}>
          {items.map((it) => (
            <Card key={it.Id} item={it} shape={shape} />
          ))}
          {total < 0 &&
            Array.from({ length: 18 }).map((_, i) => (
              <div key={`s${i}`} className={`card card-${shape}`}>
                <div className="card-media skeleton" />
              </div>
            ))}
        </div>
      )}
      <div ref={sentinel} className="sentinel">
        {loading && items.length > 0 && <Spinner size={28} />}
        {error && items.length > 0 && (
          <button className="btn btn-secondary" onClick={() => load(items.length)}>
            {t('retry')}
          </button>
        )}
      </div>

      <Sheet open={sheet} title={t('sortBy')} onClose={() => setSheet(false)}>
        <OptionList options={sortOptions.map((o) => ({ value: o.value, label: t(o.label) }))} value={sort} onChange={setSort} />
        <div className="segmented">
          <button className={asc ? 'active' : ''} onClick={() => setAsc(true)}>
            {t('ascending')}
          </button>
          <button className={!asc ? 'active' : ''} onClick={() => setAsc(false)}>
            {t('descending')}
          </button>
        </div>
        <div className="sheet-sub">{t('filter')}</div>
        <div className="chips">
          {filterOptions.map((f) => (
            <button key={f.value} className={`chip ${filter === f.value ? 'active' : ''}`} onClick={() => setFilter(f.value)}>
              {t(f.label)}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}

/** 手机上的“媒体库”标签页 */
export function LibrariesList() {
  const client = useClient();
  const views = useAsync(() => client.getViews(), [client]);
  if (views.error) return <ErrorState onRetry={views.reload} />;
  if (!views.data) return <CenterSpinner />;
  return (
    <div className="page">
      <PageHeader title={t('libraries')} />
      <div className="grid grid-landscape">
        {views.data.Items.map((v) => (
          <Card key={v.Id} item={v} shape="landscape" />
        ))}
      </div>
    </div>
  );
}
