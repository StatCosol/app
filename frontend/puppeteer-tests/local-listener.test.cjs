'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const actualExpress = require('express');
const { rateLimit } = require('express-rate-limit');

for (const filename of ['static-server.js', 'run-tests.js']) {
  test(`${filename} serves only on loopback and limits repeated requests`, async () => {
    let server;
    let settings;
    const app = actualExpress();
    app.listen = (port, host) => {
      assert.equal(host, '127.0.0.1', 'Test helper must not bind all interfaces');
      server = http.createServer(app);
      // Use an ephemeral port and deliberately omit the browser callback.
      server.listen(0, host);
      return server;
    };
    const express = Object.assign(() => app, { static: () => (req, res) => res.send('local test') });
    const source = fs.readFileSync(path.join(__dirname, filename), 'utf8');
    const result = vm.runInNewContext(source, {
      require: (name) => {
        if (name === 'express') return express;
        if (name === 'express-rate-limit') return { rateLimit: options => { settings=options; return rateLimit({ ...options, limit: 2 }); } };
        if (name === 'puppeteer') return { launch: () => { throw new Error('Browser must not launch in listener regression'); } };
        return require(name);
      },
      __dirname,
      process: { env: { PORT: '4200', HOST: '0.0.0.0' } },
      console: { log() {} },
    }, { filename });
    if (result?.then) await result;
    assert(server, 'Helper must start its listener');
    try {
      if (!server.listening) await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
      assert.equal(server.address().address, '127.0.0.1');
      assert.equal(settings.windowMs, 60_000);
      assert.equal(settings.limit, 1000);
      const request = () => new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port: server.address().port }, response => {
          let text = ''; response.on('data', chunk => { text += chunk; }); response.on('end', () => resolve({ text, status: response.statusCode }));
        }).on('error', reject);
      });
      assert.deepEqual(await request(), { text: 'local test', status: 200 });
      assert.equal((await request()).status, 200);
      assert.equal((await request()).status, 429);
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
