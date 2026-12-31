import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedFfmpegPath = undefined;

async function findFfmpeg() {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(cmd, ['ffmpeg'], { timeout: 3000 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim() || '';
    cachedFfmpegPath = first || null;
  } catch {
    cachedFfmpegPath = null;
  }
  return cachedFfmpegPath;
}

/**
 * Optional server-side ultra-compression using ffmpeg if installed.
 * Targets ~160 kbps VP9 video (max 640px wide, 10fps) + 20 kbps mono Opus speech.
 * Gracefully keeps the already browser-compressed upload when ffmpeg is absent.
 */
export async function compressRecordingFile(absPath) {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg || !fs.existsSync(absPath)) {
    const size = fs.existsSync(absPath) ? fs.statSync(absPath).size : 0;
    return { absPath, filename: path.basename(absPath), sizeBytes: size, serverCompressed: false };
  }

  const origSize = fs.statSync(absPath).size;
  const dir = path.dirname(absPath);
  const base = path.basename(absPath, path.extname(absPath));
  const outFilename = `${base}-cmp.webm`;
  const outPath = path.join(dir, outFilename);

  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-i', absPath,
        '-vf', "scale='min(640,iw)':-2",
        '-r', '10',
        '-c:v', 'libvpx-vp9',
        '-crf', '42',
        '-b:v', '160k',
        '-maxrate', '200k',
        '-bufsize', '400k',
        '-deadline', 'realtime',
        '-cpu-used', '6',
        '-c:a', 'libopus',
        '-b:a', '20k',
        '-ac', '1',
        '-ar', '16000',
        '-movflags', '+faststart',
        outPath,
      ],
      { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }
    );

    if (fs.existsSync(outPath)) {
      const newSize = fs.statSync(outPath).size;
      if (newSize > 0 && newSize < origSize) {
        try {
          fs.unlinkSync(absPath);
        } catch {}
        return { absPath: outPath, filename: outFilename, sizeBytes: newSize, serverCompressed: true };
      }
      try {
        fs.unlinkSync(outPath);
      } catch {}
    }
  } catch {
    if (fs.existsSync(outPath)) {
      try {
        fs.unlinkSync(outPath);
      } catch {}
    }
  }

  return { absPath, filename: path.basename(absPath), sizeBytes: origSize, serverCompressed: false };
}
