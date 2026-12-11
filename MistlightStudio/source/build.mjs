import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { supportPmxEncoding } from './pmx-encoding.mjs';

const source = new URL('.', import.meta.url);
const result = await build({
  entryPoints: [fileURLToPath(new URL('app.js', source))],
  plugins: [{
    name: 'pmx-encoding',
    setup(builder) {
      builder.onLoad({filter: /mmdparser\.module\.js$/}, async ({path}) => ({
        contents: supportPmxEncoding(await readFile(path, 'utf8')), loader: 'js'
      }));
    }
  }],
  loader: {'.png':'binary','.mistpack': 'binary','.mistassets':'binary'},
  target: 'chrome100', minify: true, bundle: true, write: false, legalComments: 'inline'
});
const layout = await readFile(new URL('layout.html', source), 'utf8');
const notices = await readFile(new URL('../THIRD_PARTY.txt', source), 'utf8');
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile(new URL('../雾灯角色工作室.html', source),
  layout.replace('/* APP_BUNDLE */', () => '/* ' + notices + ' */\n' + js));
