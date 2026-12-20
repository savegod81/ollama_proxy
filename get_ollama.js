/**
 * get_ollama.js
 * Uses Puppeteer to scrape Shodan for public Ollama instances and writes them to ollama.properties.
 *
 * Usage:
 *   politico=$polito node get_ollama.js
 */

const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const POLITO_COOKIE_KEY = 'polito';
const SHODAN_URL =[ 
  'https://www.shodan.io/search?query=product%3Aollama+port%3A11434+version%3A%220.40.16%22',
  'https://www.shodan.io/search?query=product%3Aollama+port%3A11434+version%3A%220.40.19%22',
  'https://www.shodan.io/search?query=product%3Aollama+port%3A11434+version%3A%220.40.21%22',
  'https://www.shodan.io/search?query=product%3Aollama+port%3A11434+version%3A%220.40.22%22',
  
]  
const OUTPUT_FILE = path.join(__dirname, 'ollama.properties');

// ---------- helpers ----------

function getCookieValue() {
  const val = process.env[POLITO_COOKIE_KEY];
  if (!val) {
    console.error(`Error: environment variable "${POLITO_COOKIE_KEY}" is not set.`);
    console.error('Set it with the Shodan auth cookie value and retry.');
    process.exit(1);
  }
  return val;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------- main ----------

async function main() {
  const cookieValue = getCookieValue();
  const targetHost = 'www.shodan.io';

  console.log('Launching headless browser ...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const page = await browser.newPage();

    // Set the polito cookie for shodan.io
    console.log('Setting auth cookie ...');
    await page.setCookie({
      name: POLITO_COOKIE_KEY,
      value: cookieValue,
      domain: targetHost,
      path: '/',
    });

    // Navigate to Shodan search results (all versions, each with page 1 and page 2)
    console.log(`Navigating to Shodan ...`);
    const allIps = new Set(); // deduplicate across pages

    async function extractIps() {
      return page.evaluate(() => {
        const results = [];
        // Strategy: look for <a> elements that match an IPv4 pattern within result blocks
        // Shodan result cells typically contain links to the IP detail page (e.g. /host/1.2.3.4)
        const anchors = document.querySelectorAll('a[href*="/host/"]');
        anchors.forEach((a) => {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\/host\/([\d.]+)$/);
          if (m && !results.includes(m[1])) {
            results.push(m[1]);
          }
        });

        // Fallback: scan all text for IPs that look like they belong to result rows
        if (!results.length) {
          document.querySelectorAll('table tr, div.result').forEach((row) => {
            const text = row.textContent || '';
            const matches = text.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/g);
            if (matches) {
              matches.forEach((ip) => {
                const octets = ip.split('.').map(Number);
                if (octets.every((o) => o >= 0 && o <= 255)) {
                  if (!results.includes(ip)) results.push(ip);
                }
              });
            }
          });
        }
        return results;
      });
    }

    for (const url of SHODAN_URL) {
      for (let pageNum = 1; pageNum <= 2; pageNum++) {
        const u = pageNum === 1 ? url : url + '&page=2';
        console.log(`Navigating to Shodan (${url.split('query=')[1]}&page=${pageNum}) ...`);
        await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await sleep(4000);
        const pageIps = await extractIps();
        pageIps.forEach((ip) => allIps.add(ip));
      }
    }


    const ips = [...allIps];

    await browser.close();

    if (ips.length === 0) {
      console.log('No servers found on Shodan. Check the page content or cookie.');
      return;
    }

    // Build .properties file lines
    const lines = ips.map((ip) => `http://${ip}:11434/`);
    fs.writeFileSync(OUTPUT_FILE, lines.join('\n') + '\n', 'utf8');

    console.log(`Done — wrote ${ips.length} server(s) to ${OUTPUT_FILE}`);
  } catch (err) {
    await browser.close();
    throw err;
  }
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
