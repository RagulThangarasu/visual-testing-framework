import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from '../lib/errors.ts';
import { createService, type Options } from './service.ts';
import { zip } from './zip.ts';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const PLUGIN_DIR = fileURLToPath(new URL('../figma-plugin/', import.meta.url));
const PLUGIN_FILES = ['manifest.json', 'code.js', 'ui.html'];
const ASSETS: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/hashout-logo.svg': ['hashout-logo.svg', 'image/svg+xml'],
};
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** The report is a single page of text and embedded pictures: it may run nothing. */
const REPORT_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new InputError('The upload is too large', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = 100_000): Promise<unknown> {
  const text = (await readBody(req, limit)).toString();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new InputError('Request is not valid JSON');
  }
}

/**
 * The app has no sign-in, so it must only serve this computer. These checks stop
 * other websites open in the same browser from reading or changing anything.
 */
function guard(req: IncomingMessage) {
  const port = req.socket.localPort;
  const host = req.headers.host ?? '';
  // A different Host means another domain was pointed at 127.0.0.1 (DNS rebinding).
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new InputError('Forbidden host', 403);
  if (req.method === 'GET' || req.method === 'HEAD') return;
  // A custom header cannot be sent cross-origin without permission, which is never given.
  if (req.headers['x-visual-compare'] !== '1') throw new InputError('Forbidden request', 403);
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) throw new InputError('Forbidden origin', 403);
}

export function createApp(options: Options = {}) {
  const service = createService(options);
  /** Changes on every start, so an open screen knows when it is out of date. */
  const instance = randomUUID();
  // Read once, so the screens always belong to the server that is running. Reading
  // them per request let updated screens call an older server after a code change.
  const assets = new Map(
    Object.entries(ASSETS).map(([route, [file, type]]) => [route, { type, body: readFileSync(path.join(UI_DIR, file)) }]),
  );

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /api/config':
        return { ...service.config(), instance };
      case 'GET /api/typography':
        return service.typography();
      case 'POST /api/typography':
        return service.importTypography(await readJson(req));
      case 'POST /api/typography/file':
        return service.importTypographyFile(await readJson(req, 150_000_000), url.searchParams.get('link') ?? undefined);
      case 'POST /api/typography/reveal':
        return service.revealTypography();
      case 'GET /api/storage':
        return service.storage();
      case 'POST /api/storage/clear':
        return service.clear(await readJson(req));
      case 'DELETE /api/typography':
        return service.removeTypography();
      case 'POST /api/export':
        return service.startExport(await readJson(req));
      case 'GET /api/export/job':
        return service.job(url.searchParams.get('id') ?? '');
      case 'POST /api/export/file':
        return service.importFile(await readJson(req, 150_000_000), url.searchParams.get('link') ?? undefined);
      case 'GET /api/exports':
        return service.exports();
      case 'GET /api/export':
        return service.exportSummary(url.searchParams.get('id') ?? '');
      case 'GET /api/export/components':
        return service.components(url.searchParams.get('id') ?? '', url.searchParams.get('page') ?? undefined);
      case 'PUT /api/design':
        return service.saveDesign(
          url.searchParams.get('export') ?? '',
          url.searchParams.get('frame') ?? '',
          await readBody(req, 40_000_000),
        );
      case 'DELETE /api/design':
        return service.clearDesign(url.searchParams.get('export') ?? '', url.searchParams.get('frame') ?? '');
      case 'GET /api/pages':
        return service.pages();
      case 'DELETE /api/pages':
        return service.removePage(url.searchParams.get('export') ?? '', url.searchParams.get('page') ?? '');
      case 'POST /api/pages/restore':
        return service.restorePage(await readJson(req));
      case 'GET /api/export/files':
        return service.pageFiles(url.searchParams.get('id') ?? '', url.searchParams.get('page') ?? '');
      case 'DELETE /api/export/design':
        return service.removeDesign(url.searchParams.get('id') ?? '', url.searchParams.get('frame') ?? '');
      case 'PUT /api/export/layers':
        return service.replaceLayers(url.searchParams.get('id') ?? '', url.searchParams.get('frame') ?? '', await readJson(req, 150_000_000));
      case 'POST /api/export/update': {
        // Asks Figma again for one design, keeping its image.
        const body = (await readJson(req)) as { exportId?: unknown; frameId?: unknown; token?: unknown };
        const link = service.figmaLink(String(body?.exportId), body?.frameId);
        return service.startExport({ link, token: body?.token, refresh: true });
      }
      case 'POST /api/export/reveal':
        return service.revealFolder(await readJson(req));
      case 'POST /api/states/approve':
        return service.approve(await readJson(req));
      case 'DELETE /api/states':
        return service.resetApprovals(url.searchParams.get('export') ?? '', url.searchParams.get('page') ?? '');
      case 'POST /api/pages/combine':
        return service.combinePages(await readJson(req));
      case 'GET /api/results':
        return service.results();
      case 'POST /api/pages/validate':
        return service.validatePages(await readJson(req));
      case 'POST /api/figma/connect':
        return service.connect(await readJson(req));
      case 'POST /api/figma/pages':
        return service.figmaPages(await readJson(req));
      case 'DELETE /api/figma/token':
        return service.forgetToken();
      case 'POST /api/validate':
        return service.validate(await readJson(req));
      case 'POST /api/versus':
        return service.versus(await readJson(req));
      case 'POST /api/picture/check':
        return service.checkPictures(await readJson(req, 170_000_000));
      case 'POST /api/components/stories':
        return service.findStories(await readJson(req));
      case 'POST /api/components/run':
        return service.startComponents(await readJson(req));
      case 'PUT /api/design/extra':
        return service.addPicture(url.searchParams.get('export') ?? '', await readBody(req, 40_000_000), {
          name: url.searchParams.get('name') ?? undefined,
          width: Number(url.searchParams.get('width')) || undefined,
          device: url.searchParams.get('device') ?? undefined,
          page: url.searchParams.get('page') ?? undefined,
        });
      case 'DELETE /api/design/extra':
        return service.removePicture(url.searchParams.get('export') ?? '', url.searchParams.get('frame') ?? '');
      case 'GET /api/suite':
        return service.suite(url.searchParams.get('id') ?? '');
      case 'POST /api/review':
        return service.review(await readJson(req));
      case 'GET /api/github':
        return service.github.status();
      case 'POST /api/github/connect':
        return service.github.connect(await readJson(req));
      case 'DELETE /api/github':
        return service.github.forget();
      case 'POST /api/github/sign-in':
        return service.github.signIn(await readJson(req));
      case 'DELETE /api/github/sign-in':
        return service.github.cancelSignIn();
      case 'GET /api/github/repos':
        return service.github.repos();
      case 'GET /api/github/open':
        return service.github.open();
      case 'POST /api/github/repo':
        return service.github.choose(await readJson(req));
      case 'GET /api/github/pulls':
        return service.github.pulls();
      case 'GET /api/github/pull':
        return service.github.pull(Number(url.searchParams.get('number')));
      case 'POST /api/github/designs':
        return service.githubDesigns(await readJson(req));
      case 'POST /api/github/check':
        return service.githubCheck(await readJson(req));
      case 'POST /api/github/review':
        return service.githubReview(await readJson(req));
      case 'GET /api/run':
        return service.run(url.searchParams.get('id') ?? '');
      default:
        throw new InputError('Not found', 404);
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, type: string, body: string | Buffer, saveAs?: string, policy?: string) => {
      const disposition = saveAs ? { 'content-disposition': saveAs } : {};
      const override = policy ? { 'content-security-policy': policy } : {};
      res.writeHead(status, { ...SECURITY_HEADERS, ...override, 'content-type': type, ...disposition });
      res.end(body);
    };
    try {
      guard(req);
      const url = new URL(req.url ?? '/', 'http://localhost');
      const asset = assets.get(url.pathname);
      if (asset && req.method === 'GET') return send(200, asset.type, asset.body);
      if (url.pathname === '/api/evidence' && req.method === 'GET') {
        const query = url.searchParams;
        const found = service.evidenceImage(query.get('id') ?? '', query.get('kind') ?? '', Number(query.get('n')), query.get('state') ?? '');
        return send(200, found.type, found.data);
      }
      if (url.pathname === '/api/plugin.zip' && req.method === 'GET') {
        const files = PLUGIN_FILES.map((name) => ({ name: `visual-compare-plugin/${name}`, data: readFileSync(path.join(PLUGIN_DIR, name)) }));
        return send(200, 'application/zip', zip(files), 'attachment; filename="visual-compare-plugin.zip"');
      }
      if (url.pathname === '/api/image' && req.method === 'GET') {
        const image = service.image(url.searchParams.get('kind') ?? '', url.searchParams.get('id') ?? '');
        return send(200, 'image/png', image);
      }
      const id = url.searchParams.get('id') ?? '';
      if (url.pathname === '/api/typography/file' && req.method === 'GET') {
        const name = url.searchParams.get('name') ?? '';
        const data = service.typographyFile(name);
        const saveAs = url.searchParams.has('download') ? `attachment; filename*=UTF-8''${encodeURIComponent(name.split('/').pop()!)}` : undefined;
        return send(200, name.endsWith('.png') ? 'image/png' : 'application/json; charset=utf-8', data, saveAs);
      }
      if (url.pathname === '/api/export/zip' && req.method === 'GET') {
        const archive = service.exportZip(id);
        // The plain name is for old clients; filename* carries any characters.
        const named = `attachment; filename="figma-export.zip"; filename*=UTF-8''${encodeURIComponent(id)}.zip`;
        return send(200, 'application/zip', archive, named);
      }
      if (url.pathname === '/api/export/file' && req.method === 'GET') {
        const file = url.searchParams.get('path') ?? '';
        const data = service.exportFile(id, file);
        // Shown as data, never run: only JSON and PNG are opened in the browser.
        if (file.endsWith('.json')) return send(200, 'application/json; charset=utf-8', data);
        if (file.endsWith('.png')) return send(200, 'image/png', data);
        return send(200, 'application/octet-stream', data, 'attachment');
      }
      if (url.pathname === '/api/export/image' && req.method === 'GET') {
        return send(200, 'image/png', service.designImage(id, url.searchParams.get('frame') ?? ''));
      }
      if (url.pathname === '/api/suite/zip' && req.method === 'GET') {
        return send(200, 'application/zip', await service.suiteZip(id), 'attachment; filename="visual-check-results.zip"');
      }
      if (url.pathname === '/api/suite/report' && req.method === 'GET') {
        if (url.searchParams.has('view')) {
          return send(200, 'text/html; charset=utf-8', await service.suiteReport(id, 'html'), undefined, REPORT_POLICY);
        }
        return send(200, 'application/pdf', await service.suiteReport(id, 'pdf'), 'attachment; filename="cross-browser-report.pdf"');
      }
      if (url.pathname === '/api/report/business' && req.method === 'GET') {
        const page = service.businessReport(id);
        if (url.searchParams.has('view')) return send(200, 'text/html; charset=utf-8', page, undefined, REPORT_POLICY);
        return send(200, 'text/html; charset=utf-8', page, 'attachment; filename="design-check-report.html"');
      }
      if (url.pathname === '/api/report/pdf' && req.method === 'GET') {
        return send(200, 'application/pdf', await service.reportFile(id, 'pdf'), 'attachment; filename="design-check-report.pdf"');
      }
      if (url.pathname === '/api/report/image' && req.method === 'GET') {
        return send(200, 'image/png', await service.reportFile(id, 'image'), 'attachment; filename="design-check-summary.png"');
      }
      if (url.pathname === '/api/report/values' && req.method === 'GET') {
        return send(200, 'text/csv; charset=utf-8', service.valuesCsv(id), 'attachment; filename="checked-values.csv"');
      }
      if (url.pathname === '/api/report' && req.method === 'GET') {
        return send(200, 'application/json', JSON.stringify(service.report(id), null, 2), 'attachment; filename="validation-report.json"');
      }
      send(200, 'application/json', JSON.stringify((await api(req, url)) ?? {}));
    } catch (error) {
      const expected = error instanceof InputError;
      if (!expected) console.error(error);
      send(
        expected ? error.status : 500,
        'application/json',
        JSON.stringify({ error: expected ? error.message : 'Something went wrong. See the terminal for details' }),
      );
    }
  }

  const server = createServer((req, res) => void handle(req, res));
  return {
    service,
    /**
     * Listens on this computer only. Port 0 picks a free port. Inside a container the address must be wider
     * (HOST=0.0.0.0) for the published port to reach it; publish it on 127.0.0.1 only, as the README shows.
     */
    listen: (port: number, host = '127.0.0.1') =>
      new Promise<string>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const address = server.address() as { port: number };
          resolve(`http://127.0.0.1:${address.port}`);
        });
      }),
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await service.close();
    },
  };
}
