import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  LogOut,
  MonitorSmartphone,
  Music,
  Pause,
  Play,
  Repeat,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ADMIN_UID, isSupabaseConfigured, supabase } from '../lib/supabase';
import { audioEngine, type AudioEngineState } from '../lib/audioEngine';
import { importLocalFilesToLibrary } from '../lib/driveSync';
import { getLocalTracks } from '../lib/localStore';
import { AlbumArt } from '../components/AlbumArt';
import { PWAInstallButton } from '../components/PWAInstallButton';
import type { DevicePresence, PlaybackState, Track } from '../types';

function generateDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getDeviceInfo(): { id: string; name: string } {
  try {
    let id = localStorage.getItem('harmony_device_id');
    if (!id) {
      id = generateDeviceId();
      localStorage.setItem('harmony_device_id', id);
    }
    let name = localStorage.getItem('harmony_device_name');
    if (!name) {
      const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
      name = isMobile ? 'Mobile Browser' : 'Desktop Browser';
      localStorage.setItem('harmony_device_name', name);
    }
    return { id, name };
  } catch {
    const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
    return {
      id: generateDeviceId(),
      name: isMobile ? 'Mobile Browser' : 'Desktop Browser',
    };
  }
}

interface PlayerPageProps {
  userId: string | null;
  localRevision: number;
  onNavigate: (path: string) => void;
  onLocalLibraryChanged: () => void;
}

export default function PlayerPage({
  userId,
  localRevision,
  onNavigate,
  onLocalLibraryChanged,
}: PlayerPageProps) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(true);
  const [selectedCollection, setSelectedCollection] = useState('ALL');
  const [search, setSearch] = useState('');
  const [playerState, setPlayerState] = useState<AudioEngineState>(audioEngine.getState());
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');

  const [myDevice, setMyDevice] = useState<{ id: string; name: string }>(() => getDeviceInfo());
  const [onlineDevices, setOnlineDevices] = useState<DevicePresence[]>([]);
  const [remoteState, setRemoteState] = useState<PlaybackState | null>(null);
  const [showDevices, setShowDevices] = useState(false);
  const [editingDeviceName, setEditingDeviceName] = useState(false);
  const [deviceNameDraft, setDeviceNameDraft] = useState(myDevice.name);
  const [downloadingIds, setDownloadingIds] = useState<Record<string, boolean>>({});

  const channelRef = useRef<ReturnType<NonNullable<typeof supabase>['channel']> | null>(null);
  const localBroadcastRef = useRef<BroadcastChannel | null>(null);
  const localFolderInputRef = useRef<HTMLInputElement | null>(null);
  const tracksRef = useRef<Track[]>([]);
  tracksRef.current = tracks;

  const isAdmin = !ADMIN_UID || !userId || userId === ADMIN_UID;
  const cloudActive = Boolean(isSupabaseConfigured && supabase && userId);
  const isLocalActive =
    !remoteState?.active_device_id || remoteState.active_device_id === myDevice.id;

  // Load merged tracks (Supabase Drive index + any local browser tracks)
  const loadLibrary = useCallback(async () => {
    setLoadingTracks(true);
    try {
      const localTracks = await getLocalTracks();
      let cloudTracks: Track[] = [];
      if (cloudActive && supabase) {
        const { data } = await supabase
          .from('tracks')
          .select('*')
          .order('title', { ascending: true });
        cloudTracks = (data as Track[]) || [];
      }
      const trackMap = new Map<string, Track>();
      for (const t of localTracks) trackMap.set(t.id, t);
      for (const t of cloudTracks) trackMap.set(t.id, t);
      const combined = Array.from(trackMap.values()).sort((a, b) =>
        (a.title || '').localeCompare(b.title || '')
      );
      setTracks(combined);
    } finally {
      setLoadingTracks(false);
    }
  }, [cloudActive]);

  useEffect(() => {
    loadLibrary();
  }, [loadLibrary, localRevision]);

  useEffect(() => audioEngine.subscribe(setPlayerState), []);

  useEffect(() => {
    return audioEngine.subscribeTrackUpdates((updated) => {
      setTracks((prev) =>
        prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t))
      );
    });
  }, []);

  const collections = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tracks) {
      counts.set(t.collection, (counts.get(t.collection) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [tracks]);

  const filteredTracks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tracks.filter((t) => {
      if (selectedCollection !== 'ALL' && t.collection !== selectedCollection) return false;
      if (!q) return true;
      return (
        t.title?.toLowerCase().includes(q) ||
        t.artist?.toLowerCase().includes(q) ||
        t.album?.toLowerCase().includes(q) ||
        t.file_name?.toLowerCase().includes(q)
      );
    });
  }, [tracks, selectedCollection, search]);

  const filteredRef = useRef<Track[]>([]);
  filteredRef.current = filteredTracks;

  const syncPlaybackToDb = useCallback(
    async (
      trackId: string | null | undefined,
      positionMs: number,
      isPlaying: boolean,
      deviceId = myDevice.id,
      deviceName = myDevice.name
    ) => {
      const payload: PlaybackState = {
        user_id: userId || 'local',
        active_device_id: deviceId,
        active_device_name: deviceName,
        current_track_id: trackId || null,
        position_ms: positionMs,
        is_playing: isPlaying,
        updated_at: new Date().toISOString(),
      };
      setRemoteState(payload);
      if (cloudActive && supabase && userId) {
        await supabase.from('playback_state').upsert(payload, { onConflict: 'user_id' });
      } else {
        localBroadcastRef.current?.postMessage({ type: 'STATE', payload });
      }
    },
    [cloudActive, myDevice.id, myDevice.name, userId]
  );

  const playTrack = useCallback(
    async (track: Track) => {
      if (!isLocalActive && remoteState?.active_device_id) {
        const cmd = {
          targetDeviceId: remoteState.active_device_id,
          action: 'TRANSFER',
          trackId: track.id,
          positionMs: 0,
          isPlaying: true,
        };
        if (cloudActive && channelRef.current) {
          channelRef.current.send({ type: 'broadcast', event: 'CMD', payload: cmd });
        } else {
          localBroadcastRef.current?.postMessage({ type: 'CMD', payload: cmd });
        }
        return;
      }
      try {
        setStatusMsg(null);
        await audioEngine.loadAndPlay(track, 0, true, setStatusMsg);
        await syncPlaybackToDb(track.id, 0, true);
      } catch (e) {
        setStatusMsg(e instanceof Error ? e.message : 'Unable to play track');
      }
    },
    [cloudActive, isLocalActive, remoteState?.active_device_id, syncPlaybackToDb]
  );

  const handleNext = useCallback(
    (forceLocal = false) => {
      if (!forceLocal && !isLocalActive && remoteState?.active_device_id) {
        const cmd = { targetDeviceId: remoteState.active_device_id, action: 'NEXT' };
        if (cloudActive && channelRef.current) {
          channelRef.current.send({ type: 'broadcast', event: 'CMD', payload: cmd });
        } else {
          localBroadcastRef.current?.postMessage({ type: 'CMD', payload: cmd });
        }
        return;
      }
      const list = filteredRef.current.length ? filteredRef.current : tracksRef.current;
      if (!list.length) return;
      const activeId = audioEngine.currentTrack?.id || remoteState?.current_track_id;
      if (repeat === 'one' && audioEngine.currentTrack) {
        audioEngine.seek(0);
        audioEngine.play().catch(() => {});
        return;
      }
      let nextTrack: Track;
      if (shuffle && list.length > 1) {
        const candidates = list.filter((t) => t.id !== activeId);
        nextTrack = candidates[Math.floor(Math.random() * candidates.length)];
      } else {
        const idx = list.findIndex((t) => t.id === activeId);
        nextTrack = list[(idx + 1) % list.length];
      }
      audioEngine
        .loadAndPlay(nextTrack, 0, true, setStatusMsg)
        .then(() => syncPlaybackToDb(nextTrack.id, 0, true))
        .catch((e) => setStatusMsg(e instanceof Error ? e.message : 'Playback error'));
    },
    [cloudActive, isLocalActive, remoteState?.active_device_id, remoteState?.current_track_id, repeat, shuffle, syncPlaybackToDb]
  );

  const handlePrev = useCallback(
    (forceLocal = false) => {
      if (!forceLocal && !isLocalActive && remoteState?.active_device_id) {
        const cmd = { targetDeviceId: remoteState.active_device_id, action: 'PREV' };
        if (cloudActive && channelRef.current) {
          channelRef.current.send({ type: 'broadcast', event: 'CMD', payload: cmd });
        } else {
          localBroadcastRef.current?.postMessage({ type: 'CMD', payload: cmd });
        }
        return;
      }
      if (audioEngine.audio.currentTime > 3) {
        audioEngine.seek(0);
        return;
      }
      const list = filteredRef.current.length ? filteredRef.current : tracksRef.current;
      if (!list.length) return;
      const activeId = audioEngine.currentTrack?.id || remoteState?.current_track_id;
      const idx = list.findIndex((t) => t.id === activeId);
      const prevTrack = list[(idx - 1 + list.length) % list.length];
      audioEngine
        .loadAndPlay(prevTrack, 0, true, setStatusMsg)
        .then(() => syncPlaybackToDb(prevTrack.id, 0, true))
        .catch((e) => setStatusMsg(e instanceof Error ? e.message : 'Playback error'));
    },
    [cloudActive, isLocalActive, remoteState?.active_device_id, remoteState?.current_track_id, syncPlaybackToDb]
  );

  const handleTogglePlay = useCallback(async () => {
    if (!isLocalActive && remoteState?.active_device_id) {
      const cmd = { targetDeviceId: remoteState.active_device_id, action: 'TOGGLE' };
      if (cloudActive && channelRef.current) {
        channelRef.current.send({ type: 'broadcast', event: 'CMD', payload: cmd });
      } else {
        localBroadcastRef.current?.postMessage({ type: 'CMD', payload: cmd });
      }
      return;
    }
    if (!audioEngine.currentTrack && filteredRef.current.length > 0) {
      await playTrack(filteredRef.current[0]);
      return;
    }
    if (!audioEngine.currentTrack) return;

    if (audioEngine.audio.paused) await audioEngine.play();
    else audioEngine.pause();
    await syncPlaybackToDb(
      audioEngine.currentTrack?.id,
      Math.round(audioEngine.audio.currentTime * 1000),
      !audioEngine.audio.paused
    );
  }, [cloudActive, isLocalActive, playTrack, remoteState?.active_device_id, syncPlaybackToDb]);

  // MediaSession lock-screen controls
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', () => handleTogglePlay());
    navigator.mediaSession.setActionHandler('pause', () => handleTogglePlay());
    navigator.mediaSession.setActionHandler('nexttrack', () => handleNext());
    navigator.mediaSession.setActionHandler('previoustrack', () => handlePrev());
  }, [handleNext, handlePrev, handleTogglePlay]);

  // Spacebar play/pause shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      handleTogglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay]);

  // Handle incoming remote command (either Supabase Realtime or local BroadcastChannel)
  const processRemoteCommand = useCallback(
    async (payload: {
      targetDeviceId: string;
      action: string;
      trackId?: string;
      positionMs?: number;
      positionSec?: number;
      isPlaying?: boolean;
    }) => {
      if (payload.targetDeviceId !== myDevice.id) return;

      if (payload.action === 'TRANSFER') {
        const track = tracksRef.current.find((t) => t.id === payload.trackId);
        if (track) {
          await audioEngine.loadAndPlay(
            track,
            (payload.positionMs || 0) / 1000,
            Boolean(payload.isPlaying),
            setStatusMsg
          );
          await syncPlaybackToDb(track.id, payload.positionMs || 0, Boolean(payload.isPlaying));
        }
      } else if (payload.action === 'TOGGLE') {
        if (audioEngine.audio.paused) await audioEngine.play();
        else audioEngine.pause();
        await syncPlaybackToDb(
          audioEngine.currentTrack?.id,
          Math.round(audioEngine.audio.currentTime * 1000),
          !audioEngine.audio.paused
        );
      } else if (payload.action === 'SEEK' && typeof payload.positionSec === 'number') {
        audioEngine.seek(payload.positionSec);
      } else if (payload.action === 'NEXT') {
        handleNext(true);
      } else if (payload.action === 'PREV') {
        handlePrev(true);
      }
    },
    [handleNext, handlePrev, myDevice.id, syncPlaybackToDb]
  );

  // Supabase Realtime Presence + Remote Playback Sync OR Local Tab BroadcastChannel
  useEffect(() => {
    if (cloudActive && supabase && userId) {
      supabase
        .from('playback_state')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle()
        .then(({ data }) => {
          if (data) setRemoteState(data as PlaybackState);
        });

      const channel = supabase.channel(`harmony-connect:${userId}`, {
        config: { presence: { key: myDevice.id } },
      });

      channel
        .on('presence', { event: 'sync' }, () => {
          const state = channel.presenceState<DevicePresence>();
          const list = Object.values(state).flat();
          setOnlineDevices(list);
        })
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'playback_state',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            setRemoteState(payload.new as PlaybackState);
          }
        )
        .on('broadcast', { event: 'CMD' }, ({ payload }) => {
          processRemoteCommand(payload);
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            await channel.track({
              device_id: myDevice.id,
              device_name: myDevice.name,
              online_at: new Date().toISOString(),
            });
          }
        });

      channelRef.current = channel;
      return () => {
        supabase?.removeChannel(channel);
      };
    }

    const selfPresence: DevicePresence = {
      device_id: myDevice.id,
      device_name: myDevice.name,
      online_at: new Date().toISOString(),
    };
    const peers = new Map<string, DevicePresence>([[myDevice.id, selfPresence]]);
    setOnlineDevices(Array.from(peers.values()));

    if (typeof BroadcastChannel === 'undefined') {
      return;
    }

    const bc = new BroadcastChannel('harmony-connect-local');
    localBroadcastRef.current = bc;

    bc.onmessage = (event) => {
      const msg = event.data;
      if (msg?.type === 'HELLO' && msg.device) {
        peers.set(msg.device.device_id, msg.device);
        setOnlineDevices(Array.from(peers.values()));
        bc.postMessage({ type: 'ACK', device: selfPresence });
      } else if (msg?.type === 'ACK' && msg.device) {
        peers.set(msg.device.device_id, msg.device);
        setOnlineDevices(Array.from(peers.values()));
      } else if (msg?.type === 'BYE' && msg.deviceId) {
        peers.delete(msg.deviceId);
        setOnlineDevices(Array.from(peers.values()));
      } else if (msg?.type === 'STATE' && msg.payload) {
        setRemoteState(msg.payload);
      } else if (msg?.type === 'CMD' && msg.payload) {
        processRemoteCommand(msg.payload);
      }
    };

    bc.postMessage({ type: 'HELLO', device: selfPresence });
    const onUnload = () => bc.postMessage({ type: 'BYE', deviceId: myDevice.id });
    window.addEventListener('beforeunload', onUnload);

    return () => {
      bc.postMessage({ type: 'BYE', deviceId: myDevice.id });
      window.removeEventListener('beforeunload', onUnload);
      bc.close();
    };
  }, [cloudActive, myDevice.id, myDevice.name, processRemoteCommand, userId]);

  // Auto-advance on track end & periodic DB sync
  useEffect(() => {
    const audio = audioEngine.audio;
    const onEnded = () => {
      if (isLocalActive) handleNext(true);
    };
    audio.addEventListener('ended', onEnded);

    const timer = setInterval(() => {
      if (isLocalActive && !audio.paused && audioEngine.currentTrack) {
        syncPlaybackToDb(
          audioEngine.currentTrack.id,
          Math.round(audio.currentTime * 1000),
          true
        );
      }
    }, 5000);

    return () => {
      audio.removeEventListener('ended', onEnded);
      clearInterval(timer);
    };
  }, [handleNext, isLocalActive, syncPlaybackToDb]);

  async function transferPlayback(targetDevice: DevicePresence) {
    setShowDevices(false);
    const activeTrackId = audioEngine.currentTrack?.id || remoteState?.current_track_id;
    if (!activeTrackId) {
      await syncPlaybackToDb(null, 0, false, targetDevice.device_id, targetDevice.device_name);
      return;
    }

    const posMs = isLocalActive
      ? Math.round(audioEngine.audio.currentTime * 1000)
      : remoteState?.position_ms || 0;

    if (targetDevice.device_id === myDevice.id) {
      const track = tracks.find((t) => t.id === activeTrackId);
      if (track) {
        await audioEngine.loadAndPlay(track, posMs / 1000, true, setStatusMsg);
        await syncPlaybackToDb(track.id, posMs, true, myDevice.id, myDevice.name);
      }
    } else {
      if (isLocalActive) audioEngine.pause();
      const cmd = {
        targetDeviceId: targetDevice.device_id,
        action: 'TRANSFER',
        trackId: activeTrackId,
        positionMs: posMs,
        isPlaying: true,
      };
      if (cloudActive && channelRef.current) {
        channelRef.current.send({ type: 'broadcast', event: 'CMD', payload: cmd });
      } else {
        localBroadcastRef.current?.postMessage({ type: 'CMD', payload: cmd });
      }
      await syncPlaybackToDb(
        activeTrackId,
        posMs,
        true,
        targetDevice.device_id,
        targetDevice.device_name
      );
    }
  }

  function saveDeviceName() {
    const trimmed = deviceNameDraft.trim();
    if (!trimmed) return;
    localStorage.setItem('harmony_device_name', trimmed);
    setMyDevice((prev) => ({ ...prev, name: trimmed }));
    setEditingDeviceName(false);
  }

  async function handleQuickLocalImport(files: FileList | null) {
    if (!files || files.length === 0) return;
    try {
      await importLocalFilesToLibrary(files, setStatusMsg);
      onLocalLibraryChanged();
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Import failed');
    } finally {
      if (localFolderInputRef.current) localFolderInputRef.current.value = '';
    }
  }

  async function handleDownloadTrack(track: Track) {
    if (downloadingIds[track.id]) return;
    setDownloadingIds((prev) => ({ ...prev, [track.id]: true }));
    try {
      await audioEngine.downloadTrack(track, setStatusMsg);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloadingIds((prev) => {
        const next = { ...prev };
        delete next[track.id];
        return next;
      });
    }
  }

  const displayTrack = isLocalActive
    ? playerState.currentTrack
    : tracks.find((t) => t.id === remoteState?.current_track_id) || playerState.currentTrack;

  const displayPlaying = isLocalActive
    ? playerState.isPlaying
    : Boolean(remoteState?.is_playing);

  const fmtTime = (s: number) => {
    const total = Math.max(0, Math.floor(s || 0));
    const m = Math.floor(total / 60);
    const sec = total % 60;
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  return (
    <div className="h-screen flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar: Merged Collections across all Drives */}
        <aside className="w-64 hidden md:flex flex-col border-r border-zinc-900 bg-zinc-950 p-4 gap-5">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setSelectedCollection('ALL')}
              className="flex items-center gap-2 text-lg font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Music className="w-5 h-5 text-emerald-400" />
              Harmony
            </button>
            {cloudActive && supabase && (
              <button
                type="button"
                onClick={() => supabase?.auth.signOut()}
                title="Sign out"
                aria-label="Sign out"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setSelectedCollection('ALL')}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer ${
                selectedCollection === 'ALL'
                  ? 'bg-zinc-900 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/50'
              }`}
            >
              <span>All Songs</span>
              <span className="text-xs font-mono tabular-nums text-zinc-500">
                {tracks.length}
              </span>
            </button>
          </div>

          <div className="flex-1 flex flex-col min-h-0">
            <p className="text-xs font-medium text-zinc-500 mb-2 px-3">Collections</p>
            <div className="flex-1 overflow-y-auto space-y-0.5 pr-1">
              {collections.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setSelectedCollection(name)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer ${
                    selectedCollection === name
                      ? 'bg-zinc-900 text-emerald-400 font-medium'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/50'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Folder className="w-4 h-4 shrink-0" />
                    <span className="truncate">{name}</span>
                  </span>
                  <span className="text-xs font-mono tabular-nums text-zinc-500 shrink-0">
                    {count}
                  </span>
                </button>
              ))}
              {collections.length === 0 && (
                <p className="px-3 text-xs text-zinc-600">No folders indexed yet</p>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-zinc-900 space-y-2">
            <PWAInstallButton />
            {isAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('/console')}
                className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                Storage Console
              </button>
            )}
          </div>
        </aside>

        {/* Main Library Viewport */}
        <main className="flex-1 flex flex-col overflow-hidden">
          <header className="px-4 sm:px-6 py-3.5 border-b border-zinc-900 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 flex-1 min-w-0">
              <select
                aria-label="Filter collection"
                value={selectedCollection}
                onChange={(e) => setSelectedCollection(e.target.value)}
                className="md:hidden bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 max-w-[150px]"
              >
                <option value="ALL">All ({tracks.length})</option>
                {collections.map(([name, count]) => (
                  <option key={name} value={name}>
                    {name} ({count})
                  </option>
                ))}
              </select>

              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search title, artist, album..."
                  className="w-full bg-zinc-900/90 border border-zinc-800 rounded-lg pl-10 pr-4 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={localFolderInputRef}
                type="file"
                webkitdirectory=""
                multiple
                accept="audio/*"
                onChange={(e) => handleQuickLocalImport(e.target.files)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => localFolderInputRef.current?.click()}
                className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-xs font-medium text-zinc-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Import Folder
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('/console')}
                  className="md:hidden flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                  Console
                </button>
              )}
            </div>
          </header>

          {statusMsg && (
            <div className="bg-zinc-900 border-b border-zinc-800 px-6 py-2 text-xs text-emerald-400">
              {statusMsg}
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
            <div className="flex items-baseline justify-between mb-4">
              <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
                {selectedCollection === 'ALL' ? 'All Music' : selectedCollection}
              </h1>
              <span className="text-xs font-mono tabular-nums text-zinc-500">
                {filteredTracks.length} track{filteredTracks.length === 1 ? '' : 's'}
              </span>
            </div>

            {loadingTracks ? (
              <div className="space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-14 rounded-lg bg-zinc-900/50 border border-zinc-900 animate-pulse"
                  />
                ))}
              </div>
            ) : filteredTracks.length > 0 ? (
              <div className="divide-y divide-zinc-900/80">
                {filteredTracks.map((t) => {
                  const active = displayTrack?.id === t.id;
                  const isDownloading = Boolean(downloadingIds[t.id]);
                  return (
                    <div
                      key={t.id}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg transition-colors ${
                        active
                          ? 'bg-zinc-900 text-emerald-400'
                          : 'hover:bg-zinc-900/60 text-zinc-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => playTrack(t)}
                        className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer py-0.5"
                      >
                        <AlbumArt src={t.cover_data_url} alt={t.title} sizeClass="w-10 h-10" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">{t.title}</p>
                          <p className="text-xs text-zinc-400 truncate">
                            {t.artist} · {t.collection}
                            {t.album && t.album !== 'Unknown Album' ? ` · ${t.album}` : ''}
                            {t.provider === 'mega' ? ' · MEGA' : t.source === 'local' ? ' · Local' : ' · Google Drive'}
                          </p>
                        </div>
                      </button>
                      <span className="text-xs font-mono tabular-nums text-zinc-500 shrink-0">
                        {fmtTime(t.duration_sec)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDownloadTrack(t)}
                        disabled={isDownloading}
                        title={`Download ${t.file_name}`}
                        aria-label={`Download ${t.title || t.file_name}`}
                        className="p-1.5 rounded-md text-zinc-400 hover:text-emerald-400 hover:bg-zinc-800/80 disabled:opacity-60 transition-colors shrink-0 cursor-pointer"
                      >
                        {isDownloading ? (
                          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-8 rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-8 text-center max-w-lg mx-auto space-y-4">
                <div className="w-12 h-12 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center mx-auto">
                  <Music className="w-6 h-6 text-emerald-400" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-zinc-100">
                    Your Harmony library is empty
                  </h2>
                  <p className="text-sm text-zinc-400 mt-1 leading-relaxed">
                    Import a local music folder right now to index songs and album art, or open the Storage Console to pool multiple Google Drive accounts.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => localFolderInputRef.current?.click()}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 text-zinc-950 text-xs font-semibold hover:bg-emerald-400 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4" />
                    Import Local Folder
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => onNavigate('/console')}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 transition-colors cursor-pointer"
                    >
                      <HardDrive className="w-4 h-4" />
                      Open Storage Console
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Bottom Now Playing Bar */}
      <footer className="border-t border-zinc-900 bg-zinc-950 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-4 relative">
        <div className="flex items-center gap-3 min-w-0 w-1/3">
          {displayTrack ? (
            <>
              <AlbumArt
                src={displayTrack.cover_data_url}
                alt={displayTrack.title}
                sizeClass="w-11 h-11"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-zinc-100 truncate">
                  {displayTrack.title}
                </p>
                <p className="text-xs text-zinc-400 truncate">
                  {displayTrack.artist} · {displayTrack.collection}
                </p>
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500 truncate">Select a track to start listening</p>
          )}
        </div>

        <div className="flex flex-col items-center gap-1 w-1/3 max-w-md">
          <div className="flex items-center gap-3 sm:gap-4">
            <button
              type="button"
              onClick={() => setShuffle((s) => !s)}
              aria-label="Toggle shuffle"
              className={`hidden sm:inline-flex p-1.5 rounded-md transition-colors cursor-pointer ${
                shuffle ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Shuffle className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => handlePrev()}
              aria-label="Previous track"
              className="p-1.5 text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              <SkipBack className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={displayPlaying ? 'Pause' : 'Play'}
              className="w-9 h-9 rounded-full bg-zinc-100 text-zinc-950 flex items-center justify-center hover:bg-white transition-transform active:scale-95 cursor-pointer shrink-0"
            >
              {displayPlaying ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => handleNext()}
              aria-label="Next track"
              className="p-1.5 text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              <SkipForward className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() =>
                setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
              }
              aria-label={`Repeat mode: ${repeat}`}
              className={`hidden sm:inline-flex items-center gap-0.5 p-1.5 rounded-md transition-colors cursor-pointer ${
                repeat !== 'off' ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Repeat className="w-4 h-4" />
              {repeat === 'one' && <span className="text-[10px] font-mono">1</span>}
            </button>
          </div>

          {isLocalActive ? (
            <div className="w-full flex items-center gap-2 text-[11px] font-mono tabular-nums text-zinc-400">
              <span className="w-9 text-right">{fmtTime(playerState.currentTime)}</span>
              <input
                type="range"
                aria-label="Seek position"
                min={0}
                max={playerState.duration || 100}
                value={Math.min(playerState.currentTime, playerState.duration || 100)}
                onChange={(e) => audioEngine.seek(Number(e.target.value))}
                className="flex-1 accent-emerald-500 h-1 cursor-pointer"
              />
              <span className="w-9">{fmtTime(playerState.duration)}</span>
            </div>
          ) : (
            <p className="text-[11px] text-emerald-400 truncate">
              Playing on {remoteState?.active_device_name || 'another device'}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 w-1/3">
          <button
            type="button"
            onClick={() => setShowDevices((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border transition-colors whitespace-nowrap cursor-pointer ${
              !isLocalActive
                ? 'border-emerald-500/70 text-emerald-400 bg-emerald-950/30'
                : 'border-zinc-800 text-zinc-400 hover:text-zinc-100 bg-zinc-900/50'
            }`}
          >
            <MonitorSmartphone className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline truncate max-w-[140px]">
              {isLocalActive ? myDevice.name : remoteState?.active_device_name}
            </span>
          </button>

          <div className="hidden lg:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => audioEngine.setVolume(playerState.volume > 0 ? 0 : 1)}
              aria-label="Mute or unmute"
              className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              {playerState.volume === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.02}
              value={playerState.volume}
              onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
              className="w-20 accent-emerald-500 h-1 cursor-pointer"
            />
          </div>
        </div>

        {/* Connect to a device popup */}
        {showDevices && (
          <div className="absolute bottom-20 right-4 w-72 bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl p-3.5 z-50 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">Connect to a device</span>
              <button
                type="button"
                onClick={() => {
                  setDeviceNameDraft(myDevice.name);
                  setEditingDeviceName((v) => !v);
                }}
                className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
              >
                {editingDeviceName ? 'Cancel' : 'Rename mine'}
              </button>
            </div>

            {editingDeviceName && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={deviceNameDraft}
                  onChange={(e) => setDeviceNameDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && saveDeviceName()}
                  className="flex-1 px-2.5 py-1.5 rounded-md bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={saveDeviceName}
                  className="px-2.5 py-1.5 rounded-md bg-emerald-500 text-zinc-950 text-xs font-semibold cursor-pointer"
                >
                  Save
                </button>
              </div>
            )}

            <div className="space-y-1">
              {onlineDevices.map((d) => {
                const active = (remoteState?.active_device_id || myDevice.id) === d.device_id;
                return (
                  <button
                    key={d.device_id}
                    type="button"
                    onClick={() => transferPlayback(d)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      active
                        ? 'bg-emerald-950/60 text-emerald-400 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="truncate">
                      {d.device_name} {d.device_id === myDevice.id ? '(This device)' : ''}
                    </span>
                    {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </footer>
    </div>
  );
}
