// Emby API 中本应用用到的数据结构（只声明用到的字段）

export interface PublicSystemInfo {
  ServerName: string;
  Version: string;
  Id: string;
  LocalAddress?: string;
  WanAddress?: string;
}

export interface UserDto {
  Id: string;
  Name: string;
  ServerId?: string;
  PrimaryImageTag?: string;
  HasPassword?: boolean;
  HasConfiguredPassword?: boolean;
  Policy?: { IsAdministrator?: boolean };
  Configuration?: {
    AudioLanguagePreference?: string;
    SubtitleLanguagePreference?: string;
    PlayDefaultAudioTrack?: boolean;
  };
}

export interface AuthResult {
  User: UserDto;
  AccessToken: string;
  ServerId: string;
}

export interface UserData {
  PlaybackPositionTicks?: number;
  PlayCount?: number;
  IsFavorite?: boolean;
  Played?: boolean;
  PlayedPercentage?: number;
  UnplayedItemCount?: number;
}

export interface MediaStream {
  Index: number;
  Type: 'Video' | 'Audio' | 'Subtitle' | 'EmbeddedImage' | 'Data' | string;
  Codec?: string;
  Language?: string;
  DisplayTitle?: string;
  Title?: string;
  DisplayLanguage?: string;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsExternal?: boolean;
  IsTextSubtitleStream?: boolean;
  SupportsExternalStream?: boolean;
  DeliveryMethod?: 'Encode' | 'Embed' | 'External' | 'Hls' | 'VideoSideData';
  DeliveryUrl?: string;
  Channels?: number;
  ChannelLayout?: string;
  BitRate?: number;
  Width?: number;
  Height?: number;
  VideoRange?: string;
  ExtendedVideoType?: string;
  Profile?: string;
  RealFrameRate?: number;
}

export interface MediaSource {
  Id: string;
  Name?: string;
  Path?: string;
  Protocol?: string;
  Container?: string;
  Size?: number;
  IsRemote?: boolean;
  Bitrate?: number;
  RunTimeTicks?: number;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  TranscodingUrl?: string;
  TranscodingSubProtocol?: string;
  TranscodingContainer?: string;
  DirectStreamUrl?: string;
  MediaStreams: MediaStream[];
  DefaultAudioStreamIndex?: number;
  DefaultSubtitleStreamIndex?: number;
  RequiresOpening?: boolean;
  LiveStreamId?: string;
}

export interface PlaybackInfoResponse {
  MediaSources: MediaSource[];
  PlaySessionId: string;
  ErrorCode?: string;
}

export interface ChapterInfo {
  StartPositionTicks: number;
  Name?: string;
  MarkerType?: 'Chapter' | 'IntroStart' | 'IntroEnd' | 'CreditsStart' | string;
  ImageTag?: string;
}

export interface Person {
  Id: string;
  Name: string;
  Role?: string;
  Type?: string;
  PrimaryImageTag?: string;
}

export type ItemType =
  | 'Movie'
  | 'Series'
  | 'Season'
  | 'Episode'
  | 'BoxSet'
  | 'Folder'
  | 'CollectionFolder'
  | 'UserView'
  | 'Video'
  | 'MusicVideo'
  | 'Trailer'
  | 'Person'
  | 'Playlist'
  | 'TvChannel'
  | string;

export interface BaseItem {
  Id: string;
  Name: string;
  ServerId?: string;
  Type: ItemType;
  MediaType?: string;
  IsFolder?: boolean;
  CollectionType?: string;
  Overview?: string;
  Taglines?: string[];
  ProductionYear?: number;
  PremiereDate?: string;
  EndDate?: string;
  DateCreated?: string;
  OfficialRating?: string;
  CommunityRating?: number;
  CriticRating?: number;
  RunTimeTicks?: number;
  Genres?: string[];
  Studios?: { Name: string; Id?: string }[];
  People?: Person[];
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  ParentBackdropImageTags?: string[];
  ParentBackdropItemId?: string;
  ParentThumbItemId?: string;
  ParentThumbImageTag?: string;
  ParentLogoItemId?: string;
  ParentLogoImageTag?: string;
  SeriesPrimaryImageTag?: string;
  PrimaryImageAspectRatio?: number;
  SeriesId?: string;
  SeriesName?: string;
  SeasonId?: string;
  SeasonName?: string;
  ParentId?: string;
  IndexNumber?: number;
  IndexNumberEnd?: number;
  ParentIndexNumber?: number;
  ChildCount?: number;
  RecursiveItemCount?: number;
  Status?: string;
  UserData?: UserData;
  MediaSources?: MediaSource[];
  MediaStreams?: MediaStream[];
  Chapters?: ChapterInfo[];
  ExternalUrls?: { Name: string; Url: string }[];
  RemoteTrailers?: { Url: string; Name?: string }[];
  LocalTrailerCount?: number;
  Container?: string;
  /** 人物卡片使用：角色名 */
  Role?: string;
  Width?: number;
  Height?: number;
}

export interface ItemsResult<T = BaseItem> {
  Items: T[];
  TotalRecordCount: number;
}
