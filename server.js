import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import ytdl from '@distube/ytdl-core';
import yts from 'yt-search';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const app = express();
app.use(cors());
app.use(express.json({ limit: '100kb' }));
app.use(express.static(PUBLIC_DIR));

/* ---------- deteksi perkakas opsional ---------- */

function which(bin) {
  const r = spawnSync('which', [bin], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  return null;
}

const YTDLP = which('yt-dlp') || which('youtube-dl');
const FFMPEG = which('ffmpeg');

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

function isYouTube(url) {
  try {
    const u = new URL(url);
    return YOUTUBE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withProto);
    if (!u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function safeName(text, ext) {
  const base = String(text || 'audio')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'audio';
  return `${base}.${ext}`;
}

function humanError(err) {
  const msg = String((err && err.message) || err || 'Terjadi kesalahan');
  if (/410|unavailable|not available|private video|Video unavailable/i.test(msg)) {
    return 'Media ini tidak bisa diakses (mungkin privat, dibatasi wilayah, atau sudah dihapus).';
  }
  if (/403|429|sign in|bot/i.test(msg)) {
    return 'Platform menolak permintaan otomatis saat ini. Coba lagi beberapa saat lagi.';
  }
  if (/timeout|ETIMEDOUT|socket hang up/i.test(msg)) {
    return 'Koneksi ke platform habis waktu. Coba lagi.';
  }
  return msg.slice(0, 300);
}

/* ---------- util proses ---------- */

function runJson(cmd, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('timeout'));
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      out += d.toString();
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err.trim() || `exit ${code}`));
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(new Error('Gagal membaca metadata dari platform.'));
      }
    });
  });
}

/** Salurkan stdout proses ke response HTTP, matikan proses bila klien berhenti. */
function pipeStream(proc, res, onFail) {
  let failed = false;
  const fail = (err) => {
    if (failed) return;
    failed = true;
    proc.kill('SIGKILL');
    if (onFail) onFail(err);
    else if (!res.headersSent) res.status(502).json({ error: humanError(err) });
    else res.destroy();
  };

  proc.stdout.on('data', (chunk) => {
    if (!res.write(chunk)) proc.stdout.pause();
  });
  res.on('drain', () => proc.stdout.resume());
  proc.stderr.on('data', () => {});
  proc.on('error', fail);
  proc.on('close', (code) => {
    if (code === 0 && !failed) return res.end();
    if (!failed) fail(new Error('Proses pengunduhan berhenti sebelum selesai.'));
  });
  res.on('close', () => {
    if (!res.writableEnded) proc.kill('SIGKILL');
  });
}

function pickBest(formats, predicate, score) {
  const list = formats.filter(predicate);
  if (!list.length) return null;
  return list.sort((a, b) => score(b) - score(a))[0];
}

/* ---------- routes ---------- */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    node: process.version,
    tools: {
      ytDlp: YTDLP ? path.basename(YTDLP) : null,
      ffmpeg: FFMPEG ? 'ffmpeg' : null,
    },
    platforms: {
      direct: ['YouTube'],
      viaYtDlp: YTDLP
        ? ['TikTok', 'Instagram', 'Facebook', 'X', 'Threads', 'Bilibili', 'Douyin', 'Reddit', 'SoundCloud']
        : [],
    },
    mp3: Boolean(FFMPEG),
  });
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Kata kunci pencarian kosong.' });

  try {
    const result = await yts(q);
    const items = (result.videos || []).slice(0, 12).map((v) => ({
      id: v.videoId,
      url: v.url,
      title: v.title,
      thumbnail: v.thumbnail,
      duration: v.timestamp,
      durationSeconds: v.seconds,
      author: v.author ? v.author.name : '',
      views: v.views,
      ago: v.ago,
    }));
    if (!items.length) return res.status(404).json({ error: 'Lagu tidak ditemukan. Coba kata kunci lain.' });
    res.json({ query: q, count: items.length, results: items });
  } catch (err) {
    res.status(502).json({ error: humanError(err) });
  }
});

app.get('/api/info', async (req, res) => {
  const url = normalizeUrl(req.query.url);
  if (!url) return res.status(400).json({ error: 'Link tidak valid.' });

  try {
    if (isYouTube(url)) {
      const info = await ytdl.getInfo(url);
      const audio = pickBest(
        info.formats,
        (f) => f.hasAudio && !f.hasVideo,
        (f) => Number(f.audioBitrate || 0),
      );
      const video = pickBest(
        info.formats,
        (f) => f.hasAudio && f.hasVideo,
        (f) => Number((f.height || 0) * 1000 + Number(f.audioBitrate || 0)),
      );
      return res.json({
        source: 'youtube',
        url,
        title: info.videoDetails.title,
        author: info.videoDetails.author && info.videoDetails.author.name,
        durationSeconds: Number(info.videoDetails.lengthSeconds || 0),
        thumbnail:
          (info.videoDetails.thumbnail &&
            info.videoDetails.thumbnail.thumbnails &&
            info.videoDetails.thumbnail.thumbnails.slice(-1)[0].url) ||
          `https://i.ytimg.com/vi/${info.videoDetails.videoId}/hqdefault.jpg`,
        audio: audio ? { label: `${audio.audioBitrate || '?'} kbps`, type: audio.mimeType } : null,
        video: video ? { label: video.qualityLabel || `${video.height}p`, type: video.mimeType } : null,
        downloadable: Boolean(audio || video),
      });
    }

    if (!YTDLP) {
      return res.status(501).json({
        error:
          'Link ini butuh yt-dlp yang belum terpasang di server. Pasang yt-dlp (atau pakai server dengan yt-dlp) untuk mendukung platform ini.',
      });
    }

    const meta = await runJson(YTDLP, ['-J', '--no-warnings', '--no-playlist', url]);
    const formats = Array.isArray(meta.formats) ? meta.formats : [];
    const audio = pickBest(
      formats,
      (f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'),
      (f) => Number(f.abr || f.tbr || 0),
    );
    const video = pickBest(
      formats,
      (f) => f.vcodec && f.vcodec !== 'none',
      (f) => Number(f.height || 0) * 1000 + Number(f.tbr || 0),
    );

    return res.json({
      source: meta.extractor_key ? String(meta.extractor_key).toLowerCase() : 'media',
      url,
      title: meta.title,
      author: meta.uploader || meta.channel || '',
      durationSeconds: Number(meta.duration || 0),
      thumbnail: meta.thumbnail || '',
      audio: audio ? { label: `${Math.round(Number(audio.abr || 0))} kbps`, type: audio.ext } : null,
      video: video ? { label: video.format_note || `${video.height}p`, type: video.ext } : null,
      downloadable: Boolean(audio || video),
    });
  } catch (err) {
    res.status(502).json({ error: humanError(err) });
  }
});

app.get('/api/audio', async (req, res) => {
  const url = normalizeUrl(req.query.url);
  const title = String(req.query.title || 'audio');
  const wantMp3 = String(req.query.format || '').toLowerCase() === 'mp3';
  if (!url) return res.status(400).json({ error: 'Link tidak valid.' });

  try {
    if (isYouTube(url)) {
      const info = await ytdl.getInfo(url);
      const format = ytdl.chooseFormat(ytdl.filterFormats(info.formats, 'audioonly'), {
        quality: 'highestaudio',
      });
      const name = safeName(req.query.title || info.videoDetails.title, wantMp3 && FFMPEG ? 'mp3' : 'm4a');
      res.setHeader('Content-Type', wantMp3 && FFMPEG ? 'audio/mpeg' : 'audio/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${name}"`);

      const source = ytdl.downloadFromInfo(info, { format });
      if (wantMp3 && FFMPEG) {
        const enc = spawn(FFMPEG, [
          '-hide_banner', '-loglevel', 'error',
          '-i', 'pipe:0',
          '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k',
          '-f', 'mp3', 'pipe:1',
        ]);
        source.on('error', (e) => {
          enc.kill('SIGKILL');
          if (!res.headersSent) res.status(502).json({ error: humanError(e) });
          else res.destroy();
        });
        source.pipe(enc.stdin);
        return pipeStream(enc, res);
      }
      return pipeStream(source, res);
    }

    if (!YTDLP) {
      return res.status(501).json({ error: 'Platform ini butuh yt-dlp di server (belum terpasang).' });
    }

    const ext = wantMp3 && FFMPEG ? 'mp3' : 'm4a';
    res.setHeader('Content-Type', wantMp3 && FFMPEG ? 'audio/mpeg' : 'audio/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName(title, ext)}"`);

    if (wantMp3 && FFMPEG) {
      const proc = spawn(YTDLP, [
        '-f', 'bestaudio/best', '--no-playlist', '--no-warnings', '-o', '-', url,
      ]);
      const enc = spawn(FFMPEG, [
        '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
        '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-f', 'mp3', 'pipe:1',
      ]);
      proc.stdout.pipe(enc.stdin);
      proc.on('error', (e) => {
        enc.kill('SIGKILL');
        if (!res.headersSent) res.status(502).json({ error: humanError(e) });
        else res.destroy();
      });
      return pipeStream(enc, res);
    }

    const proc = spawn(YTDLP, [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best', '--no-playlist', '--no-warnings', '-o', '-', url,
    ]);
    return pipeStream(proc, res);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    res.status(502).json({ error: humanError(err) });
  }
});

app.get('/api/video', async (req, res) => {
  const url = normalizeUrl(req.query.url);
  const title = String(req.query.title || 'video');
  if (!url) return res.status(400).json({ error: 'Link tidak valid.' });

  try {
    if (isYouTube(url) && !YTDLP) {
      const info = await ytdl.getInfo(url);
      const format = ytdl.chooseFormat(ytdl.filterFormats(info.formats, 'audioandvideo'), {
        quality: 'highest',
      });
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName(title, 'mp4')}"`);
      return pipeStream(ytdl.downloadFromInfo(info, { format }), res);
    }

    if (isYouTube(url) && YTDLP) {
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName(title, 'mp4')}"`);
      const args = FFMPEG
        ? ['-f', 'bv*+ba/b', '--no-playlist', '--no-warnings', '-o', '-', url]
        : ['-f', 'b[ext=mp4]/b', '--no-playlist', '--no-warnings', '-o', '-', url];
      return pipeStream(spawn(YTDLP, args), res);
    }

    if (!YTDLP) {
      return res.status(501).json({ error: 'Platform ini butuh yt-dlp di server (belum terpasang).' });
    }

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName(title, 'mp4')}"`);
    const args = FFMPEG
      ? ['-f', 'bv*+ba/b', '--no-playlist', '--no-warnings', '-o', '-', url]
      : ['-f', 'b[ext=mp4]/b', '--no-playlist', '--no-warnings', '-o', '-', url];
    return pipeStream(spawn(YTDLP, args), res);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    res.status(502).json({ error: humanError(err) });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(500).json({ error: humanError(err) });
});

app.listen(PORT, () => {
  console.log(`song-downloader-web jalan di http://localhost:${PORT}`);
  console.log(`yt-dlp : ${YTDLP || 'tidak terpasang (platform non-YouTube nonaktif)'}`);
  console.log(`ffmpeg : ${FFMPEG || 'tidak terpasang (ekspor MP3 nonaktif, audio tetap bisa diunduh)'}`);
});
