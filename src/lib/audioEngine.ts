import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import { fetchDriveTokens } from './supabase';
import { getMegaTrackBlob } from './megaSync';
import type { Track } from '../types';

const NATIVE_EXTS = /\.(mp3|m4a|aac|ogg|opus|wav|flac|webm)$/i;
const FFMPEG_BASE = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm';

export interface AudioEngineState {
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  currentTrack: Track | null;
}

class HarmonyAudioEngine {
  audio: HTMLAudioElement;
  ffmpeg: FFmpeg | null = null;
  ffmpegLoading: Promise<FFmpeg> | null = null;
  objectUrl: string | null = null;
  currentTrack: Track | null = null;
  isBuffering = false;
  listeners = new Set<(state: AudioEngineState) => void>();

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';

    const events = [
      'play',
      'pause',
      'ended',
      'timeupdate',
      'loadedmetadata',
      'error',
      'waiting',
      'canplay',
    ] as const;

    events.forEach((evt) => {
      this.audio.addEventListener(evt, () => {
        if (evt === 'waiting') this.isBuffering = true;
        if (evt === 'canplay' || evt === 'play' || evt === 'error' || evt === 'pause') {
          this.isBuffering = false;
        }
        this.emit();
      });
    });
  }

  subscribe(fn: (state: AudioEngineState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit(): void {
    const state = this.getState();
    for (const fn of this.listeners) fn(state);
  }

  getState(): AudioEngineState {
    return {
      isPlaying: !this.audio.paused,
      isBuffering: this.isBuffering,
      currentTime: this.audio.currentTime || 0,
      duration:
        Number.isFinite(this.audio.duration) && this.audio.duration > 0
          ? this.audio.duration
          : this.currentTrack?.duration_sec || 0,
      volume: this.audio.volume,
      currentTrack: this.currentTrack,
    };
  }

  async ensureSwReady(): Promise<void> {
    if (!('serviceWorker' in navigator)) return;
    try {
      await navigator.serviceWorker.ready;
    } catch {
      // Ignore if SW registration is unsupported in current context
    }
  }

  async loadFFmpeg(): Promise<FFmpeg> {
    if (this.ffmpeg) return this.ffmpeg;
    if (this.ffmpegLoading) return this.ffmpegLoading;

    this.ffmpegLoading = (async () => {
      const ff = new FFmpeg();
      await ff.load({
        coreURL: await toBlobURL(`${FFMPEG_BASE}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${FFMPEG_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
      });
      this.ffmpeg = ff;
      return ff;
    })();
    return this.ffmpegLoading;
  }

  async transcodeBytesViaWasm(bytes: Uint8Array, fileName: string): Promise<Blob> {
    const ff = await this.loadFFmpeg();
    const ext = fileName.split('.').pop() || 'bin';
    const inName = `input.${ext}`;
    const outName = 'output.wav';

    await ff.writeFile(inName, bytes);
    await ff.exec(['-i', inName, '-vn', '-acodec', 'pcm_s16le', '-ar', '44100', outName]);
    const outData = await ff.readFile(outName);
    await ff.deleteFile(inName);
    await ff.deleteFile(outName);

    const uint8 = outData instanceof Uint8Array ? outData : new TextEncoder().encode(outData);
    return new Blob([uint8.slice().buffer], { type: 'audio/wav' });
  }

  async transcodeDriveViaWasm(
    fileId: string,
    fileName: string,
    token: string
  ): Promise<Blob> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Failed to fetch audio from Google Drive');
    const bytes = new Uint8Array(await res.arrayBuffer());
    return this.transcodeBytesViaWasm(bytes, fileName);
  }

  async loadAndPlay(
    track: Track,
    seekSeconds = 0,
    autoPlay = true,
    onStatus: ((msg: string | null) => void) | null = null
  ): Promise<void> {
    this.currentTrack = track;
    this.isBuffering = true;
    this.emit();

    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }

    const isNative =
      NATIVE_EXTS.test(track.file_name) ||
      Boolean(track.mime_type && this.audio.canPlayType(track.mime_type) !== '');

    try {
      if (track.source === 'local' && track.localBlob) {
        if (isNative) {
          this.objectUrl = URL.createObjectURL(track.localBlob);
          this.audio.src = this.objectUrl;
        } else {
          onStatus?.('Decoding audio format via WebAssembly...');
          const bytes = new Uint8Array(await track.localBlob.arrayBuffer());
          const wavBlob = await this.transcodeBytesViaWasm(bytes, track.file_name);
          this.objectUrl = URL.createObjectURL(wavBlob);
          this.audio.src = this.objectUrl;
          onStatus?.(null);
        }
      } else if (track.provider === 'mega' || track.source === 'mega') {
        onStatus?.('Downloading track from MEGA...');
        const blob = await getMegaTrackBlob(track, onStatus || undefined);
        if (isNative) {
          this.objectUrl = URL.createObjectURL(blob);
          this.audio.src = this.objectUrl;
        } else {
          onStatus?.('Decoding audio format via WebAssembly...');
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const wavBlob = await this.transcodeBytesViaWasm(bytes, track.file_name);
          this.objectUrl = URL.createObjectURL(wavBlob);
          this.audio.src = this.objectUrl;
          onStatus?.(null);
        }
      } else {
        await this.ensureSwReady();
        const tokens = await fetchDriveTokens(track.drive_account_id);
        const token = tokens[track.drive_account_id];
        if (!token) throw new Error('Could not authorize Google Drive token');

        if (isNative && navigator.serviceWorker?.controller) {
          const base = import.meta.env.BASE_URL || '/';
          this.audio.src = `${base}drive-stream/${track.drive_account_id}/${track.drive_file_id}`;
        } else if (isNative) {
          onStatus?.('Buffering track from Google Drive...');
          const res = await fetch(
            `https://www.googleapis.com/drive/v3/files/${track.drive_file_id}?alt=media`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          if (!res.ok) throw new Error(`Drive stream error (${res.status})`);
          const blob = await res.blob();
          this.objectUrl = URL.createObjectURL(blob);
          this.audio.src = this.objectUrl;
          onStatus?.(null);
        } else {
          onStatus?.('Decoding exotic audio format...');
          const wavBlob = await this.transcodeDriveViaWasm(
            track.drive_file_id,
            track.file_name,
            token
          );
          this.objectUrl = URL.createObjectURL(wavBlob);
          this.audio.src = this.objectUrl;
          onStatus?.(null);
        }
      }

      if (seekSeconds > 0) {
        await new Promise<void>((resolve) => {
          const onMeta = () => {
            this.audio.currentTime = seekSeconds;
            this.audio.removeEventListener('loadedmetadata', onMeta);
            resolve();
          };
          this.audio.addEventListener('loadedmetadata', onMeta);
        });
      }

      if (autoPlay) await this.audio.play();
      this.updateMediaSession(track);
    } finally {
      this.isBuffering = false;
      this.emit();
    }
  }

  updateMediaSession(track: Track | null): void {
    if (!('mediaSession' in navigator) || !track) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || track.file_name,
      artist: track.artist || 'Unknown Artist',
      album: track.collection || track.album || 'Harmony',
      artwork: track.cover_data_url
        ? [{ src: track.cover_data_url, sizes: '128x128', type: 'image/jpeg' }]
        : [],
    });
  }

  play(): Promise<void> {
    return this.audio.play();
  }

  pause(): void {
    this.audio.pause();
  }

  seek(sec: number): void {
    this.audio.currentTime = sec;
    this.emit();
  }

  setVolume(vol: number): void {
    this.audio.volume = Math.max(0, Math.min(1, vol));
    this.emit();
  }
}

export const audioEngine = new HarmonyAudioEngine();
