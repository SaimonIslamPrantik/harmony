export type StorageProvider = 'google' | 'mega';

export interface MegaExtraConfig {
  megaType: 'account' | 'folder';
  folderUrl?: string;
  sessionJson?: unknown;
  email?: string;
  rootFolderName?: string;
}

export interface DriveAccount {
  id: string;
  user_id: string;
  provider?: StorageProvider;
  label: string;
  google_email: string;
  root_folder_id: string;
  storage_used_bytes: number;
  storage_limit_bytes: number;
  extra_config?: MegaExtraConfig;
  created_at?: string;
}

export interface Track {
  id: string;
  user_id: string;
  drive_account_id: string;
  drive_file_id: string;
  provider?: StorageProvider;
  collection: string;
  subpath: string;
  file_name: string;
  mime_type?: string | null;
  size_bytes: number;
  md5_checksum?: string | null;
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
  cover_data_url?: string | null;
  modified_time?: string | null;
  created_at?: string;
  source?: 'drive' | 'local' | 'mega';
  localBlob?: Blob;
  megaUrl?: string;
}

export interface PlaybackState {
  user_id: string;
  active_device_id: string | null;
  active_device_name: string | null;
  current_track_id: string | null;
  queue_track_ids?: string[];
  position_ms: number;
  is_playing: boolean;
  volume?: number;
  updated_at: string;
}

export interface DevicePresence {
  device_id: string;
  device_name: string;
  online_at: string;
}
