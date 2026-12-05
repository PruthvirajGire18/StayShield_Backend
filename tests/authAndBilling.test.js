const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { app } = require('../src/server');
const { clearRateLimitBuckets } = require('../src/middleware/rateLimitMiddleware');

const startTestServer = () =>
  new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });

describe('API middleware and auth rate limiting', () => {
  beforeEach(() => {
    clearRateLimitBuckets();
  });

  it('returns 200 on /health, 404 on unknown route, and 400 on malformed JSON', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);

      const notFound = await fetch(`${baseUrl}/api/v1/unknown`);
      assert.equal(notFound.status, 404);

      const badJson = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid_json',
      });
      assert.equal(badJson.status, 400);
    } finally {
      server.close();
    }
  });

  it('enforces rate limit (429) on repeated login attempts', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      let lastStatus = 200;
      for (let i = 0; i < 21; i++) {
        const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        lastStatus = res.status;
      }
      assert.equal(lastStatus, 429);
    } finally {
      server.close();
    }
  });

  it('rejects unauthenticated access to protected routes with 401', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const res = await fetch(`${baseUrl}/api/v1/properties`);
      assert.equal(res.status, 401);
    } finally {
      server.close();
    }
  });
});
