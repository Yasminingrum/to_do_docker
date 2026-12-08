const express = require('express');
const cookieSession = require('cookie-session');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const INSTANCE_NAME = process.env.INSTANCE_NAME || 'web';

// Koneksi ke MySQL. Host "db" adalah nama service di docker-compose,
// bisa dipanggil karena web dan db berada di network yang sama (app-net).
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'db',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'catatanku',
  password: process.env.DB_PASSWORD || 'catatanku',
  database: process.env.DB_NAME || 'catatanku',
  // MySQL 8 requests its RSA key for password auth on this private Docker network.
  allowPublicKeyRetrieval: true,
  timezone: 'Z',
  waitForConnections: true,
  connectionLimit: 10,
});

// Waktu di database selalu UTC, lalu ditampilkan dalam WIB di halaman dashboard
pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

// Session disimpan di cookie yang ditandatangani dengan SESSION_SECRET.
// web1 dan web2 memakai secret yang sama, jadi login tetap berlaku
// walaupun Nginx mengarahkan request ke container yang berbeda.
app.use(cookieSession({
  name: 'catatanku_session',
  secret: process.env.SESSION_SECRET || 'ganti-secret-ini',
  maxAge: 2 * 60 * 60 * 1000, // 2 jam
  httpOnly: true,
  sameSite: 'lax',
}));

// Variabel yang tersedia di semua halaman
app.use((req, res, next) => {
  res.locals.instance = INSTANCE_NAME;
  res.locals.user = req.session.user || null;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
});

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function requireLogin(req, res, next) {
  if (!req.session.user) {
    setFlash(req, 'error', 'Silakan login terlebih dahulu.');
    return res.redirect('/login');
  }
  next();
}

function requireGuest(req, res, next) {
  if (req.session.user) return res.redirect('/dashboard');
  next();
}

app.get('/', (req, res) => {
  res.redirect(req.session.user ? '/dashboard' : '/login');
});

// ---------- Register ----------
app.get('/register', requireGuest, (req, res) => {
  res.render('register', { title: 'Daftar', form: {} });
});

app.post('/register', requireGuest, async (req, res, next) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const confirm = req.body.confirm_password || '';
  const form = { username };

  let error = null;
  if (!/^[a-zA-Z0-9_]{3,50}$/.test(username)) {
    error = 'Username 3-50 karakter, hanya huruf, angka, dan garis bawah.';
  } else if (password.length < 6) {
    error = 'Password minimal 6 karakter.';
  } else if (password !== confirm) {
    error = 'Password dan konfirmasi password tidak sama.';
  }
  if (error) {
    return res.status(400).render('register', { title: 'Daftar', form, error });
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    await pool.query('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, hash]);
    setFlash(req, 'success', 'Akun berhasil dibuat. Silakan login.');
    res.redirect('/login');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).render('register', { title: 'Daftar', form, error: 'Username sudah dipakai.' });
    }
    next(err);
  }
});

// ---------- Login ----------
app.get('/login', requireGuest, (req, res) => {
  res.render('login', { title: 'Masuk', form: {} });
});

app.post('/login', requireGuest, async (req, res, next) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const form = { username };

  try {
    const [rows] = await pool.query('SELECT id, username, password_hash FROM users WHERE username = ?', [username]);
    const found = rows[0];
    if (!found || !(await bcrypt.compare(password, found.password_hash))) {
      return res.status(401).render('login', { title: 'Masuk', form, error: 'Username atau password salah.' });
    }
    req.session.user = { id: found.id, username: found.username };
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

app.post('/logout', (req, res) => {
  req.session = null;
  res.redirect('/login');
});

// ---------- Dashboard & to-do ----------
app.get('/dashboard', requireLogin, async (req, res, next) => {
  try {
    const [todos] = await pool.query(
      'SELECT id, title, is_done, created_at FROM todos WHERE user_id = ? ORDER BY is_done ASC, created_at DESC, id DESC',
      [req.session.user.id]
    );
    const done = todos.filter((t) => t.is_done).length;
    res.render('dashboard', {
      title: 'Dashboard',
      todos,
      stats: { total: todos.length, done, pending: todos.length - done },
    });
  } catch (err) {
    next(err);
  }
});

app.post('/todos', requireLogin, async (req, res, next) => {
  const title = (req.body.title || '').trim();
  if (!title) {
    setFlash(req, 'error', 'Judul tugas tidak boleh kosong.');
    return res.redirect('/dashboard');
  }
  if (title.length > 200) {
    setFlash(req, 'error', 'Judul tugas maksimal 200 karakter.');
    return res.redirect('/dashboard');
  }
  try {
    await pool.query('INSERT INTO todos (user_id, title) VALUES (?, ?)', [req.session.user.id, title]);
    setFlash(req, 'success', 'Tugas ditambahkan.');
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

// WHERE user_id = ? memastikan user hanya bisa mengubah tugas miliknya sendiri
app.post('/todos/:id/toggle', requireLogin, async (req, res, next) => {
  try {
    await pool.query('UPDATE todos SET is_done = NOT is_done WHERE id = ? AND user_id = ?', [req.params.id, req.session.user.id]);
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

app.post('/todos/:id/delete', requireLogin, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM todos WHERE id = ? AND user_id = ?', [req.params.id, req.session.user.id]);
    setFlash(req, 'success', 'Tugas dihapus.');
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

// Endpoint cek kesehatan, berguna untuk demo load balancer lewat curl
app.get('/health', (req, res) => {
  res.json({ status: 'ok', instance: INSTANCE_NAME });
});

app.use((req, res) => {
  res.status(404).render('error', { title: 'Tidak ditemukan', message: 'Halaman yang kamu cari tidak ada.' });
});

app.use((err, req, res, next) => {
  console.error(`[${INSTANCE_NAME}]`, err);
  res.status(500).render('error', { title: 'Terjadi kesalahan', message: 'Server sedang bermasalah. Coba lagi sebentar.' });
});

// Tunggu database siap sebelum mulai menerima request
async function waitForDatabase(retries = 30) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query('SELECT 1');
      console.log(`[${INSTANCE_NAME}] Terhubung ke database`);
      return;
    } catch (err) {
      console.log(`[${INSTANCE_NAME}] Menunggu database (${i}/${retries}): ${err.code || err.message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error('Database tidak bisa dihubungi');
}

waitForDatabase()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log(`[${INSTANCE_NAME}] Catatanku berjalan di port ${PORT}`));
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
