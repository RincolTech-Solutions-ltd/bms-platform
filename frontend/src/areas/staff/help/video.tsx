import { onlineManager } from '@tanstack/react-query';
import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { icons } from '../../../components/icons';
import { useMedia } from '../../../components/side-menu';
import manifest from '../../../help/videos/manifest.json';

// The how-to video at the top of a help article (issue #1098, ADR-162). The recorder (src/help/videos/record.mjs) writes the
// videos to public/help-videos and their facts and transcripts to manifest.json. The video is a static file outside the offline
// precache: nothing of it loads until the person taps play (preload none), it never plays by itself, it plays inside the page on a
// phone (playsInline), and it carries its captions track, a title and the transcript under it. Each step's caption is in the
// picture (ADR-183), so the track is off until a person or their screen reader turns it on (never shown twice). With no network neither the
// video nor its poster can load (they are not saved for offline), so the block shows the "needs the internet" line and the
// transcript, which is part of the app (issue #1105), in place of an empty poster box. On a phone the poster has one play button, and
// the tap shows the video full screen, where the app's words in it are large enough to read (issue #1784, ADR-252).

export interface HelpVideoFacts {
  title: string;
  seconds: number;
  bytes: number;
  width: number;
  height: number;
  /** The first 8 hex digits of the MP4's SHA-256, so a re-recorded video is fetched again. */
  version: string;
  /** The SHA-256 of each file, which the web image checks when it fetches them from the help-videos release (issue #1105). */
  sha256?: { mp4: string; jpg: string; vtt: string };
  transcript: string[];
}

export const HELP_VIDEOS: Record<string, HelpVideoFacts> = manifest;

/** Where a video's files are served: the MP4, its poster and its captions. */
export const VIDEO_DIR = '/help-videos';

export function videoFile(articleId: string, kind: 'mp4' | 'jpg' | 'vtt', version: string): string {
  return `${VIDEO_DIR}/${articleId}.${kind}?v=${version}`;
}

/** "1 min 5 s", "45 s": how long a video lasts, in the plain words of the app. */
export function videoLength(seconds: number): string {
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`;
}

const isOnline = () => onlineManager.isOnline();

/** A phone, upright or on its side: a touch screen with one short side. Not a tablet, a laptop or a narrow window of one. */
export const PHONE_SCREEN = '(pointer: coarse) and (max-width: 719px), (pointer: coarse) and (max-height: 499px)';

/** The iPhone gives a page no full screen of its own: its player takes the whole screen by itself when the video has no `playsinline`. */
const ownPlayer = () => 'webkitEnterFullscreen' in HTMLVideoElement.prototype && !document.fullscreenEnabled;

type AppleVideo = HTMLVideoElement & { webkitDisplayingFullscreen?: boolean; webkitExitFullscreen?: () => void };

/**
 * The player. On a phone it is a poster with one play button until the tap (`idle`), then the whole screen (`full`), or the page as on a
 * laptop where full screen is refused (`inline`). Leaving full screen pauses the video and brings the button back in its place.
 */
function Player({ articleId, video, describedBy }: { articleId: string; video: HelpVideoFacts; describedBy: string }) {
  const small = useMedia(PHONE_SCREEN);
  const [mode, setMode] = useState<'idle' | 'full' | 'inline'>('idle');
  const player = useRef<HTMLVideoElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Where the page stood at the tap; null when the video has not gone full screen by our tap. */
  const place = useRef<number | null>(null);
  // Turning the phone changes nothing while the video has the whole screen.
  const phone = small || mode === 'full';

  useEffect(() => {
    const el = player.current as AppleVideo | null;
    if (!el) return undefined;
    const left = () => {
      // Full screen from the browser's own button, on a laptop or after a refusal, is not ours to end.
      if (place.current === null || document.fullscreenElement === el) return;
      el.pause();
      setMode('idle');
    };
    const ended = () => {
      if (place.current === null) return;
      if (document.fullscreenElement === el) document.exitFullscreen().catch(() => undefined);
      else if (el.webkitDisplayingFullscreen) el.webkitExitFullscreen?.();
    };
    el.addEventListener('fullscreenchange', left);
    el.addEventListener('webkitendfullscreen', left);
    el.addEventListener('ended', ended);
    return () => {
      el.removeEventListener('fullscreenchange', left);
      el.removeEventListener('webkitendfullscreen', left);
      el.removeEventListener('ended', ended);
    };
  }, []);

  // Back on the page: the same place as at the tap, with the focus on the button that was tapped.
  useEffect(() => {
    if (mode !== 'idle' || place.current === null) return;
    window.scrollTo({ top: place.current, behavior: 'instant' });
    place.current = null;
    button.current?.focus({ preventScroll: true });
  }, [mode]);

  const play = () => {
    const el = player.current;
    if (!el || mode !== 'idle') return;
    place.current = window.scrollY;
    setMode('full');
    const inline = () => {
      place.current = null;
      setMode('inline');
      el.focus({ preventScroll: true });
    };
    // One play for one tap; a refused full screen leaves it playing in the page. Both are asked for inside the tap, as phones require.
    el.play().catch((e: unknown) => {
      // Left before it began is no fault; a file that cannot be played is left to the browser's own controls.
      if ((e as Error | undefined)?.name === 'AbortError') return;
      inline();
      if (document.fullscreenElement === el) document.exitFullscreen().catch(() => undefined);
    });
    if (ownPlayer()) return;
    if (typeof el.requestFullscreen === 'function') el.requestFullscreen({ navigationUI: 'hide' }).catch(inline);
    else inline();
  };

  const poster = phone && mode === 'idle';
  return (
    <div className="help-video-screen" style={{ '--shape': video.width / video.height } as CSSProperties}>
      <video
        ref={player}
        className="help-video-player"
        controls={!poster}
        playsInline={!(phone && ownPlayer())}
        preload="none"
        poster={videoFile(articleId, 'jpg', video.version)}
        width={video.width}
        height={video.height}
        title={video.title}
        aria-describedby={describedBy}
      >
        <source src={videoFile(articleId, 'mp4', video.version)} type="video/mp4" />
        <track kind="captions" src={videoFile(articleId, 'vtt', video.version)} srcLang="en" label="English" />
      </video>
      {poster && (
        <button ref={button} type="button" className="help-video-play" aria-label={`Play the video: ${video.title}`} onClick={play}>
          <span>{icons.play}</span>
        </button>
      )}
    </div>
  );
}

export function HelpVideo({ articleId, videos = HELP_VIDEOS }: { articleId: string; videos?: Record<string, HelpVideoFacts> }) {
  const online = useSyncExternalStore((change) => onlineManager.subscribe(change), isOnline, isOnline);
  const video = videos[articleId];
  if (!video) return null;
  const transcriptId = `help-video-${articleId}-transcript`;
  const transcript = (
    <details className="help-video-transcript">
      <summary>What the video says</summary>
      <div id={transcriptId}>
        {video.transcript.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>
    </details>
  );
  if (!online) {
    return (
      <figure className="help-video help-video-offline" data-tour="help-article-video">
        <figcaption className="help-video-caption">
          Video: {video.title}, {videoLength(video.seconds)}. It needs the internet: connect to watch it, or read what it says below.
        </figcaption>
        {transcript}
      </figure>
    );
  }
  return (
    <figure className="help-video" data-tour="help-article-video">
      <Player articleId={articleId} video={video} describedBy={transcriptId} />
      <figcaption className="help-video-caption">
        Video: {video.title}, {videoLength(video.seconds)}. Tap to play. It needs the internet.
      </figcaption>
      {transcript}
    </figure>
  );
}
