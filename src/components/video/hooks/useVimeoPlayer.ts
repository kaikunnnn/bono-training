import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import Player, { type TextTrackChangeEvent } from '@vimeo/player';
import { parsePlayableVideo, vimeoPlayerSource } from '@/lib/video/parse-video-url';
import {
  reportVideoError,
  vimeoErrorReason,
  type VideoErrorReason,
} from '@/lib/video/report-video-error';

export interface TextTrack {
  label: string;
  language: string;
  kind: 'captions' | 'subtitles';
  mode: 'showing' | 'disabled';
}

export interface Chapter {
  startTime: number;
  title: string;
  index: number;
}

export interface VimeoPlayerState {
  isPlaying: boolean;
  currentTime: number;
  /** Vimeoのシーク完了を待つ間、操作部に即時表示する位置 */
  pendingSeekTime: number | null;
  duration: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  isLoading: boolean;
  isReady: boolean;
  textTracks: TextTrack[];
  activeTextTrack: TextTrack | null;
  chapters: Chapter[];
  currentChapter: Chapter | null;
  /**
   * 動画を読み込めなかった理由（読み込めていれば null）。
   * 再生前の失敗（鍵違い・非公開・削除・URLが読めない）だけを入れる。
   * 再生中の一時的なエラー（自動再生のブロック等）では入れない。
   */
  loadError: VideoErrorReason | null;
}

export interface UseVimeoPlayerReturn {
  containerRef: React.RefObject<HTMLDivElement | null>;
  state: VimeoPlayerState;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  togglePlay: () => Promise<void>;
  seek: (time: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  setPlaybackRate: (rate: number) => Promise<void>;
  toggleFullscreen: () => void;
  enableTextTrack: (language: string) => Promise<void>;
  disableTextTrack: () => Promise<void>;
}

export interface VimeoPlayerOptions {
  autoPlay?: boolean;
  muted?: boolean;
  /** Vimeo の ended イベント（state は更新しない。視聴完了の計測用 #262） */
  onEnded?: () => void;
}

function findCurrentChapter(
  chapters: Chapter[],
  currentTime: number,
): Chapter | null {
  for (let index = chapters.length - 1; index >= 0; index -= 1) {
    if (currentTime >= chapters[index].startTime) {
      return chapters[index];
    }
  }

  return null;
}

export function useVimeoPlayer(vimeoId: string, options: VimeoPlayerOptions = {}): UseVimeoPlayerReturn {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  const seekRequestRef = useRef(0);
  const autoPlay = options.autoPlay ?? false;
  const configuredMuted = options.muted ?? false;
  // コールバックの差し替えでプレーヤーを作り直さないよう ref で持つ
  const onEndedRef = useRef(options.onEnded);
  useEffect(() => {
    onEndedRef.current = options.onEnded;
  }, [options.onEnded]);

  const [state, setState] = useState<VimeoPlayerState>({
    isPlaying: false,
    currentTime: 0,
    pendingSeekTime: null,
    duration: 0,
    volume: 1,
    muted: configuredMuted,
    playbackRate: 1,
    isLoading: true,
    isReady: false,
    textTracks: [],
    activeTextTrack: null,
    chapters: [],
    currentChapter: null,
    loadError: null,
  });

  // 受け取った値（数字のID or URL）から動画IDと限定公開の鍵を読む。読み取りは src/lib/video に1本化
  const source = useMemo(() => {
    const parsed = parsePlayableVideo(vimeoId);
    return parsed && parsed.platform === 'vimeo' ? parsed : null;
  }, [vimeoId]);
  const sourceId = source?.id ?? null;
  const sourceHash = source?.hash ?? null;

  // プレーヤーの初期化
  useEffect(() => {
    if (!containerRef.current || !vimeoId) return;

    if (!sourceId) {
      // 動画として読めない値。プレーヤーは作らず、表示側で「読み込めませんでした」を出す
      reportVideoError({ reason: 'unparseable_url', platform: 'vimeo' });
      return;
    }

    // 既存のプレーヤーをクリーンアップ
    if (playerRef.current) {
      playerRef.current.destroy();
    }

    const player = new Player(containerRef.current, {
      // 一般公開: 従来どおり数字のID。
      // 限定公開: 鍵つきの URL で渡す（このライブラリは h オプションを Vimeo に送らないため。
      // 鍵が無いと oEmbed が 404「was not found」、埋め込みが PrivacyError で断られる）
      ...(sourceHash
        ? { url: vimeoPlayerSource({ id: sourceId, hash: sourceHash }) as `https://vimeo.com/${string}` }
        : { id: parseInt(sourceId, 10) }),
      controls: false,  // Vimeo標準UIを非表示（Plusプラン以上で有効）
      responsive: true,
      title: false,
      byline: false,
      portrait: false,
      autoplay: autoPlay,
      muted: configuredMuted,
    });

    playerRef.current = player;

    // 読み込み前の失敗（鍵違い・非公開・削除など）は、くるくるのまま止めずにエラー表示へ
    let loaded = false;
    let failed = false;
    let disposed = false;
    const failToLoad = (error: unknown) => {
      // 画面を離れて片付けた後の失敗（destroy による中断）は数えない
      if (loaded || failed || disposed) return;
      failed = true;
      const { reason, errorName } = vimeoErrorReason(error);
      reportVideoError({ reason, platform: 'vimeo', videoId: sourceId, errorName });
      setState(prev => ({ ...prev, isLoading: false, loadError: reason }));
    };

    // エラーイベントをキャッチ
    player.on('error', (error: unknown) => {
      console.error('[VimeoPlayer] Error:', error);
      if (!loaded) {
        failToLoad(error);
        return;
      }
      setState(prev => ({ ...prev, isLoading: false }));
    });

    // readyイベントで初期化を完了
    player.ready().then(async () => {
      loaded = true;
      try {
        // 互いに依存しないVimeo APIを直列に待たない。
        // getChaptersは動画にチャプターがない場合だけ空配列へフォールバックする。
        const [duration, volume, textTracks, chapters, isMuted, currentTime] =
          await Promise.all([
            player.getDuration(),
            player.getVolume(),
            player.getTextTracks(),
            player.getChapters().catch(() => [] as Chapter[]),
            player.getMuted(),
            player.getCurrentTime(),
          ]);

        // muted=false が指定されているのに実際にミュートされていれば強制解除
        const normalization: Promise<unknown>[] = [];
        if (!configuredMuted && isMuted) normalization.push(player.setMuted(false));
        if (!configuredMuted && volume === 0) normalization.push(player.setVolume(1));
        await Promise.all(normalization);

        setState(prev => ({
          ...prev,
          duration,
          currentTime,
          volume: !configuredMuted && volume === 0 ? 1 : volume,
          muted: configuredMuted ? isMuted : false,
          textTracks: textTracks as TextTrack[],
          chapters: chapters as Chapter[],
          currentChapter: findCurrentChapter(chapters as Chapter[], currentTime),
          isLoading: false,
          isReady: true,
          loadError: null,
        }));
      } catch (err) {
        console.error('[VimeoPlayer] Ready error getting info:', err);
        setState(prev => ({ ...prev, isLoading: false, isReady: true, loadError: null }));
      }
    }).catch((err: unknown) => {
      console.error('[VimeoPlayer] Ready error:', err);
      failToLoad(err);
    });

    // Vimeoイベントを状態更新の唯一の継続ソースにする。
    player.on('play', () => {
      setState(prev => prev.isPlaying ? prev : ({ ...prev, isPlaying: true }));
    });

    player.on('pause', () => {
      setState(prev => prev.isPlaying ? ({ ...prev, isPlaying: false }) : prev);
    });

    player.on('timeupdate', (data: { seconds: number }) => {
      setState(prev => ({
        ...prev,
        currentTime: data.seconds,
        currentChapter: findCurrentChapter(prev.chapters, data.seconds),
      }));
    });

    player.on('ended', () => {
      onEndedRef.current?.();
    });

    player.on('volumechange', (data: { volume: number }) => {
      setState(prev => ({ ...prev, volume: data.volume }));
    });

    player.on('playbackratechange', (data: { playbackRate: number }) => {
      setState(prev => ({ ...prev, playbackRate: data.playbackRate }));
    });

    player.on('bufferstart', () => {
      setState(prev => ({ ...prev, isLoading: true }));
    });

    player.on('bufferend', () => {
      setState(prev => ({ ...prev, isLoading: false }));
    });

    // 字幕変更イベント
    player.on('texttrackchange', (data: TextTrackChangeEvent) => {
      const label = data.label;
      const language = data.language;
      if (label && language) {
        setState(prev => ({
          ...prev,
          activeTextTrack: {
            label,
            language,
            kind: data.kind === 'captions' ? 'captions' : 'subtitles',
            mode: 'showing',
          },
        }));
      } else {
        setState(prev => ({ ...prev, activeTextTrack: null }));
      }
    });

    return () => {
      disposed = true;
      seekRequestRef.current += 1;
      player.destroy();
      playerRef.current = null;
    };
  }, [vimeoId, sourceId, sourceHash, autoPlay, configuredMuted]);

  const play = useCallback(async () => {
    if (playerRef.current) {
      await playerRef.current.play();
    }
  }, []);

  const pause = useCallback(async () => {
    if (playerRef.current) {
      await playerRef.current.pause();
    }
  }, []);

  const togglePlay = useCallback(async () => {
    if (playerRef.current) {
      const paused = await playerRef.current.getPaused();
      if (paused) {
        await playerRef.current.play();
      } else {
        await playerRef.current.pause();
      }
    }
  }, []);

  const seek = useCallback(async (time: number) => {
    const player = playerRef.current;
    if (!player) return;

    const requestId = ++seekRequestRef.current;
    // ネットワーク越しのVimeo応答を待たず、バーと時刻は指を離した位置に保つ。
    // 実際の視聴進捗はtimeupdate由来のcurrentTimeだけで判定する。
    setState(prev => ({ ...prev, pendingSeekTime: time }));
    try {
      const actualTime = await player.setCurrentTime(time);
      if (playerRef.current !== player || seekRequestRef.current !== requestId) return;
      setState(prev => ({
        ...prev,
        currentTime: actualTime,
        currentChapter: findCurrentChapter(prev.chapters, actualTime),
        pendingSeekTime: null,
      }));
    } catch (error) {
      if (playerRef.current === player && seekRequestRef.current === requestId) {
        setState(prev => ({ ...prev, pendingSeekTime: null }));
      }
      console.error('[VimeoPlayer] Seek error:', error);
    }
  }, []);

  const setVolume = useCallback(async (volume: number) => {
    if (playerRef.current) {
      await playerRef.current.setVolume(volume);
      // 音量変更時にmuted状態も更新
      // Vimeo PlayerのsetVolumeは自動的にミュートを解除する
      setState(prev => ({ ...prev, muted: volume === 0 }));
    }
  }, []);

  const setPlaybackRate = useCallback(async (rate: number) => {
    if (playerRef.current) {
      // 即座にUIを更新（optimistic update）
      setState(prev => ({ ...prev, playbackRate: rate }));
      await playerRef.current.setPlaybackRate(rate);
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (containerRef.current) {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else {
        containerRef.current.requestFullscreen();
      }
    }
  }, []);

  // 字幕を有効化
  const enableTextTrack = useCallback(async (language: string) => {
    if (playerRef.current) {
      try {
        await playerRef.current.enableTextTrack(language);
      } catch (err) {
        console.error('[VimeoPlayer] Enable text track error:', err);
      }
    }
  }, []);

  // 字幕を無効化
  const disableTextTrack = useCallback(async () => {
    if (playerRef.current) {
      try {
        await playerRef.current.disableTextTrack();
        setState(prev => ({ ...prev, activeTextTrack: null }));
      } catch (err) {
        console.error('[VimeoPlayer] Disable text track error:', err);
      }
    }
  }, []);

  // URL が動画として読めないときは、プレーヤーを作らずエラー状態として返す
  const visibleState = useMemo<VimeoPlayerState>(
    () => (sourceId ? state : { ...state, isLoading: false, loadError: 'unparseable_url' }),
    [state, sourceId],
  );

  return {
    containerRef,
    state: visibleState,
    play,
    pause,
    togglePlay,
    seek,
    setVolume,
    setPlaybackRate,
    toggleFullscreen,
    enableTextTrack,
    disableTextTrack,
  };
}
