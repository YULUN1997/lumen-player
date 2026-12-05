import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { BaseItem } from '../api/types';
import { Card, Img, Row } from '../components/Cards';
import { CenterSpinner, Empty, ErrorState, Spinner } from '../components/Common';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/Layout';
import { useAsync, useClient } from '../lib/context';
import { t } from '../lib/i18n';

// ---------------- 人物 ----------------

export function PersonPage() {
  const { id = '' } = useParams();
  const client = useClient();
  const person = useAsync(() => client.getItem(id), [client, id]);
  const works = useAsync(
    () =>
      client.getItems({
        PersonIds: id,
        Recursive: true,
        IncludeItemTypes: 'Movie,Series',
        SortBy: 'PremiereDate,SortName',
        SortOrder: 'Descending',
        Limit: 200,
      }),
    [client, id],
  );
  if (person.error) return <ErrorState onRetry={person.reload} />;
  if (!person.data) return <CenterSpinner />;
  const p = person.data;
  const img = p.ImageTags?.Primary ? client.imageUrl(p.Id, 'Primary', { maxWidth: 400, tag: p.ImageTags.Primary }) : null;
  return (
    <div className="page person">
      <PageHeader back />
      <div className="person-head">
        <Img className="person-photo" src={img} alt={p.Name} fallback={<Icon name="user" size={48} />} />
        <div>
          <h1>{p.Name}</h1>
          {p.PremiereDate && <div className="muted">{new Date(p.PremiereDate).toLocaleDateString()}</div>}
          {p.Overview && <p className="person-bio">{p.Overview}</p>}
        </div>
      </div>
      <h2 className="section-title">{t('filmography')}</h2>
      {works.loading && !works.data ? (
        <CenterSpinner />
      ) : works.data?.Items.length ? (
        <div className="grid grid-portrait">
          {works.data.Items.map((it) => (
            <Card key={it.Id} item={it} />
          ))}
        </div>
      ) : (
        <Empty />
      )}
    </div>
  );
}

// ---------------- 搜索 ----------------

export function SearchPage() {
  const client = useClient();
  const [params, setParams] = useSearchParams();
  const [term, setTerm] = useState(params.get('q') || '');
  const [results, setResults] = useState<{ items: BaseItem[]; people: BaseItem[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!term) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const q = term.trim();
    setParams(q ? { q } : {}, { replace: true });
    if (!q) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const [items, people] = await Promise.all([
          client.search(q, ctrl.signal),
          client.searchPeople(q, ctrl.signal).catch(() => ({ Items: [] as BaseItem[], TotalRecordCount: 0 })),
        ]);
        setResults({ items: items.Items, people: people.Items });
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setResults({ items: [], people: [] });
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, client]);

  const movies = results?.items.filter((i) => i.Type === 'Movie') || [];
  const series = results?.items.filter((i) => i.Type === 'Series') || [];
  const episodes = results?.items.filter((i) => i.Type === 'Episode') || [];
  const others = results?.items.filter((i) => !['Movie', 'Series', 'Episode'].includes(i.Type)) || [];
  const empty = results && !results.items.length && !results.people.length;

  return (
    <div className="page search">
      <div className="search-bar">
        <Icon name="search" size={20} />
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          placeholder={t('searchPlaceholder')}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {loading && <Spinner size={18} />}
        {term && !loading && (
          <button className="icon-btn" onClick={() => setTerm('')} aria-label={t('close')}>
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      {!results && !loading && <Empty text={t('searchHint')} />}
      {empty && <Empty text={t('noResults')} />}
      <Row title={t('movies')} items={movies} />
      <Row title={t('series')} items={series} />
      <Row title={t('episodes')} items={episodes} shape="landscape" />
      <Row title={t('others')} items={others} />
      <Row title={t('people')} items={results?.people || []} />
    </div>
  );
}

// ---------------- 收藏 ----------------

export function FavoritesPage() {
  const client = useClient();
  const favs = useAsync(
    () =>
      client.getItems({
        Filters: 'IsFavorite',
        Recursive: true,
        IncludeItemTypes: 'Movie,Series,Episode,BoxSet,Video,MusicVideo,Person',
        SortBy: 'SortName',
        Limit: 500,
      }),
    [client],
  );
  if (favs.error) return <ErrorState onRetry={favs.reload} />;
  if (!favs.data) return <CenterSpinner />;
  const items = favs.data.Items;
  const by = (types: string[]) => items.filter((i) => types.includes(i.Type));
  return (
    <div className="page">
      <PageHeader title={t('favorites')} />
      {!items.length && <Empty />}
      <Row title={t('movies')} items={by(['Movie'])} />
      <Row title={t('series')} items={by(['Series'])} />
      <Row title={t('episodes')} items={by(['Episode'])} shape="landscape" />
      <Row title={t('collections')} items={by(['BoxSet'])} />
      <Row title={t('others')} items={by(['Video', 'MusicVideo'])} shape="landscape" />
      <Row title={t('people')} items={by(['Person'])} />
    </div>
  );
}
