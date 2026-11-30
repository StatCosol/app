'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer');

test('browser-tool dependency chain excludes vulnerable ZIP and FTP packages', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '../package-lock.json'), 'utf8'));
  assert.equal(lock.packages['node_modules/puppeteer'].version, '25.19.0');
  for (const name of ['extract-zip', 'basic-ftp']) {
    assert(!Object.keys(lock.packages).some(p => p.endsWith(`/node_modules/${name}`) || p === `node_modules/${name}`), `${name} must not remain in the browser-test chain`);
  }
});

test('CommonJS helpers can launch, navigate, select, screenshot and create PDFs', { timeout: 60000 }, async () => {
  const html = '<!doctype html><title>Isolated browser compatibility</title><select id="scope"><option value="a">Branch A</option><option value="b">Branch B</option></select><button id="review">Review</button><output></output><script>document.getElementById("review").onclick=()=>{document.querySelector("output").textContent=document.querySelector("select").value};</script>';
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: process.platform === 'linux' ? ['--no-sandbox'] : [] });
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(origin + '/') ? request.continue() : request.abort());
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(origin, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#scope');
    await page.select('#scope', 'b');
    await page.click('button');
    assert.equal(await page.$eval('output', element => element.textContent), 'b');
    assert.deepEqual(await page.$$eval('option', options => options.map(option => option.textContent)), ['Branch A', 'Branch B']);
    const png = Buffer.from(await page.screenshot());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    const pdf = Buffer.from(await page.pdf({ format: 'A4' }));
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
