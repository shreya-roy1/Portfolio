import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Play,
  Pause,
  Volume2,
  Volume1,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  Gauge,
} from 'lucide-react';

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const MIN_PLAY_BUFFER_SECS = 5.0; // Preload at least 5 seconds of stream ahead before starting playback
const MIN_STALL_BUFFER_SECS = 3.5; // Preload at least 3.5 seconds of stream ahead if stalled

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function getBufferAhead(video: HTMLVideoElement | null, atTime: number | null = null): number {
  if (!video || !video.buffered || video.buffered.length === 0) return 0;
  const current = atTime !== null ? atTime : video.currentTime;
  for (let i = 0; i < video.buffered.length; i++) {
    const start = video.buffered.start(i);
    const end = video.buffered.end(i);
    if (current >= start - 0.25 && current <= end) {
      return Math.max(0, end - current);
    }
  }
  if (video.buffered.length > 0 && current < video.buffered.start(0) && video.buffered.start(0) - current < 0.5) {
    return Math.max(0, video.buffered.end(0) - current);
  }
  return 0;
}

interface CustomVideoPlayerProps {
  src: string;
  title?: string;
  companyName?: string;
}

export const CustomVideoPlayer: React.FC<CustomVideoPlayerProps> = ({ src, title, companyName }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isPreloading, setIsPreloading] = useState(false);
  const [preloadPercent, setPreloadPercent] = useState(0);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPosition, setHoverPosition] = useState(0);

  const isWaitingForBufferRef = useRef(false);
  const targetBufferSecsRef = useRef(MIN_PLAY_BUFFER_SECS);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Background preload initiation on mount
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.load();
    }
  }, [src]);

  // Auto-hide controls during playback
  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
    if (isPlaying) {
      hideTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
        setShowSpeedMenu(false);
      }, 2500);
    }
  }, [isPlaying]);

  useEffect(() => {
    resetHideTimer();
    return () => {
      if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
    };
  }, [isPlaying, resetHideTimer]);

  // Buffer monitor: checks if preloaded buffer meets threshold then plays
  const checkAndResumeIfBuffered = useCallback(() => {
    if (!isWaitingForBufferRef.current || !videoRef.current) return;
    const video = videoRef.current;
    const current = video.currentTime;
    const remaining = (video.duration || 0) - current;
    const target = Math.min(targetBufferSecsRef.current, Math.max(remaining, 0.5));
    const ahead = getBufferAhead(video, current);

    const percent = target > 0 ? Math.min(Math.round((ahead / target) * 100), 100) : 100;
    setPreloadPercent(percent);

    if (ahead >= target || video.readyState === 4) {
      isWaitingForBufferRef.current = false;
      setIsBuffering(false);
      setIsPreloading(false);
      video.play().then(() => {
        setIsPlaying(true);
      }).catch(() => {});
    }
  }, []);

  // Polling interval while waiting for preloaded buffer
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    if (isBuffering && isWaitingForBufferRef.current) {
      interval = setInterval(() => {
        checkAndResumeIfBuffered();
      }, 150);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isBuffering, checkAndResumeIfBuffered]);

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setDuration(videoRef.current.duration || 0);
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(videoRef.current.currentTime);
      const buffered = videoRef.current.buffered;
      if (buffered.length > 0) {
        setBufferedEnd(buffered.end(buffered.length - 1));
      }
    }
  };

  const handleProgress = () => {
    if (!videoRef.current) return;
    const buffered = videoRef.current.buffered;
    if (buffered.length > 0) {
      setBufferedEnd(buffered.end(buffered.length - 1));
    }
    checkAndResumeIfBuffered();
  };

  const handleWaiting = () => {
    setIsBuffering(true);
    isWaitingForBufferRef.current = true;
    targetBufferSecsRef.current = MIN_STALL_BUFFER_SECS;
    setIsPreloading(true);
    checkAndResumeIfBuffered();
  };

  const togglePlay = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;

    if (video.paused || video.ended) {
      const ahead = getBufferAhead(video);
      const remaining = (video.duration || 0) - video.currentTime;
      const target = Math.min(MIN_PLAY_BUFFER_SECS, Math.max(remaining, 0.5));

      if (ahead >= target || video.readyState === 4) {
        isWaitingForBufferRef.current = false;
        setIsBuffering(false);
        setIsPreloading(false);
        video.play();
        setIsPlaying(true);
      } else {
        isWaitingForBufferRef.current = true;
        targetBufferSecsRef.current = target;
        setIsBuffering(true);
        setIsPreloading(true);
        const percent = target > 0 ? Math.min(Math.round((ahead / target) * 100), 99) : 0;
        setPreloadPercent(percent);

        // Nudge browser pipeline to begin streaming bytes
        video.play().then(() => {
          video.pause();
        }).catch(() => {});
      }
    } else {
      isWaitingForBufferRef.current = false;
      setIsBuffering(false);
      setIsPreloading(false);
      video.pause();
      setIsPlaying(false);
    }
    resetHideTimer();
  };

  const handleSkip = (seconds: number) => {
    if (!videoRef.current) return;
    const newTime = Math.min(Math.max(videoRef.current.currentTime + seconds, 0), duration);
    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);

    const ahead = getBufferAhead(videoRef.current, newTime);
    if (isPlaying && ahead < 2.5) {
      isWaitingForBufferRef.current = true;
      targetBufferSecsRef.current = 3.0;
      setIsBuffering(true);
      setIsPreloading(true);
      setPreloadPercent(Math.min(Math.round((ahead / 3.0) * 100), 99));
    }
    resetHideTimer();
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!timelineRef.current || !videoRef.current || duration <= 0) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const pos = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    const newTime = pos * duration;
    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);

    const ahead = getBufferAhead(videoRef.current, newTime);
    if (isPlaying && ahead < 2.5) {
      isWaitingForBufferRef.current = true;
      targetBufferSecsRef.current = 3.0;
      setIsBuffering(true);
      setIsPreloading(true);
      setPreloadPercent(Math.min(Math.round((ahead / 3.0) * 100), 99));
    }
    resetHideTimer();
  };

  const handleTimelineHover = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!timelineRef.current || duration <= 0) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const pos = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    setHoverPosition(pos * 100);
    setHoverTime(pos * duration);
  };

  const handleTimelineLeave = () => {
    setHoverTime(null);
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVol = parseFloat(e.target.value);
    setVolume(newVol);
    if (videoRef.current) {
      videoRef.current.volume = newVol;
      videoRef.current.muted = newVol === 0;
      setIsMuted(newVol === 0);
    }
    resetHideTimer();
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    videoRef.current.muted = nextMuted;
    if (!nextMuted && volume === 0) {
      setVolume(0.5);
      videoRef.current.volume = 0.5;
    }
    resetHideTimer();
  };

  const handleSpeedSelect = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
    setShowSpeedMenu(false);
    resetHideTimer();
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
    resetHideTimer();
  };

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Keyboard controls
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'Space' || e.key === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft' || e.key === 'j') {
        e.preventDefault();
        handleSkip(-10);
      } else if (e.code === 'ArrowRight' || e.key === 'l') {
        e.preventDefault();
        handleSkip(10);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        setVolume((v) => {
          const next = Math.min(v + 0.1, 1);
          if (videoRef.current) {
            videoRef.current.volume = next;
            videoRef.current.muted = false;
            setIsMuted(false);
          }
          return next;
        });
        resetHideTimer();
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        setVolume((v) => {
          const next = Math.max(v - 0.1, 0);
          if (videoRef.current) {
            videoRef.current.volume = next;
            if (next === 0) setIsMuted(true);
          }
          return next;
        });
        resetHideTimer();
      } else if (e.key === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'f') {
        e.preventDefault();
        toggleFullscreen();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? (bufferedEnd / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={resetHideTimer}
      onTouchStart={resetHideTimer}
      onMouseLeave={() => {
        if (isPlaying) setShowControls(false);
        setShowSpeedMenu(false);
      }}
      className="relative w-full max-w-4xl mx-auto bg-black rounded-2xl overflow-hidden shadow-[0_25px_60px_rgba(0,0,0,0.85),0_0_30px_rgba(99,102,241,0.18)] border border-white/10 select-none"
    >
      {/* Video Element (disables native download & right-click menu, auto-preloads stream) */}
      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="auto"
        controlsList="nodownload noplaybackrate nofullscreen"
        disablePictureInPicture
        onContextMenu={(e) => e.preventDefault()}
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onProgress={handleProgress}
        onWaiting={handleWaiting}
        onCanPlayThrough={() => {
          if (isWaitingForBufferRef.current) checkAndResumeIfBuffered();
        }}
        onPlaying={() => {
          setIsBuffering(false);
          setIsPreloading(false);
          setIsPlaying(true);
        }}
        onPause={() => {
          if (!isWaitingForBufferRef.current) {
            setIsPlaying(false);
          }
        }}
        className="w-full block aspect-video bg-black cursor-pointer"
      />

      {/* Preload & Buffering Overlay */}
      {isBuffering && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/65 backdrop-blur-md pointer-events-none z-25">
          <div className="w-12 h-12 rounded-full border-3 border-indigo-400/20 border-t-indigo-400 animate-spin shadow-[0_0_25px_rgba(99,102,241,0.4)] mb-3" />
          <span className="text-white text-xs font-semibold font-mono tracking-wide">
            {isPreloading ? `Preloading stream... (${preloadPercent}%)` : 'Buffering stream...'}
          </span>
          <div className="w-44 h-1 bg-white/15 rounded-full mt-2.5 overflow-hidden">
            <div
              style={{ width: `${Math.max(preloadPercent, 6)}%` }}
              className="h-full bg-gradient-to-r from-indigo-500 to-purple-400 rounded-full transition-all duration-150 shadow-[0_0_8px_rgba(99,102,241,0.6)]"
            />
          </div>
          <span className="text-white/50 text-[11px] mt-2">
            Buffering ahead for smooth uninterrupted playback
          </span>
        </div>
      )}

      {/* Large Center Play Button when paused */}
      {!isPlaying && !isBuffering && (
        <div
          onClick={togglePlay}
          className="absolute inset-0 flex items-center justify-center bg-black/35 cursor-pointer z-10"
        >
          <div className="w-18 h-18 p-5 rounded-full bg-indigo-500/90 hover:bg-indigo-400 hover:scale-110 flex items-center justify-center shadow-[0_0_35px_rgba(99,102,241,0.6)] transition-all duration-200">
            <Play size={26} className="text-white fill-white ml-0.5" />
          </div>
        </div>
      )}

      {/* Top Header Overlay Bar */}
      <div
        className={`absolute top-0 left-0 right-0 px-5 py-4 bg-gradient-to-b from-black/85 to-transparent flex items-center justify-between transition-opacity duration-200 z-20 ${
          showControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-2.5">
          {companyName && (
            <span className="bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 text-[11px] font-semibold px-2.5 py-0.5 rounded-full font-mono tracking-wide">
              {companyName}
            </span>
          )}
          <span className="text-slate-100 text-sm font-semibold">
            {title || 'Candidate Video Introduction'}
          </span>
        </div>
      </div>

      {/* Bottom Controls Overlay Bar */}
      <div
        className={`absolute bottom-0 left-0 right-0 px-5 pt-4 pb-3.5 bg-gradient-to-t from-black/95 via-black/60 to-transparent flex flex-col gap-2 transition-opacity duration-200 z-20 ${
          showControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Timeline Scrubber Bar */}
        <div
          ref={timelineRef}
          onClick={handleSeek}
          onMouseMove={handleTimelineHover}
          onMouseLeave={handleTimelineLeave}
          className="relative w-full h-2 bg-white/20 rounded-full cursor-pointer mb-1 group"
        >
          {/* Buffered bar */}
          <div
            style={{ width: `${Math.min(bufferedPercent, 100)}%` }}
            className="absolute left-0 top-0 h-full bg-white/35 rounded-full pointer-events-none"
          />
          {/* Progress bar */}
          <div
            style={{ width: `${Math.min(progressPercent, 100)}%` }}
            className="absolute left-0 top-0 h-full bg-gradient-to-r from-indigo-500 to-purple-400 rounded-full pointer-events-none"
          >
            <div className="absolute -right-1.5 -top-1 w-4 h-4 rounded-full bg-white shadow-[0_0_8px_rgba(99,102,241,0.9)]" />
          </div>

          {/* Hover time tooltip */}
          {hoverTime !== null && (
            <div
              style={{ left: `${hoverPosition}%` }}
              className="absolute -top-8 -translate-x-1/2 bg-black/90 text-white px-2 py-0.5 rounded text-[11px] font-mono border border-white/15 pointer-events-none whitespace-nowrap"
            >
              {formatTime(hoverTime)}
            </div>
          )}
        </div>

        {/* Control Buttons Row */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          {/* Left: Play/Pause, -10s, +10s, Volume, Time */}
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              onClick={togglePlay}
              className="text-white hover:text-indigo-400 p-1.5 transition-colors"
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            >
              {isPlaying ? <Pause size={18} /> : <Play size={18} />}
            </button>

            <button
              onClick={() => handleSkip(-10)}
              className="flex items-center gap-1 text-slate-200 hover:text-indigo-400 text-xs font-mono p-1 transition-colors"
              title="Rewind 10s (J / Left Arrow)"
            >
              <RotateCcw size={15} />
              <span>10s</span>
            </button>

            <button
              onClick={() => handleSkip(10)}
              className="flex items-center gap-1 text-slate-200 hover:text-indigo-400 text-xs font-mono p-1 transition-colors"
              title="Forward 10s (L / Right Arrow)"
            >
              <span>10s</span>
              <RotateCw size={15} />
            </button>

            <div className="flex items-center gap-1.5">
              <button
                onClick={toggleMute}
                className="text-white hover:text-indigo-400 p-1 transition-colors"
                title="Mute / Unmute (M)"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX size={18} />
                ) : volume < 0.5 ? (
                  <Volume1 size={18} />
                ) : (
                  <Volume2 size={18} />
                )}
              </button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                className="w-16 accent-indigo-400 cursor-pointer h-1"
                title="Volume"
              />
            </div>

            <div className="text-slate-200 text-xs font-mono ml-1">
              <span>{formatTime(currentTime)}</span>
              <span className="text-slate-400 mx-1">/</span>
              <span className="text-slate-400">{formatTime(duration)}</span>
            </div>
          </div>

          {/* Right: Speed Selector, Fullscreen */}
          <div className="flex items-center gap-2.5">
            <div className="relative">
              <button
                onClick={() => setShowSpeedMenu(!showSpeedMenu)}
                className="flex items-center gap-1.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white rounded-md px-2.5 py-1 text-xs font-mono font-semibold transition-colors"
                title="Playback Speed"
              >
                <Gauge size={14} className="text-indigo-300" />
                <span>{playbackRate}x</span>
              </button>

              {showSpeedMenu && (
                <div className="absolute bottom-9 right-0 bg-[#0f0f19]/95 border border-white/15 rounded-lg p-1.5 min-w-[85px] shadow-2xl z-30 flex flex-col gap-0.5 backdrop-blur-md">
                  {SPEED_OPTIONS.map((rate) => (
                    <button
                      key={rate}
                      onClick={() => handleSpeedSelect(rate)}
                      className={`text-left px-2.5 py-1 rounded text-xs font-mono transition-colors ${
                        playbackRate === rate
                          ? 'bg-indigo-500/35 text-indigo-200 font-bold'
                          : 'text-slate-200 hover:bg-white/10'
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              onClick={toggleFullscreen}
              className="text-white hover:text-indigo-400 p-1.5 transition-colors"
              title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
            >
              {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
