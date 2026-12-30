import { onlineManager } from '@tanstack/react-query';
import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { icons } from '../../../components/icons';
import { useMedia } from '../../../components/side-menu';
import manifest from '../../../help/videos/manifest.json';

// The how-to video at the top of a help article (issue #1098, ADR-162). The recorder (src/help/videos/record.mjs) writes the
// videos to public/help-videos and their facts and transcripts to manifest.json. The video is a static file outside the offline
// precache: nothing of it loads until the person taps play (preload none), it never plays by itself, it plays inside the page (on a
// phone full screen, below), and it carries its captions track, a title and the transcript under it. Each step's caption is in the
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

/** A touch screen with one short side: a phone, upright or on its side, and a small tablet held upright (7 or 8 inches). Not a larger tablet or a laptop, however narrow its window. */
export const PHONE_SCREEN = '(pointer: coarse) and (max-width: 719px), (pointer: coarse) and (max-height: 499px)';

/** The iPhone gives a page no full screen of its own: its player takes the whole screen by itself when the video has no `playsinline`. */
const ownPlayer = () => 'webkitEnterFullscreen' in HTMLVideoElement.prototype && !document.fullscreenEnabled;

type AppleVideo = HTMLVideoElement & { webkitDisplayingFullscreen?: boolean; webkitExitFullscreen?: () => void; webkitPresentationMode?: string };

/**
 * The player. On a phone it is a poster with one play button until the tap (`idle`), then the whole screen (`full`), or the page as on a
 * laptop (`inline`) where full screen is refused or the video was started by the browser's own controls. Leaving full screen pauses the
 * video and brings the button back in its place. A file that does not load does the same and says so, and there the button is on every
 * screen, to try again. `onFull` hears whether the video has the whole screen.
 */
function Player({ articleId, video, describedBy, onFull }: { articleId: string; video: HelpVideoFacts; describedBy: string; onFull: (full: boolean) => void }) {
  const small = useMedia(PHONE_SCREEN);
  const [mode, setMode] = useState<'idle' | 'full' | 'inline'>('idle');
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Where the page stood at the tap; null when the video has not gone full screen by our tap. */
  const place = useRef<number | null>(null);
  /** The file has been asked for since the last failure, so a failure is told once. */
  const tried = useRef(false);
  /** Full screen is asked for and not yet answered. */
  const asking = useRef(false);
  // Turning the phone changes nothing while the video has the whole screen.
  const phone = small || mode === 'full';

  /** Back to the page, from whichever full screen the video has; `left` then does the rest. */
  const leave = () => {
    const el = player.current as AppleVideo | null;
    if (!el || place.current === null) return;
    if (document.fullscreenElement === el) document.exitFullscreen().catch(() => setMode('idle'));
    else if (el.webkitDisplayingFullscreen) el.webkitExitFullscreen?.();
    else if (!asking.current) setMode('idle');
  };

  /** The file did not load. The browser leaves the play waiting for ever then and its own controls dead, so our button is the way to try again. */
  const fail = () => {
    if (!tried.current) return;
    tried.current = false;
    setFailed(true);
    player.current?.pause();
    if (place.current === null) setMode('idle');
    else leave();
  };

  useEffect(() => {
    const el = player.current as AppleVideo | null;
    if (!el) return undefined;
    const started = () => {
      tried.current = true;
      setFailed(false);
      // Started by the browser's own controls: they stay, also when the screen becomes a narrow one.
      if (place.current === null) setMode('inline');
    };
    const left = () => {
      // Full screen from the browser's own button, on a laptop or after a refusal, is not ours to end.
      if (place.current === null || document.fullscreenElement === el) return;
      // On an iPhone a video put in its small window over the page has left full screen too, and goes on.
      if (el.webkitPresentationMode === 'picture-in-picture') {
        place.current = null;
        setMode('inline');
        return;
      }
      el.pause();
      setMode('idle');
    };
    const ended = () => {
      if (document.fullscreenElement === el || el.webkitDisplayingFullscreen) leave();
    };
    // A file that never begins is told on the <source> and does not bubble; one that breaks off later, on the video.
    const source = el.querySelector('source');
    const heard: [EventTarget | null, string, () => void][] = [
      [el, 'play', started], [el, 'fullscreenchange', left], [el, 'webkitendfullscreen', left], [el, 'ended', ended], [el, 'error', fail], [source, 'error', fail],
    ];
    for (const [target, name, hear] of heard) target?.addEventListener(name, hear);
    return () => {
      for (const [target, name, hear] of heard) target?.removeEventListener(name, hear);
    };
    // Every function here reads refs and sets state only, so the first ones stay right.
  }, []);

  // Back on the page: the same place as at the tap, with the focus on the button that was tapped.
  useEffect(() => {
    onFull(mode === 'full');
    if (mode !== 'idle' || place.current === null) return;
    window.scrollTo({ top: place.current, behavior: 'instant' });
    place.current = null;
    button.current?.focus({ preventScroll: true });
  }, [mode, onFull]);

  const play = () => {
    const el = player.current;
    if (!el || mode !== 'idle') return;
    // Only now, in the new tap: a load() at the failure itself would ask for the same file again at once.
    if (failed) el.load();
    tried.current = true;
    setFailed(false);
    if (phone) place.current = window.scrollY;
    setMode(phone ? 'full' : 'inline');
    // One play for one tap, and full screen in the same tap, as phones require. Left before it began (AbortError) is no fault.
    el.play().catch((e: unknown) => {
      if ((e as Error | undefined)?.name !== 'AbortError') fail();
    });
    if (!phone || ownPlayer()) return;
    const inline = () => {
      asking.current = false;
      // Refused: it goes on playing in the page, unless its file has failed meanwhile.
      if (!tried.current) return leave();
      place.current = null;
      setMode('inline');
      el.focus({ preventScroll: true });
    };
    if (typeof el.requestFullscreen !== 'function') return inline();
    asking.current = true;
    el.requestFullscreen({ navigationUI: 'hide' }).then(() => {
      asking.current = false;
      // The file failed before full screen had begun.
      if (!tried.current) leave();
    }, inline);
  };

  const poster = mode === 'idle' && (phone || failed);
  return (
    <>
      {failed && <p role="alert" className="alert alert-warning">The video did not load. Check your internet and tap Play again, or read what it says below.</p>}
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
          <button ref={button} type="button" className="help-video-play" aria-label={`Play the video: ${video.title}`} aria-describedby={describedBy} onClick={play}>
            <span>{icons.play}</span>
          </button>
        )}
      </div>
    </>
  );
}

export function HelpVideo({ articleId, videos = HELP_VIDEOS }: { articleId: string; videos?: Record<string, HelpVideoFacts> }) {
  const online = useSyncExternalStore((change) => onlineManager.subscribe(change), isOnline, isOnline);
  const [full, setFull] = useState(false);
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
  // A video that has the whole screen is not taken away when the network drops: what is loaded goes on.
  if (!online && !full) {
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
      <Player articleId={articleId} video={video} describedBy={transcriptId} onFull={setFull} />
      <figcaption className="help-video-caption">
        Video: {video.title}, {videoLength(video.seconds)}. Tap to play. It needs the internet.
      </figcaption>
      {transcript}
    </figure>
  );
}
