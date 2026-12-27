import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as bundle } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const MARK = '//==PROGRAM==';

// 더블클릭하면 열리는 파일 하나. 어사이드에 들어 있는 Node로 돌리므로 따로 설치할 것이 없다.
async function connectorFile({ apiUrl, siteUrl }) {
  const { outputFiles } = await bundle({
    entryPoints: [join(root, 'connector/main.js')], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20',
    define: { API_URL: JSON.stringify(apiUrl), SITE_URL: JSON.stringify(siteUrl) },
  });
  const head = `@echo off
chcp 65001 >nul
title Geulgam connector
set "SELF=%~f0"
set "NODE=%USERPROFILE%\\.aside\\runtime\\node\\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" -e "const s=require('fs').readFileSync(process.env.SELF,'utf8');new Function('require',s.slice(s.lastIndexOf('//'+'==PROGRAM==')))(require)" -- %*
echo.
pause
exit /b
`;
  return head.replace(/\n/g, '\r\n') + `${MARK}\n${outputFiles[0].text}`;
}

export async function buildSite({ out, apiUrl, siteUrl, connectorApiUrl = apiUrl }) {
  rmSync(out, { recursive: true, force: true });
  cpSync(join(root, 'site'), out, { recursive: true });
  writeFileSync(join(out, 'config.js'), `export const API_URL = ${JSON.stringify(apiUrl)};\n`);
  mkdirSync(join(out, 'download'));
  writeFileSync(join(out, 'download/geulgam-connector.cmd'), await connectorFile({ apiUrl: connectorApiUrl, siteUrl }));
  const digest = createHash('sha256');
  for (const name of readdirSync(out).filter((file) => /\.(js|css|html|webmanifest)$/.test(file)).sort()) digest.update(readFileSync(join(out, name)));
  const sw = join(out, 'sw.js');
  writeFileSync(sw, readFileSync(sw, 'utf8').replace('geulgam-dev', `geulgam-${digest.digest('hex').slice(0, 12)}`));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { API_URL, SITE_URL } = process.env;
  if (!API_URL || !SITE_URL) throw new Error('API_URL과 SITE_URL이 필요해요.');
  await buildSite({ out: join(root, 'dist'), apiUrl: API_URL.replace(/\/+$/, ''), siteUrl: SITE_URL.replace(/\/+$/, '') });
  console.log('dist 폴더에 만들었어요.');
}
