import { useState } from 'react';

// For a browser that cannot install BMS, or did not offer to (issue #1520): which browser to open instead, the address to open there, and one tap to copy it.

export function OpenElsewhere({ browser, primary = false }: { browser: 'Safari' | 'Chrome'; primary?: boolean }) {
  const address = window.location.origin;
  const [said, setSaid] = useState<string | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setSaid(`Copied. Open ${browser} and paste it in the address bar.`);
    } catch {
      setSaid(`This browser did not allow the copy. Open ${browser} and type the address above.`);
    }
  }

  return (
    <div className="stack" data-testid="open-elsewhere">
      <p>
        To install BMS, open this address in <strong>{browser}</strong> and sign in there:
      </p>
      <p className="install-address">{address}</p>
      <button type="button" className={primary ? 'btn-primary btn-lg install-main' : undefined} onClick={() => void copy()}>
        Copy the link
      </button>
      {said && <p role="status">{said}</p>}
    </div>
  );
}
