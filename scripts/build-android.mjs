// Build the signed release Android APK:
// 1. type-check the client and make the lightweight web bundle
// 2. copy it into android/app/src/main/assets/www
// 3. create a local release keystore + keystore.properties once (both git-ignored)
// 4. run Gradle assembleRelease and copy the APK to artifacts/ and the client's download folder
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runNode = (args) => {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

runNode([join(root, 'node_modules/typescript/bin/tsc'), '-p', 'packages/client/tsconfig.json']);
runNode([join(root, 'scripts/build-light.mjs')]);
runNode([join(root, 'scripts/build-android-assets.mjs')]);

// --- Release signing (generated once, kept locally and git-ignored) ---------
const androidDir = join(root, 'android');
const keystoreDir = join(androidDir, 'keystore');
const keystoreFile = join(keystoreDir, 'magic-tcg-release.jks');
const propsFile = join(androidDir, 'keystore.properties');

if (!existsSync(keystoreFile) || !existsSync(propsFile)) {
  mkdirSync(keystoreDir, { recursive: true });
  let alias = 'magictcg';
  let password = randomBytes(18).toString('base64url');
  if (existsSync(propsFile)) {
    const existing = Object.fromEntries(
      readFileSync(propsFile, 'utf8').split(/\r?\n/)
        .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
        .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
    );
    if (existing.keyAlias) alias = existing.keyAlias;
    if (existing.storePassword) password = existing.storePassword;
  }
  const javaHome = process.env.JAVA_HOME || '';
  const candidate = join(javaHome, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool');
  const keytool = javaHome && existsSync(candidate) ? candidate : 'keytool';
  console.log('Generating a release signing key (stored locally in android/keystore)...');
  const kt = spawnSync(keytool, [
    '-genkeypair', '-v',
    '-keystore', keystoreFile,
    '-alias', alias,
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass', password, '-keypass', password,
    '-dname', 'CN=Magic TCG Fan App, OU=Local, O=Magic TCG, L=Local, S=Local, C=US',
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (kt.status !== 0) {
    console.error('keytool failed. Make sure JAVA_HOME points to a JDK (11+).');
    process.exit(kt.status ?? 1);
  }
  writeFileSync(propsFile, [
    '# Local release signing key - keep this file and android/keystore/ safe.',
    '# Future APK updates must be signed with the same key.',
    'storeFile=keystore/magic-tcg-release.jks',
    `storePassword=${password}`,
    `keyAlias=${alias}`,
    `keyPassword=${password}`,
    '',
  ].join('\n'));
}

const gradle = process.platform === 'win32'
  ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'gradlew.bat assembleRelease --no-daemon'], { cwd: androidDir, stdio: 'inherit' })
  : spawnSync('./gradlew', ['assembleRelease', '--no-daemon'], { cwd: androidDir, stdio: 'inherit' });
if (gradle.status !== 0) process.exit(gradle.status ?? 1);

const apk = join(androidDir, 'app/build/outputs/apk/release/app-release.apk');
if (!existsSync(apk)) {
  console.error('Gradle finished but the release APK was not found at ' + apk);
  process.exit(1);
}
const artifacts = join(root, 'artifacts');
mkdirSync(artifacts, { recursive: true });
copyFileSync(apk, join(artifacts, 'MagicTCG-Android.apk'));
for (const dir of [join(root, 'packages/client/public/download'), join(root, 'packages/client/dist/download')]) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(apk, join(dir, 'MagicTCG-Android.apk'));
}
console.log('Release APK ready: artifacts/MagicTCG-Android.apk and packages/client/public/download/MagicTCG-Android.apk');
