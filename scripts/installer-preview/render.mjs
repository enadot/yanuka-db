// Builds a stand-in of the Windows installer from our NSIS template in a few
// seconds, without Rust or the app: Tauri's handlebars fields get preview
// values, the app is a tiny dummy exe, and the nsis_tauri_utils plugin calls
// are stubbed. Only for looking at the installer's screens (CI uploads
// screenshots, see .github/workflows/installer-preview.yml); the real
// installer is built by `tauri build`.
//
//   node scripts/installer-preview/render.mjs <out-dir> <dummy.exe> <tauri-nsis-dir>
//
// <tauri-nsis-dir> holds Tauri's utils.nsh and FileAssociation.nsh, which the
// template includes by bare name (the workflow downloads them).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [outDir, payload, tauriNsis] = process.argv.slice(2).map((p) => resolve(p));
if (!outDir || !payload || !tauriNsis) {
  console.error('usage: render.mjs <out-dir> <dummy.exe> <tauri-nsis-dir>');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '../..');
const tauri = join(root, 'apps/desktop/src-tauri');
const win = join(tauri, 'windows');
const conf = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));
const nsis = conf.bundle.windows.nsis;

// 1 is the plugin's "not found / newer" answer: the app is not running, and
// any installed copy is older.
const stub = (text) => text.replace(/nsis_tauri_utils::(\w+)[^\n]*/g, 'Push 1 ; preview stub: $1');

// Windows checkouts may have CRLF line endings; the patterns below expect LF.
let s = readFileSync(join(tauri, nsis.template), 'utf8').replace(/\r\n/g, '\n');
s = s.replace(
  /\{\{#each languages\}\}[\s\S]*?\{\{\/each\}\}/,
  nsis.languages.map((l) => `!insertmacro MUI_LANGUAGE "${l}"`).join('\n'),
);
s = s.replace(
  /\{\{#each language_files\}\}[\s\S]*?\{\{\/each\}\}/,
  Object.values(nsis.customLanguageFiles)
    .map((f) => `!include "${join(tauri, f)}"`)
    .join('\n'),
);
s = s.replace(/\{\{#if signed_plugins_path\}\}[\s\S]*?\{\{\/if\}\}/, '');
s = s.replace(
  /\{\{#if installer_hooks\}\}[\s\S]*?\{\{\/if\}\}/,
  `!include "${join(tauri, nsis.installerHooks)}"`,
);
// resources, binaries, file associations, deep links: none in the preview
s = s.replace(/\{\{#each [\s\S]*?\{\{\/each\}\}/g, '');
s = s.replace(/^\s*\{\{\/each\}\}\s*$/gm, '');

const values = {
  compression: 'zlib',
  manufacturer: 'yanuka',
  product_name: conf.productName,
  version: conf.version,
  version_with_build: `${conf.version}.0`,
  homepage: '',
  install_mode: nsis.installMode,
  license: '',
  installer_icon: join(tauri, nsis.installerIcon),
  sidebar_image: '',
  header_image: nsis.headerImage ? join(tauri, nsis.headerImage) : '',
  uninstaller_icon: '',
  uninstaller_header_image: '',
  main_binary_name: conf.mainBinaryName,
  main_binary_path: payload,
  bundle_id: conf.identifier,
  copyright: '',
  out_file: join(outDir, 'preview-setup.exe'),
  arch: 'x64',
  additional_plugins_path: join(outDir, 'plugins'),
  allow_downgrades: 'true',
  display_language_selector: 'false',
  install_webview2_mode: 'skip',
  webview2_installer_args: '',
  webview2_bootstrapper_path: '',
  webview2_installer_path: '',
  minimum_webview2_version: '',
  uninstaller_sign_cmd: '',
  estimated_size: '1000',
  start_menu_folder: '',
};
// The dummy payload installs in an instant; slow the install section down so
// the progress page can be photographed half way.
const slow = Array.from(
  { length: 40 },
  (_, i) => `  DetailPrint "resources\\semantic\\model-${i}.bin"\n  Sleep 120`,
).join('\n');
s = s.replace(
  'Section Install\n  SetOutPath $INSTDIR\n',
  `Section Install\n  SetOutPath $INSTDIR\n${slow}\n`,
);
if (!s.includes('model-39.bin')) throw new Error('Install section not found');
s = s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));
const left = [...new Set(s.match(/\{\{[^}]*\}\}/g) ?? [])].filter((m) => m !== '{{product_name}}');
if (left.length) {
  console.error('unrendered template fields:', left);
  process.exit(1);
}

mkdirSync(join(outDir, 'plugins'), { recursive: true });
writeFileSync(join(outDir, 'installer.nsi'), stub(s));
for (const f of ['utils.nsh', 'FileAssociation.nsh']) {
  writeFileSync(join(outDir, f), stub(readFileSync(join(tauriNsis, f), 'utf8')));
}
console.log(`wrote ${join(outDir, 'installer.nsi')}`);
