import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { webkit } from 'playwright';
import { it } from 'vitest';

// Temporary (#1519): the same steps with a bare worker and none of this app's code, to tell a fault of the browser from one of ours.
const cap = <T,>(p: Promise<T>, ms = 8000) => Promise.race([p, new Promise<string>((r) => setTimeout(() => r('HUNG'), ms))]).catch((e: unknown) => String(e).split('\n')[0]);
it.each([1, 2, 3, 4, 5, 6])('control %s', async (n) => {
  let v = 1;
  const server = createServer((q, r) => {
    const js = q.url === '/sw.js';
    r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', 'cache-control': 'no-cache' });
    r.end(js ? `/*${v}*/self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',(e)=>e.waitUntil(self.clients.claim()));` : "<title>t</title><script>navigator.serviceWorker.register('/sw.js')</script>");
  });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/`;
  const browser = await webkit.launch();
  const context = await browser.newContext();
  const first = await context.newPage();
  const update = (page: typeof first) => cap(page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); return 'updated'; }));
  const said = [await cap(first.goto(url).then(() => 'ok')), await cap(first.waitForFunction(() => navigator.serviceWorker.controller !== null).then(() => 'controlled'))];
  await first.close();
  const page = await context.newPage();
  said.push(await cap(page.goto(url).then(() => 'new tab ok')));
  for (v = 2; v < 5; v++) said.push(`${v} ${await update(page)}`, await cap(page.reload().then(() => 'reload ok')), `again ${await update(page)}`);
  console.log(`control ${n}: ${said.join(', ')}`);
  void browser.close();
  server.closeAllConnections();
  server.close();
}, 150_000);
