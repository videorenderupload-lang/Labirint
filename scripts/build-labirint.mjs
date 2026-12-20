import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = path.resolve(import.meta.dirname, '..');
const srcPath = path.join(rootDir, 'dist', 'index.html');
const outPath = path.join(rootDir, 'labirint.html');

if (!fs.existsSync(srcPath)) {
  console.error('Missing dist/index.html — run "npm run build" first.');
  process.exit(1);
}

const rawHtml = fs.readFileSync(srcPath, 'utf8');
const rawBytes = Buffer.from(rawHtml, 'utf8');
const gzipped = zlib.gzipSync(rawBytes, { level: 9 });
const b64 = gzipped.toString('base64');

const loaderHtml = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>3D Лабиринт</title>
    <meta name="description" content="Автономный генератор и верификатор 2D/3D лабиринтов с залами, дверями и ключами." />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        background: #0E1116;
        color: #E4E7EC;
        font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      #loader-msg {
        font-size: 14px;
        letter-spacing: 0.01em;
        opacity: 0.85;
        text-align: center;
        padding: 24px;
      }
    </style>
  </head>
  <body>
    <div id="loader-msg">Загрузка 3D Лабиринт…</div>
    <script>
      (async function () {
        var el = document.getElementById('loader-msg');
        if (typeof DecompressionStream === 'undefined') {
          el.textContent = 'Ваш браузер не поддерживает DecompressionStream (gzip). Откройте страницу в современном Chrome, Edge, Firefox или Safari.';
          return;
        }
        try {
          var b64 = "${b64}";
          var bin = atob(b64);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          var ds = new DecompressionStream('gzip');
          var stream = new Blob([bytes]).stream().pipeThrough(ds);
          var html = await new Response(stream).text();
          document.open('text/html', 'replace');
          document.write(html);
          document.close();
        } catch (err) {
          el.textContent = 'Не удалось распаковать приложение: ' + (err && err.message ? err.message : String(err));
        }
      })();
    </script>
  </body>
</html>
`;

fs.writeFileSync(outPath, loaderHtml, 'utf8');

const origKB = (rawBytes.length / 1024).toFixed(1);
const gzKB = (gzipped.length / 1024).toFixed(1);
const outKB = (Buffer.byteLength(loaderHtml, 'utf8') / 1024).toFixed(1);
const savings = ((1 - Buffer.byteLength(loaderHtml, 'utf8') / rawBytes.length) * 100).toFixed(1);
console.log(
  `Created labirint.html: ${outKB} KB (raw ${origKB} KB -> gzip ${gzKB} KB + base64 loader, -${savings}%)`
);
