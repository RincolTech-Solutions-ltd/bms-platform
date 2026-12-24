import type { ReactNode } from 'react';

// The pictures beside the iPhone install steps (issue #448): our own simple drawings of the part of Safari each step is about,
// not screenshots and not Apple artwork. Like src/components/illustrations.tsx they carry no colour of their own: the classes in
// src/app/ui/illustrations.css paint them from the tokens, so they follow the light and dark themes and the business's colour.
// Each one is an image with a short label that describes the drawing, not the step, so a screen reader does not read a step twice;
// the words of the step stay beside it. The 100 unit viewBox is drawn at 104px, so the 11 unit labels read at about 11px.

function Picture({ label, height = 76, children }: { label: string; height?: number; children: ReactNode }) {
  return (
    <svg className="ill ios-step-pic" viewBox={`0 0 100 ${height}`} role="img" aria-label={label}>
      {children}
    </svg>
  );
}

/** Safari in a normal tab: the address bar at the foot of a light page, no Private label. */
export const safariTab = (
  <Picture label="Picture: Safari with a normal tab open.">
    <rect className="ill-surface" x="16" y="2" width="68" height="72" rx="10" />
    <path className="ill-line" d="M26 16h48M26 26h34M26 36h40" />
    <rect className="ill-tint" x="22" y="48" width="56" height="18" rx="9" />
    <path className="ill-accent-line" d="M30 57h3" />
    <text className="ill-text" x="39" y="61">
      bms
    </text>
  </Picture>
);

/** The bottom toolbar, Share (the square with an arrow) ringed, and above it the address bar with the ⋯ button beside it, ringed
 * too: since iOS 26 Share is behind ⋯ unless the person chose another tab layout (Apple's iPhone User Guide). */
export const shareButton = (
  <Picture label="Picture: Safari's Share button and the ⋯ button beside the address, both ringed. On an iPad, Share is at the top right.">
    <rect className="ill-surface" x="2" y="6" width="96" height="64" rx="10" />
    <rect className="ill-tint" x="8" y="12" width="66" height="18" rx="9" />
    <text className="ill-text" x="16" y="25">
      bms
    </text>
    <circle className="ill-accent-ring" cx="85" cy="21" r="9" />
    <path className="ill-accent-line" d="M81 21h.1M85 21h.1M89 21h.1" />
    <path className="ill-line ill-thin" d="M14 47l-4 5 4 5M26 47l4 5-4 5M76 46h10v10H76z" />
    <circle className="ill-accent-ring" cx="50" cy="52" r="11" />
    <path className="ill-accent-line ill-thin" d="M47 49h-3v9h12v-9h-3M50 54V43M46.5 46.5l3.5-3.5 3.5 3.5" />
  </Picture>
);

/**
 * The share sheet's Add to Home Screen row picked out, and View More in a frame of its own under it, because on some iPhones
 * the row is only found behind View More, so the two are not always seen together.
 */
export const addToHomeScreen = (
  <Picture label="Picture: Add to Home Screen, ringed, and View More as a second place to look." height={84}>
    <rect className="ill-surface" x="2" y="2" width="96" height="46" rx="10" />
    <rect className="ill-accent-ring" x="8" y="8" width="84" height="34" rx="6" />
    <text className="ill-text ill-text-strong" x="50" y="22" textAnchor="middle">
      Add to
    </text>
    <text className="ill-text ill-text-strong" x="50" y="35" textAnchor="middle">
      Home Screen
    </text>
    <rect className="ill-surface ill-dashed" x="2" y="56" width="96" height="26" rx="8" />
    <text className="ill-text" x="10" y="73">
      or View More
    </text>
    <path className="ill-line ill-thin" d="M86 64l4 5-4 5" />
  </Picture>
);

/** Chrome on an iPhone or iPad: the address bar with Share (the square with an arrow) ringed at its right end. */
export const chromeShare = (
  <Picture label="Picture: Chrome's Share button, ringed, at the right end of the address bar.">
    <rect className="ill-surface" x="2" y="6" width="96" height="64" rx="10" />
    <rect className="ill-tint" x="8" y="13" width="84" height="26" rx="13" />
    <text className="ill-text" x="18" y="30">
      bms
    </text>
    <circle className="ill-accent-ring" cx="78" cy="26" r="11" />
    <path className="ill-accent-line ill-thin" d="M75 23h-3v9h12v-9h-3M78 28V17M74.5 20.5l3.5-3.5 3.5 3.5" />
    <path className="ill-line" d="M14 50h62M14 60h44" />
  </Picture>
);

/** Chrome on Android: the three dots at the right of the address bar, ringed, and the menu under them. */
export const chromeMenu = (
  <Picture label="Picture: Chrome's three dots, ringed, at the top right, and its menu.">
    <rect className="ill-surface" x="2" y="2" width="96" height="72" rx="10" />
    <rect className="ill-tint" x="8" y="9" width="62" height="18" rx="9" />
    <text className="ill-text" x="16" y="22">
      bms
    </text>
    <circle className="ill-accent-ring" cx="84" cy="18" r="10" />
    <path className="ill-accent-line" d="M84 13v.1M84 18v.1M84 23v.1" />
    <rect className="ill-surface ill-thin" x="34" y="36" width="58" height="32" rx="6" />
    <path className="ill-line" d="M42 45h40" />
    <text className="ill-text ill-text-strong" x="42" y="62">
      Install
    </text>
  </Picture>
);

/** The last sheet: the Add button at the top right, the new icon, and the Open as Web App switch, on. */
export const addButton = (
  <Picture label="Picture: the Add button, ringed, at the top right, the new icon, and the Open as Web App switch turned on.">
    <rect className="ill-surface" x="2" y="2" width="96" height="72" rx="10" />
    <rect className="ill-accent-ring" x="64" y="6" width="30" height="18" rx="6" />
    <text className="ill-text ill-text-accent" x="79" y="19" textAnchor="middle">
      Add
    </text>
    <rect className="ill-primary" x="10" y="8" width="20" height="20" rx="5" />
    <rect className="ill-tint" x="6" y="36" width="88" height="32" rx="6" />
    <text className="ill-text ill-text-strong" x="12" y="50">
      Open as
    </text>
    <text className="ill-text ill-text-strong" x="12" y="62">
      Web App
    </text>
    <rect className="ill-accent" x="66" y="45" width="24" height="14" rx="7" />
    <circle className="ill-surface ill-thin" cx="83" cy="52" r="6" />
  </Picture>
);
