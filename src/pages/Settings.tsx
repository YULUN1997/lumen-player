import { useState, type ReactNode } from 'react';
import { APP_VERSION } from '../api/emby';
import { Img } from '../components/Cards';
import { OptionList, Sheet } from '../components/Common';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/Layout';
import { detectCapabilities } from '../player/deviceProfile';
import { useApp, useClient } from '../lib/context';
import { t } from '../lib/i18n';
import { isIOS, isStandalone } from '../lib/platform';
import type { Settings } from '../lib/storage';

const bitrates = [0, 120_000_000, 80_000_000, 40_000_000, 20_000_000, 10_000_000, 8_000_000, 4_000_000, 2_000_000, 1_000_000];

function bitrateLabel(b: number) {
  if (!b) return t('qualityOriginal');
  const m = b / 1_000_000;
  const hint = m >= 40 ? ' · 4K' : m >= 10 ? ' · 1080p' : m >= 4 ? ' · 720p' : ' · 480p';
  return `${m} Mbps${hint}`;
}

type SheetKind = null | 'bitrate' | 'size' | 'bg' | 'lang' | 'seek';

export default function SettingsPage() {
  const { session, settings, updateSettings, signOut } = useApp();
  const client = useClient();
  const [sheet, setSheet] = useState<SheetKind>(null);
  const caps = detectCapabilities();

  const sizeLabels: Record<Settings['subtitleSize'], string> = { s: t('sizeS'), m: t('sizeM'), l: t('sizeL'), xl: t('sizeXL') };
  const bgLabels: Record<Settings['subtitleBackground'], string> = { none: t('bgNone'), shadow: t('bgShadow'), box: t('bgBox') };
  const langLabels: Record<Settings['language'], string> = { auto: t('langAuto'), zh: '简体中文', en: 'English' };

  const capList: [string, boolean][] = [
    ['H.264', caps.h264],
    ['HEVC / H.265', caps.hevc],
    ['AV1', caps.av1],
    ['HDR', caps.hdr],
    ['AAC', caps.aac],
    ['AC3 / Dolby Digital', caps.ac3],
    ['EAC3 / Dolby Digital+', caps.eac3],
    ['FLAC', caps.flac],
    ['HLS', caps.nativeHls || caps.mseHls],
  ];

  return (
    <div className="page settings">
      <PageHeader title={t('settings')} />

      <Group title={t('account')}>
        <div className="setting-row account-row">
          <Img
            className="avatar avatar-md"
            src={session?.userImageTag ? client.userImageUrl(session.userId, session.userImageTag) : null}
            alt=""
            fallback={<span>{session?.userName.slice(0, 1).toUpperCase()}</span>}
          />
          <div className="grow">
            <strong>{session?.userName}</strong>
            <div className="muted small ellipsis">
              {session?.serverName} · {session?.serverUrl}
            </div>
          </div>
        </div>
        <button className="setting-row danger" onClick={() => signOut()}>
          <Icon name="logout" size={20} />
          <span className="grow">{t('signOut')}</span>
        </button>
      </Group>

      <Group title={t('playback')}>
        <Choice label={t('maxQuality')} value={bitrateLabel(settings.maxBitrate)} onClick={() => setSheet('bitrate')} />
        <Toggle label={t('autoPlayNext')} value={settings.autoPlayNext} onChange={(v) => updateSettings({ autoPlayNext: v })} />
        <Toggle label={t('skipIntroButton')} value={settings.showSkipIntro} onChange={(v) => updateSettings({ showSkipIntro: v })} />
        <Choice label={t('seekStep')} value={t('seconds', settings.seekStep)} onClick={() => setSheet('seek')} />
        <Toggle
          label={t('allowHevc')}
          desc={t('allowHevcDesc')}
          value={settings.allowHevc}
          onChange={(v) => updateSettings({ allowHevc: v })}
          disabled={!caps.hevc}
        />
        <Toggle
          label={t('allowDolby')}
          value={settings.allowDolbyAudio}
          onChange={(v) => updateSettings({ allowDolbyAudio: v })}
          disabled={!caps.ac3 && !caps.eac3}
        />
        <Toggle
          label={t('localRemux')}
          desc={t('localRemuxDesc')}
          value={settings.localRemux}
          onChange={(v) => updateSettings({ localRemux: v })}
        />
      </Group>

      <Group title={t('subtitleAppearance')}>
        <Choice label={t('subtitleSize')} value={sizeLabels[settings.subtitleSize]} onClick={() => setSheet('size')} />
        <Choice label={t('subtitleBg')} value={bgLabels[settings.subtitleBackground]} onClick={() => setSheet('bg')} />
        <div className={`subtitle-preview sub-size-${settings.subtitleSize} sub-bg-${settings.subtitleBackground}`}>
          <span className="subtitle-cue">字幕预览 Subtitle preview</span>
        </div>
      </Group>

      <Group title={t('interface')}>
        <Choice label={t('language')} value={langLabels[settings.language]} onClick={() => setSheet('lang')} />
      </Group>

      {!isStandalone() && (
        <Group title={t('installTip')}>
          <p className="setting-note">{isIOS ? t('installTipIOS') : t('installTipMac')}</p>
        </Group>
      )}

      <Group title={t('deviceCaps')}>
        <div className="caps">
          {capList.map(([name, ok]) => (
            <span key={name} className={`cap ${ok ? 'ok' : 'no'}`}>
              <Icon name={ok ? 'check' : 'close'} size={14} /> {name}
            </span>
          ))}
        </div>
      </Group>

      <Group title={t('about')}>
        <div className="setting-row">
          <span className="grow">Lumen</span>
          <span className="muted">v{APP_VERSION}</span>
        </div>
        <div className="setting-row">
          <span className="grow muted small">{t('ffmpegNotice')}</span>
        </div>
      </Group>

      <Sheet open={sheet === 'bitrate'} title={t('maxQuality')} onClose={() => setSheet(null)}>
        <OptionList
          options={bitrates.map((b) => ({ value: b, label: bitrateLabel(b) }))}
          value={settings.maxBitrate}
          onChange={(v) => {
            updateSettings({ maxBitrate: v });
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'seek'} title={t('seekStep')} onClose={() => setSheet(null)}>
        <OptionList
          options={[5, 10, 15, 30].map((s) => ({ value: s, label: t('seconds', s) }))}
          value={settings.seekStep}
          onChange={(v) => {
            updateSettings({ seekStep: v });
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'size'} title={t('subtitleSize')} onClose={() => setSheet(null)}>
        <OptionList
          options={(Object.keys(sizeLabels) as Settings['subtitleSize'][]).map((k) => ({ value: k, label: sizeLabels[k] }))}
          value={settings.subtitleSize}
          onChange={(v) => {
            updateSettings({ subtitleSize: v });
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'bg'} title={t('subtitleBg')} onClose={() => setSheet(null)}>
        <OptionList
          options={(Object.keys(bgLabels) as Settings['subtitleBackground'][]).map((k) => ({ value: k, label: bgLabels[k] }))}
          value={settings.subtitleBackground}
          onChange={(v) => {
            updateSettings({ subtitleBackground: v });
            setSheet(null);
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'lang'} title={t('language')} onClose={() => setSheet(null)}>
        <OptionList
          options={(Object.keys(langLabels) as Settings['language'][]).map((k) => ({ value: k, label: langLabels[k] }))}
          value={settings.language}
          onChange={(v) => {
            updateSettings({ language: v });
            setSheet(null);
          }}
        />
      </Sheet>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting-group">
      <h2>{title}</h2>
      <div className="setting-card">{children}</div>
    </section>
  );
}

function Choice({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return (
    <button className="setting-row" onClick={onClick}>
      <span className="grow">{label}</span>
      <span className="muted">{value}</span>
      <Icon name="chevronRight" size={18} className="muted" />
    </button>
  );
}

function Toggle({
  label,
  desc,
  value,
  onChange,
  disabled,
}: {
  label: string;
  desc?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className={`setting-row ${disabled ? 'disabled' : ''}`}>
      <span className="grow">
        {label}
        {desc && <small className="setting-desc">{desc}</small>}
      </span>
      <input
        type="checkbox"
        className="switch"
        checked={value && !disabled}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
