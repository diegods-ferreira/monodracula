'use strict';
// Somente leitura. Não atualiza fixtures, não abre VS Code, não executa Git.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const jsonc = require('jsonc-parser');
const repo = path.resolve(process.env.MONODRACULA_REPO || path.join(__dirname, '..'));
const approved = require('./fixtures/approved-themes.json');
const manifest = require('./fixtures/manifest.json');
const samples = require('./fixtures/syntax-samples.json');

function parseJsonc(text, file) {
  JSON.parse(text);
  const errors = [];
  const root = jsonc.parseTree(text, errors, {
    allowTrailingComma: false, disallowComments: true, allowEmptyContent: false
  });
  assert.deepEqual(errors, [], `${file}: JSONC inválido`);
  assert.equal(root.type, 'object', `${file}: raiz deve ser objeto`);
  function visit(node) {
    if (node.type === 'object') {
      const keys = new Set();
      for (const property of node.children || []) {
        const key = property.children[0].value;
        assert(!keys.has(key), `${file}: chave duplicada ${key}`);
        keys.add(key);
      }
    }
    for (const child of node.children || []) visit(child);
  }
  visit(root);
  return root;
}

function readJsonc(file) {
  const text = fs.readFileSync(file, 'utf8');
  parseJsonc(text, file);
  return JSON.parse(text);
}

const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$(?![\s\S])/;

function verifyManifest(text, file) {
  const bytes = text.replace(/\r\n/g, '\n');
  const root = parseJsonc(bytes, file);
  const version = jsonc.findNodeAtLocation(root, ['version']);
  assert(version?.type === 'string' && semver.test(version.value), 'version deve ser SemVer válido');
  const marker = JSON.stringify(manifest.value.version);
  const normalized = bytes.slice(0, version.offset) + marker + bytes.slice(version.offset + version.length);
  assert.equal(crypto.createHash('sha256').update(normalized).digest('hex'), manifest.sha256, 'SHA-256 do manifesto normalizado');
  const actual = JSON.parse(normalized);
  assert.deepEqual(actual, manifest.value);
  return actual;
}

for (const [name, baseline] of Object.entries(approved.themes)) {
  test(`${name}: estrutura, syntax e cores aprovadas`, () => {
    const actual = readJsonc(path.join(repo, baseline.file));
    const experiment = path.join(repo, 'docs/experiments/dark-modern');
    const original = readJsonc(path.join(experiment, 'originals', name + 'Theme.json'));
    const candidate = readJsonc(path.join(experiment, 'extension/themes', name + 'Experimental.json'));
    assert.equal(candidate.name, name + ' Experimental');
    const writeHighlight = 'editor.wordHighlightStrongBackground';
    assert.equal(candidate.colors[writeHighlight], name === 'MonoMin' ? '#F8C66B40' : '#BD93F940');
    assert.deepEqual(actual, { ...candidate, name });
    assert.equal(actual.tokenColors.length, 161);
    assert.deepEqual(actual.tokenColors, original.tokenColors);
    assert.deepEqual(actual.tokenColors, baseline.theme.tokenColors);
    for (const key of ['semanticHighlighting', 'semanticTokenColors']) {
      assert(!Object.hasOwn(actual, key), key);
      assert.equal(Object.hasOwn(actual, key), Object.hasOwn(baseline.theme, key));
      assert.deepEqual(actual[key], baseline.theme[key]);
    }
    assert(!Object.hasOwn(actual, 'include'), 'O tema deve ser autocontido');
    assert(!fs.existsSync(path.join(repo, 'themes/dark-modern-ui.colors.json')));
    for (const [key, value] of Object.entries(actual.colors)) {
      assert.match(value, /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i, key);
    }
    for (const rule of actual.tokenColors) {
      for (const key of ['foreground', 'background']) {
        if (rule.settings && Object.hasOwn(rule.settings, key)) {
          assert.match(rule.settings[key], /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i);
        }
      }
    }
    assert.deepEqual(actual, baseline.theme, 'Diferença em relação ao estado aprovado; não regenerar automaticamente');
    if (name === 'MonoDracula') {
      const comment = actual.tokenColors.find(rule => Array.isArray(rule.scope) && rule.scope.includes('comment'));
      assert.equal(comment.settings.foreground, '#797fa5');
      assert.equal(comment.settings.fontStyle, 'italic');
    }
    if (name === 'MonoMin') {
      assert.equal(actual.colors['button.background'], '#F8C66B');
      assert.equal(actual.colors['button.hoverBackground'], '#F8C66Be6');
      assert.equal(actual.colors['editor.findMatchHighlightBackground'], '#F8C66B26');
      assert.equal(actual.colors['editor.findMatchBorder'], '#939293');
    }
  });
}

test('manifesto, versão e caminhos de produção', () => {
  const file = path.join(repo, 'package.json');
  const bytes = fs.readFileSync(file, 'utf8');
  const actual = verifyManifest(bytes, file);
  assert.equal(actual.contributes.themes.length, 2);
  for (const theme of actual.contributes.themes) {
    assert.equal(theme.uiTheme, 'vs-dark');
    assert(fs.existsSync(path.join(repo, theme.path)), theme.path);
  }
  assert(fs.existsSync(path.join(repo, actual.icon)));
});

test('manifesto: alteração isolada de versão e regressões de integridade', () => {
  const file = path.join(repo, 'package.json');
  const bytes = fs.readFileSync(file, 'utf8');
  const version = jsonc.findNodeAtLocation(parseJsonc(bytes, file), ['version']);
  const withVersion = value => bytes.slice(0, version.offset) + JSON.stringify(value) + bytes.slice(version.offset + version.length);

  const [major, minor, patch] = version.value.split(/[+-]/, 1)[0].split('.');
  const next = major + '.' + minor + '.' + (BigInt(patch) + 1n);
  assert.deepEqual(verifyManifest(withVersion(next), file), manifest.value);
  assert.deepEqual(verifyManifest(withVersion(next + '-rc.1+build.007'), file), manifest.value);
  assert.throws(() => verifyManifest(withVersion('2.03.8'), file), /SemVer/);
  assert.throws(() => verifyManifest(withVersion(next + '-01'), file), /SemVer/);
  assert.throws(() => verifyManifest(withVersion(next + '\n'), file), /SemVer/);
  assert.throws(() => verifyManifest(bytes.replace('"publisher":', '"otherPublisher":'), file), /SHA-256/);
  assert.throws(() => verifyManifest(bytes.replace('"engines": {', '"engines": {"version":"2.3.8",'), file), /SHA-256/);
  const duplicate = bytes.slice(0, version.offset + version.length) + ', "version": "1.0.0"' + bytes.slice(version.offset + version.length);
  assert.throws(() => verifyManifest(duplicate, file), /chave duplicada version/);
});

test('fixtures das seis linguagens presentes; não equivale a executar provedores', () => {
  assert.deepEqual(Object.keys(samples).sort(), ['sample.css', 'sample.html', 'sample.js', 'sample.json', 'sample.md', 'sample.ts']);
  for (const text of Object.values(samples)) assert(text.length > 0);
});
