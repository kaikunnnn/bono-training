"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Play, Loader2 } from 'lucide-react';
import { useVimeoPlayer } from './hooks/useVimeoPlayer';
import { VideoControls } from './VideoControls';
import { VideoLoadError } from './VideoLoadError';
import { buildVideoPageUrl, parsePlayableVideo } from '@/lib/video/parse-video-url';
import { createVideoProgressTracker } from '@/lib/video-progress';

interface CustomVimeoPlayerProps {
  vimeoId: string;
  className?: string;
  /** 自動再生（ブラウザ制約によりミュート推奨） */
  autoPlay?: boolean;
  /** 初期ミュート */
  muted?: boolean;
  /** 再生開始時のコールバック（初回のみ発火） */
  onPlay?: () => void;
  /** 視聴完了のコールバック（90%以上到達 or 終了時に1回だけ） */
  onComplete?: () => void;
  /** 動画進捗コールバック（25%/50%/75%到達時に各1回） */
  onProgress?: (percent: number) => void;
}

export function CustomVimeoPlayer({
  vimeoId,
  className = '',
  autoPlay = false,
  muted = false,
  onPlay,
  onComplete,
  onProgress,
}: CustomVimeoPlayerProps) {
  // 再生・進捗・完了の「一度きり」判定（#262）。動画が変わったら数え直す
  const progressTracker = useMemo(
    () => createVideoProgressTracker(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vimeoId],
  );
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);
  const handleEnded = useCallback(() => {
    if (progressTracker.end()) onCompleteRef.current?.();
  }, [progressTracker]);

  const {
    containerRef,
    state,
    togglePlay,
    seek,
    setVolume,
    setPlaybackRate,
    enableTextTrack,
    disableTextTrack,
  } = useVimeoPlayer(vimeoId, { autoPlay, muted, onEnded: handleEnded });

  // 読み込めなかったとき、会員が元の動画を直接開けるように
  const errorPageUrl = useMemo(() => {
    const parsed = parsePlayableVideo(vimeoId);
    return parsed ? buildVideoPageUrl(parsed) : null;
  }, [vimeoId]);

  const [showControls, setShowControls] = useState(true);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [playerHeight, setPlayerHeight] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const playerWrapperRef = useRef<HTMLDivElement>(null);
  const controlsVisible = !state.isPlaying || showControls || isScrubbing || isMenuOpen;

  useEffect(() => {
    const wrapper = playerWrapperRef.current;
    if (!wrapper) return;
    const observer = new ResizeObserver(([entry]) => {
      setPlayerHeight(entry.contentRect.height);
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  // 初回再生（GA4 / 活動ログ video_play）
  useEffect(() => {
    if (state.isPlaying && progressTracker.play()) {
      onPlay?.();
    }
  }, [state.isPlaying, onPlay, progressTracker]);

  // 25/50/75% 到達と 90% 以上の完了。timeupdate ごとに走るが、
  // 閾値を越えた瞬間以外はコールバックを呼ばない（追加の state 更新もしない）
  useEffect(() => {
    const { milestones, completed } = progressTracker.update(
      state.currentTime,
      state.duration,
    );
    for (const milestone of milestones) onProgress?.(milestone);
    if (completed) onCompleteRef.current?.();
  }, [state.currentTime, state.duration, onProgress, progressTracker]);

  // タイマーをクリアする共通関数
  const clearControlsTimer = useCallback(() => {
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
      controlsTimeoutRef.current = null;
    }
  }, []);

  // コントロール表示タイマーをリセットする共通関数
  const resetControlsTimer = useCallback(() => {
    clearControlsTimer();
    setShowControls(true);

    // 再生中のみ自動非表示タイマーを設定
    if (state.isPlaying) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000);
    }
  }, [state.isPlaying, clearControlsTimer]);

  // フルスクリーン状態の監視
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // 再生中だけコントロールを自動で隠す。再表示はユーザー操作から行い、
  // effect内の同期setStateによる追加レンダーを避ける。
  useEffect(() => {
    clearControlsTimer();
    if (state.isPlaying) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000);
    }

    return clearControlsTimer;
  }, [state.isPlaying, clearControlsTimer]);

  // コンポーネントアンマウント時にタイマークリア
  useEffect(() => {
    return () => clearControlsTimer();
  }, [clearControlsTimer]);

  // マウス移動時にコントロールを表示
  const handleMouseMove = useCallback(() => {
    resetControlsTimer();
  }, [resetControlsTimer]);

  // マウスがプレーヤーから離れたらコントロールを非表示（再生中のみ）
  const handleMouseLeave = useCallback(() => {
    if (state.isPlaying && !isScrubbing) {
      clearControlsTimer();
      setShowControls(false);
    }
  }, [state.isPlaying, isScrubbing, clearControlsTimer]);

  // 動画エリアクリックで再生/一時停止
  const handleVideoClick = useCallback(() => {
    resetControlsTimer();
    // タッチ端末ではホバーで操作部を再表示できないため、非表示中の最初のタップは表示に使う。
    if (state.isPlaying && !showControls) return;
    void togglePlay();
  }, [state.isPlaying, showControls, togglePlay, resetControlsTimer]);

  // コントロール操作時のラッパー（タイマーリセット付き）
  const handleSeek = useCallback((time: number) => {
    setIsScrubbing(false);
    void seek(time);
    resetControlsTimer();
  }, [seek, resetControlsTimer]);

  const handleSeekStart = useCallback(() => {
    clearControlsTimer();
    setIsScrubbing(true);
  }, [clearControlsTimer]);

  const handleSeekCancel = useCallback(() => {
    setIsScrubbing(false);
    resetControlsTimer();
  }, [resetControlsTimer]);

  const handleVolumeChange = useCallback((volume: number) => {
    setVolume(volume);
    resetControlsTimer();
  }, [setVolume, resetControlsTimer]);

  const handlePlaybackRateChange = useCallback((rate: number) => {
    setPlaybackRate(rate);
    resetControlsTimer();
  }, [setPlaybackRate, resetControlsTimer]);

  const handleToggleFullscreen = useCallback(() => {
    if (playerWrapperRef.current) {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else {
        playerWrapperRef.current.requestFullscreen();
      }
    }
    resetControlsTimer();
  }, [resetControlsTimer]);

  const handleEnableTextTrack = useCallback((language: string) => {
    enableTextTrack(language);
    resetControlsTimer();
  }, [enableTextTrack, resetControlsTimer]);

  const handleDisableTextTrack = useCallback(() => {
    disableTextTrack();
    resetControlsTimer();
  }, [disableTextTrack, resetControlsTimer]);

  // キーボードショートカット
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // フォーカスがinput要素にある場合は無視
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          handleVideoClick();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seek(Math.max(0, state.currentTime - 10));
          resetControlsTimer();
          break;
        case 'ArrowRight':
          e.preventDefault();
          seek(Math.min(state.duration, state.currentTime + 10));
          resetControlsTimer();
          break;
        case 'ArrowUp':
          e.preventDefault();
          setVolume(Math.min(1, state.volume + 0.1));
          resetControlsTimer();
          break;
        case 'ArrowDown':
          e.preventDefault();
          setVolume(Math.max(0, state.volume - 0.1));
          resetControlsTimer();
          break;
        case 'f':
          e.preventDefault();
          handleToggleFullscreen();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleVideoClick, seek, setVolume, handleToggleFullscreen, state.currentTime, state.duration, state.volume, resetControlsTimer]);

  return (
    <div
      ref={playerWrapperRef}
      className={`relative bg-black rounded-lg overflow-hidden w-full ${className}`}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      {/* Vimeoプレーヤーコンテナ */}
      <div
        ref={containerRef}
        className="w-full aspect-video"
      />

      {/* クリック領域（動画の上に透明なレイヤーを配置） */}
      {state.isReady && (
        <div
          className="absolute inset-0 cursor-pointer"
          onClick={handleVideoClick}
          style={{
            // コントロールバーの領域を除外
            bottom: controlsVisible ? '80px' : '0'
          }}
        />
      )}

      {/* 読み込めなかったとき（鍵違い・非公開・削除・URLが読めない） */}
      {state.loadError && (
        <VideoLoadError pageUrl={errorPageUrl} platformLabel="Vimeo" />
      )}

      {/* ローディング表示 */}
      {!state.isReady && !state.loadError && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/50 pointer-events-none">
          <Loader2 className="w-12 h-12 text-white animate-spin" />
        </div>
      )}

      {/* 中央の再生ボタン（一時停止中のみ表示） */}
      {state.isReady && !state.isPlaying && controlsVisible && (
        <button
          onClick={handleVideoClick}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-20 h-20 rounded-full flex items-center justify-center cursor-pointer transition-[transform,filter] hover:scale-105 hover:brightness-110 z-10 will-change-transform"
          style={{
            background: 'linear-gradient(135deg, hsla(348, 100%, 65%, 1) 0%, hsla(194, 58%, 36%, 1) 100%)',
          }}
          aria-label="再生"
        >
          <Play className="w-10 h-10 text-white ml-1" />
        </button>
      )}

      {/* コントロールバー */}
      {state.isReady && (
        <div
          className={`absolute bottom-0 left-0 right-0 transition-opacity duration-300 z-20 ${
            controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <VideoControls
            state={state}
            onTogglePlay={handleVideoClick}
            onSeek={handleSeek}
            onSeekStart={handleSeekStart}
            onSeekCancel={handleSeekCancel}
            onVolumeChange={handleVolumeChange}
            onPlaybackRateChange={handlePlaybackRateChange}
            onToggleFullscreen={handleToggleFullscreen}
            onEnableTextTrack={handleEnableTextTrack}
            onDisableTextTrack={handleDisableTextTrack}
            isFullscreen={isFullscreen}
            maxChapterMenuHeight={Math.max(72, Math.min(300, playerHeight - 72))}
            onMenuOpenChange={setIsMenuOpen}
          />
        </div>
      )}
    </div>
  );
}
