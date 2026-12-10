# Song Downloader Web

Website pencarian lagu + pengunduh audio/video. Frontend satu halaman (HTML/CSS/JS murni) dan backend Node.js/Express.

## Fitur

- Pencarian lagu lewat kata kunci (judul, penyanyi, potongan lirik).
- Tempel link media langsung (YouTube, serta platform lain bila `yt-dlp` tersedia di server).
- Panel unduhan dengan pilihan format: audio (MP3 bila `ffmpeg` tersedia, kalau tidak M4A) dan video MP4.
- Pratinjau audio langsung di halaman.
- Progres unduhan dengan ukuran berkas dan status yang jelas (sukses / gagal / error dari server).
- Endpoint `/api/health` untuk menampilkan status kesiapan server di header.

## Struktur

```
.
├── server.js          # Express API + server statis
├── package.json
├── public/
│   └── index.html     # seluruh UI (CSS + JS di dalam satu berkas)
├── .env.example
└── .gitignore
```

## Menjalankan lokal

```bash
npm install
npm start
# buka http://localhost:3000
```

## Perkakas opsional (menambah dukungan platform & MP3)

| Perkakas | Efek |
| --- | --- |
| `yt-dlp` | Mengaktifkan unduhan dari TikTok, Instagram, Facebook, X, Threads, Bilibili, Douyin, Reddit, SoundCloud, dll. |
| `ffmpeg` | Mengaktifkan ekspor MP3 (tanpa ini audio dikirim sebagai M4A) dan penggabungan video+audio resolusi tinggi. |

Contoh pemasangan di server Debian/Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y ffmpeg
python3 -m pip install --upgrade yt-dlp
```

Tanpa keduanya, fitur YouTube tetap berfungsi penuh dan audio diunduh sebagai M4A.

## Endpoint API

| Method | Path | Keterangan |
| --- | --- | --- |
| GET | `/api/health` | Status server + perkakas yang terpasang. |
| GET | `/api/search?q=` | Pencarian lagu, mengembalikan maksimal 12 hasil. |
| GET | `/api/info?url=` | Metadata satu link media. |
| GET | `/api/audio?url=&title=&format=mp3` | Aliran unduhan audio. |
| GET | `/api/video?url=&title=` | Aliran unduhan video MP4. |

## Catatan

Fitur pencarian dan pengambilan media bergantung pada layanan pihak ketiga, jadi bisa sesekali gagal atau dibatasi. Gunakan hanya untuk konten yang kamu punya haknya.

Dibangun oleh Gilang Rangga Linggani.
