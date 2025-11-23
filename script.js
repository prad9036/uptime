require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const { chromium } = require('playwright');
const cron = require('node-cron');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(bodyParser.urlencoded({ extended: true }));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// DB setup
const db = new sqlite3.Database('./urls.db');
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS urls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    interval TEXT NOT NULL,
    last_status TEXT,
    last_visit TEXT
  )`);
});

// Homepage
app.get('/', (req, res) => {
  db.all('SELECT * FROM urls', [], (err, rows) => {
    if (err) throw err;
    res.render('index', { urls: rows });
  });
});

// Add new URL
app.post('/add', (req, res) => {
  const { url, interval } = req.body;
  db.run('INSERT INTO urls(url, interval) VALUES(?,?)', [url, interval], () => {
    scheduleVisit(url, interval);
    res.redirect('/');
  });
});

// Visit function
async function visitPage(url) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    const response = await page.goto(url);
    await page.waitForTimeout(10000); // stay 10s
    await page.reload(); // refresh once
    const status = response.status();
    const now = new Date().toISOString();
    db.run('UPDATE urls SET last_status=?, last_visit=? WHERE url=?', [status, now, url]);
  } catch (e) {
    console.error(`Error visiting ${url}:`, e.message);
  } finally {
    await browser.close();
  }
}

// Schedule visits
function scheduleVisit(url, interval) {
  cron.schedule(interval, () => visitPage(url));
}

// Initialize all scheduled visits
db.all('SELECT * FROM urls', [], (err, rows) => {
  if (err) throw err;
  rows.forEach(row => scheduleVisit(row.url, row.interval));
});

// Server
app.listen(PORT, () => console.log(`Dashboard running on http://localhost:${PORT}`));
