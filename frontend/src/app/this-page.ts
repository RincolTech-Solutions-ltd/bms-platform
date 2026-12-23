// What the page knows of its own build, and how it asks a service worker something (#1425).

/** The build of the page that is open: the mark vite.config.ts writes into index.html; empty in development. */
export const pageBuild = (): string =>
  typeof document === 'undefined' ? '' : (document.querySelector('meta[name="bms-build"]')?.getAttribute('content') ?? '');

/** `asked`'s answer, or `otherwise` when it fails or takes longer than `ms`. */
export function within<T>(asked: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(otherwise), Math.max(0, ms));
    const done = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    asked.then(done, () => done(otherwise));
  });
}

/** Asks a worker something and waits for its one answer; null when it does not answer (a worker from before #1425). */
export function askWorker<T>(worker: ServiceWorker | null | undefined, message: object, ms: number): Promise<T | null> {
  if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(null);
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise<T | null>((resolve) => {
    port1.onmessage = (event: MessageEvent<T>) => resolve(event.data);
    worker.postMessage(message, [port2]);
  });
  return within(answer, ms, null).finally(() => port1.close());
}

let reading = 0;
let quietSince = 0;

/** Counts a request of the app's own while it is on its way, so what can wait keeps off the link until the page has its figures. */
export function counted<T>(asked: Promise<T>): Promise<T> {
  reading++;
  const done = () => {
    reading--;
    quietSince = Date.now();
  };
  asked.then(done, done);
  return asked;
}

/** Resolves true once no request of the app's own was on its way for `ms`, or false at `until`. */
export async function pageHasItsFigures(ms: number, until: number): Promise<boolean> {
  while (reading > 0 || Date.now() - quietSince < ms) {
    if (Date.now() >= until) return false;
    await new Promise((done) => setTimeout(done, 25));
  }
  return true;
}
