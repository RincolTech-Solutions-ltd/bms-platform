import { onlineManager } from '@tanstack/react-query';
import { type CSSProperties, useSyncExternalStore } from 'react';
import manifest from '../../../help/videos/manifest.json';

// The how-to video at the top of a help article (issue #1098, ADR-162). The recorder (src/help/videos/record.mjs) writes the
// videos to public/help-videos and their facts and transcripts to manifest.json. The video is a static file outside the offline
// precache: nothing of it loads until the person taps play (preload none), it never plays by itself, it plays inside the page on a
// phone (playsInline), and it carries its captions track, a title and the transcript under it. Each step's caption is in the
// picture (ADR-183), so the track is off until a person or their screen reader turns it on (never shown twice). With no network neither the
// video nor its poster can load (they are not saved for offline), so the block shows the "needs the internet" line and the
// transcript, which is part of the app (issue #1105), in place of an empty poster box.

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
      <video
        className="help-video-player"
        controls
        playsInline
        preload="none"
        poster={videoFile(articleId, 'jpg', video.version)}
        width={video.width}
        height={video.height}
        style={{ '--shape': video.width / video.height } as CSSProperties}
        title={video.title}
        aria-describedby={transcriptId}
      >
        <source src={videoFile(articleId, 'mp4', video.version)} type="video/mp4" />
        <track kind="captions" src={videoFile(articleId, 'vtt', video.version)} srcLang="en" label="English" />
      </video>
      <figcaption className="help-video-caption">
        Video: {video.title}, {videoLength(video.seconds)}. Tap to play. It needs the internet.
      </figcaption>
      {transcript}
    </figure>
  );
}
