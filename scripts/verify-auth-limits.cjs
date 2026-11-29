const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
function load(path) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(code, { exports, console, require(name) {
    if (name === 'crypto') return require('node:crypto');
    if (name === 'next/server') return { NextResponse: { json: (data, options = {}) => ({ data, status: options.status || 200 }) } };
    if (name.endsWith('/sharedRateLimit')) return { sharedRateLimit: async () => false };
    if (name.endsWith('/security')) return { getDashboardAuthSecret() {}, clientIp: () => 'test', genericServerError: () => ({ status: 500 }) };
    if (name.endsWith('/db')) return { createDbPool: () => ({ query() { throw Error('Blocked request must not query users'); } }) };
    return {};
  } });
  return exports;
}
(async () => {
  const admin = load('app/api/auth/route.ts');
  for (const action of ['login', 'forgot_password_verify', 'forgot_password_send_code', 'forgot_username', 'change_password']) {
    assert.equal((await admin.POST({ json: async () => ({ action, username: 'test', email: 'test@example.invalid' }) })).status, 429);
  }
  const customer = load('app/api/customer-auth/route.ts');
  assert.equal((await customer.POST({ json: async () => ({ identifier: 'test@example.invalid', code: '000000' }) })).status, 429);
  console.log('PASS: all five admin authentication actions and customer OTP stop at shared limiter before user queries or email.');
})().catch(e => { console.error(e); process.exitCode = 1; });
