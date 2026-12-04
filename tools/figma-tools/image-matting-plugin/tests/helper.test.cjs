const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The build emits the exact helper client source used by the plugin UI as ESM,
// so Node tests exercise the real fetch boundary instead of a copy.
const HELPER_MODULE = path.resolve(__dirname, '..', 'dist', 'helper.mjs');
const TOKEN = 'a'.repeat(64);
const PAIRING = { schemaVersion: 1, address: 'http://localhost:38474', token: TOKEN };
const PNG_2X2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAC0lEQVR4nGNgQAcAABIAAXfx+gAAAAAASUVORK5CYII=',
  'base64'
);

async function helperModule() {
  return import(pathToFileURL(HELPER_MODULE).href);
}

function bytesOf(value) {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function reply({ status = 200, body = Buffer.alloc(0), contentType = 'application/json' } = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
  };
}

function jsonReply(status, value) {
  return reply({ status, body: JSON.stringify(value) });
}

function healthReply(state = 'ready') {
  return jsonReply(200, {
    protocol: 1, version: '1.0.0',
    engine: { state, model: 'isnet', modelPath: 'C:\\Users\\tester\\.u2net\\isnet-general-use.onnx',
      message: state === 'ready' ? '' : '模型文件不存在，助手不会自动下载' }
  });
}

function client(helper, fetchImpl, options = {}) {
  return new helper.HelperClient(PAIRING, { fetch: fetchImpl, ...options });
}

test('pairing only accepts the local helper address and a 64 hex token', async () => {
  const helper = await helperModule();
  const pairing = helper.normalizePairing(' http://localhost:38474 ', '  ' + TOKEN + '  ');
  assert.deepEqual({ ...pairing }, PAIRING);

  assert.throws(() => helper.normalizePairing('http://192.168.1.10:38474', TOKEN), /localhost|127\.0\.0\.1/);
  assert.throws(() => helper.normalizePairing('https://localhost:38474', TOKEN), /localhost|127\.0\.0\.1/);
  assert.throws(() => helper.normalizePairing(PAIRING.address, 'abc'), /64/);
  assert.throws(() => helper.normalizePairing(PAIRING.address, 'A'.repeat(64)), /64/);

  assert.equal(helper.isPairing(PAIRING), true);
  assert.equal(helper.isPairing({ ...PAIRING, token: 'xyz' }), false);
  assert.equal(helper.isPairing({ ...PAIRING, address: 'http://evil.example:38474' }), false);
  assert.equal(helper.isPairing(null), false);
});

test('health checks the ready engine through the authorization boundary', async () => {
  const helper = await helperModule();
  const calls = [];
  const instance = client(helper, async (url, init) => {
    calls.push({ url, init });
    return healthReply('ready');
  });
  const health = await instance.health();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://localhost:38474/v1/health');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(health.protocol, 1);
  assert.equal(health.engine.state, 'ready');
  assert.equal(health.engine.model, 'isnet');
  assert.match(health.engine.modelPath, /isnet-general-use\.onnx/);
});

test('smart matting posts the source bytes and returns the transparent png size', async () => {
  const helper = await helperModule();
  const calls = [];
  const instance = client(helper, async (url, init) => {
    calls.push({ url, init });
    return reply({ contentType: 'image/png', body: PNG_2X2 });
  });
  const result = await instance.matting(new Uint8Array(PNG_2X2));
  assert.equal(result.status, 'ok');
  assert.equal(result.width, 2);
  assert.equal(result.height, 2);
  assert.deepEqual(bytesOf(result.png), PNG_2X2);
  assert.equal(calls[0].url, 'http://localhost:38474/v1/matting');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'image/png');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.deepEqual(bytesOf(calls[0].init.body), PNG_2X2);
});

test('a skipped result keeps the reason and produces no image bytes', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => jsonReply(200, {
    status: 'skipped', reason: 'existing-alpha', message: '源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过。'
  }));
  const result = await instance.matting(new Uint8Array(PNG_2X2));
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'existing-alpha');
  assert.match(result.message, /透明/);
  assert.equal(result.png, undefined);
});

test('401 is classified as a pairing failure with an actionable message', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => jsonReply(401, { error: { code: 'unauthorized', message: '' } }));
  await assert.rejects(instance.health(), error => {
    assert.equal(error.code, 'unauthorized');
    assert.match(error.message, /令牌/);
    return true;
  });
});

test('409 model-missing is distinct from a broken helper', async () => {
  const helper = await helperModule();
  for (const state of ['missing-model']) {
    const instance = client(helper, async () => healthReply(state));
    const health = await instance.health();
    assert.equal(health.engine.state, 'missing-model');
  }
  const instance = client(helper, async () => jsonReply(409, {
    error: { code: 'model-missing', message: '模型文件不存在：请手动放置 isnet-general-use.onnx；助手不会自动下载。' }
  }));
  await assert.rejects(instance.matting(new Uint8Array(PNG_2X2)), error => {
    assert.equal(error.code, 'model-missing');
    assert.match(error.message, /模型/);
    assert.match(error.message, /不会自动下载/);
    return true;
  });
});

test('500 processing-failed keeps the server reason but a stable code', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => jsonReply(500, {
    error: { code: 'processing-failed', message: '智能抠图处理失败：请查看助手窗口的输出后重试。' }
  }));
  await assert.rejects(instance.matting(new Uint8Array(PNG_2X2)), error => {
    assert.equal(error.code, 'processing-failed');
    assert.match(error.message, /处理失败/);
    return true;
  });
});

test('413 and 415 map to their own codes', async () => {
  const helper = await helperModule();
  for (const [status, code, pattern] of [
    [413, 'too-large', /32 MiB/],
    [415, 'unsupported-type', /PNG|JPEG/]
  ]) {
    const instance = client(helper, async () => jsonReply(status, { error: { code, message: '' } }));
    await assert.rejects(instance.matting(new Uint8Array(PNG_2X2)), error => {
      assert.equal(error.code, code);
      assert.match(error.message, pattern);
      return true;
    });
  }
});

test('an unanswered helper times out instead of hanging the panel', async () => {
  const helper = await helperModule();
  const instance = client(helper, () => new Promise(() => {}), { healthTimeoutMs: 20 });
  const started = Date.now();
  await assert.rejects(instance.health(), error => {
    assert.equal(error.code, 'timeout');
    assert.match(error.message, /超时/);
    return true;
  });
  assert.ok(Date.now() - started < 2000);
});

test('a refused connection reports the helper as offline with start instructions', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(instance.health(), error => {
    assert.equal(error.code, 'offline');
    assert.match(error.message, /未连接/);
    assert.match(error.message, /启动/);
    return true;
  });
});

test('an incompatible protocol is rejected instead of guessed', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => jsonReply(200, {
    protocol: 2, version: '2.0.0', engine: { state: 'ready', model: 'isnet', modelPath: '', message: '' }
  }));
  await assert.rejects(instance.health(), error => {
    assert.equal(error.code, 'protocol');
    assert.match(error.message, /协议/);
    return true;
  });
});

test('a broken png response is a bad response, not a silently empty image', async () => {
  const helper = await helperModule();
  const instance = client(helper, async () => reply({ contentType: 'image/png', body: Buffer.from('not a png') }));
  await assert.rejects(instance.matting(new Uint8Array(PNG_2X2)), error => {
    assert.equal(error.code, 'bad-response');
    return true;
  });
  assert.equal(helper.pngSize(new Uint8Array(PNG_2X2)).width, 2);
  assert.equal(helper.pngSize(new Uint8Array([1, 2, 3])), null);
});

test('an external abort is reported as aborted and never as a helper failure', async () => {
  const helper = await helperModule();
  const instance = client(helper, async (url, init) => {
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const controller = new AbortController();
  const pending = instance.matting(new Uint8Array(PNG_2X2), controller.signal);
  controller.abort();
  await assert.rejects(pending, error => {
    assert.equal(error.code, 'aborted');
    return true;
  });
});

test('claiming pairs the helper without an existing token and never sends Authorization', async () => {
  const helper = await helperModule();
  const calls = [];
  const pairing = await helper.claimPairing({
    fetch: async (url, init) => {
      calls.push({ url, init });
      return jsonReply(200, { token: TOKEN });
    }
  });
  assert.deepEqual({ ...pairing }, PAIRING);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://localhost:38474/v1/claim');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

test('a rejected claim is a forbidden error, not a generic failure', async () => {
  const helper = await helperModule();
  await assert.rejects(
    helper.claimPairing({
      fetch: async () => jsonReply(403, { error: { code: 'forbidden', message: '自动认领被拒绝。' } })
    }),
    error => {
      assert.equal(error.code, 'forbidden');
      assert.equal(error.status, 403);
      return true;
    }
  );
});

test('a claim with a malformed token is rejected instead of stored', async () => {
  const helper = await helperModule();
  for (const body of [{ token: 'short' }, { token: 'A'.repeat(64) }, {}, { token: 42 }]) {
    await assert.rejects(
      helper.claimPairing({ fetch: async () => jsonReply(200, body) }),
      error => {
        assert.equal(error.code, 'bad-response');
        return true;
      }
    );
  }
});

test('an unanswered claim times out with the timeout classification', async () => {
  const helper = await helperModule();
  const started = Date.now();
  await assert.rejects(
    helper.claimPairing({ fetch: () => new Promise(() => {}), timeoutMs: 20 }),
    error => {
      assert.equal(error.code, 'timeout');
      assert.ok(Date.now() - started < 2000);
      return true;
    }
  );
});

test('startup without a stored pairing claims once, saves it, and reports claimed', async () => {
  const helper = await helperModule();
  const order = [];
  const result = await helper.startupPairing({
    load: async () => { order.push('load'); return null; },
    claim: async () => { order.push('claim'); return PAIRING; },
    save: async pairing => { order.push(['save', pairing]); },
    onClaim: () => order.push('onClaim')
  });
  assert.deepEqual(result, { status: 'claimed', pairing: PAIRING });
  assert.deepEqual(order, ['load', 'onClaim', 'claim', ['save', PAIRING]]);
});

test('a stored pairing wins and is never claimed again', async () => {
  const helper = await helperModule();
  let claimed = false;
  let saved = false;
  const result = await helper.startupPairing({
    load: async () => PAIRING,
    claim: async () => { claimed = true; return PAIRING; },
    save: async () => { saved = true; }
  });
  assert.deepEqual(result, { status: 'stored', pairing: PAIRING });
  assert.equal(claimed, false);
  assert.equal(saved, false);
});

test('an invalid stored pairing is ignored and replaced by a claim', async () => {
  const helper = await helperModule();
  const saved = [];
  const result = await helper.startupPairing({
    load: async () => ({ schemaVersion: 1, address: 'http://evil.example:38474', token: TOKEN }),
    claim: async () => PAIRING,
    save: async pairing => { saved.push(pairing); }
  });
  assert.deepEqual(result, { status: 'claimed', pairing: PAIRING });
  assert.deepEqual(saved, [PAIRING]);
});

test('a failed claim falls back without saving anything', async () => {
  const helper = await helperModule();
  let saved = false;
  const result = await helper.startupPairing({
    load: async () => null,
    claim: async () => { throw new helper.HelperError('forbidden', '来源被拒绝'); },
    save: async () => { saved = true; }
  });
  assert.equal(result.status, 'unpaired');
  assert.equal(result.error.code, 'forbidden');
  assert.equal(saved, false);
});

test('an unreadable stored pairing does not trigger a claim that could overwrite it', async () => {
  const helper = await helperModule();
  let claimed = false;
  const result = await helper.startupPairing({
    load: async () => { throw new Error('读取超时'); },
    claim: async () => { claimed = true; return PAIRING; },
    save: async () => {}
  });
  assert.equal(result.status, 'unpaired');
  assert.match(result.error.message, /读取超时/);
  assert.equal(claimed, false);
});

test('a claim that cannot be saved is reported as unpaired', async () => {
  const helper = await helperModule();
  const result = await helper.startupPairing({
    load: async () => null,
    claim: async () => PAIRING,
    save: async () => { throw new Error('clientStorage 不可用'); }
  });
  assert.equal(result.status, 'unpaired');
  assert.match(result.error.message, /clientStorage/);
});
