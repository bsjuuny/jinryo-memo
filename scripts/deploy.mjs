/**
 * deploy.mjs — 정적 빌드(out/)를 Cafe24 에 SFTP 로만 올린다(평문 FTP 는 쓰지 않는다).
 * 전제: npm run build 를 먼저 실행. 접속 정보(CAFE24_FTP_*)는 공용 금고에서 읽는다.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCHEDULER_LIB = 'C:/github/scheduler/lib';
export const SERVER_DIR = '/www/jinryo-memo';
const LOCAL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');

export async function deploy({ upload, env, localDir = LOCAL_DIR }) {
  const { CAFE24_FTP_HOST: host, CAFE24_FTP_USER: user, CAFE24_FTP_PASS: password } = env;
  if (!host || !user || !password) throw new Error('CAFE24_FTP_HOST / USER / PASS 가 없습니다.');
  if (!existsSync(path.join(localDir, 'index.html'))) throw new Error('out/index.html 이 없습니다. 먼저 npm run build 를 실행하세요.');
  // exclude 를 주면 공용 모듈은 평문 FTP 로 넘어가지 않는다(SFTP 전용).
  await upload({ host, user, password, localDir, serverDir: SERVER_DIR, exclude: ['Thumbs.db', '.DS_Store'] });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const scheduler = (file) => import(pathToFileURL(`${SCHEDULER_LIB}/${file}`).href);
    (await scheduler('secrets.mjs')).useSecretsOverride('scheduler/.env.local');
    const { uploadDirWithFallback } = await scheduler('ftp.mjs');
    await deploy({ upload: uploadDirWithFallback, env: process.env });
    console.log(`업로드 완료: ${SERVER_DIR}`);
  } catch (err) {
    console.error('업로드 실패:', err.message);
    process.exit(1);
  }
}
