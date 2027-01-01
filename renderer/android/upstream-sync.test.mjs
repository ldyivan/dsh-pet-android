import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const parse = (path) => ts.createSourceFile(path, readFileSync(new URL(path, root), 'utf8'), ts.ScriptTarget.Latest, true);
const compile = (text) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;

// 直接执行源文件里的播放回执实现，不复制业务逻辑，也不启动整个 WebView 宿主。
test('Android：playing 保留活跃记录，新点播取消旧场并唤醒等待者', (t) => {
  const file = parse('android/host.ts');
  const start = file.statements.findIndex((node) => ts.isVariableStatement(node)
    && node.declarationList.declarations.some((decl) => decl.name.getText(file) === 'REPORTABLE_STATUSES'));
  const end = file.statements.findIndex((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'parseWaitQuery');
  assert.ok(start >= 0 && end > start, '应找到当前宿主的播放回执区块');
  const code = compile(file.statements.slice(start, end).map((node) => node.getText(file)).join('\n'));
  const api = new Function('window', 'clearTimeout', code + '\nreturn { createPlayback, reportPlayback, waitPlaybackRecord, playbackActiveByPet, playbackWaiters };')({ setTimeout }, clearTimeout);
  const first = api.createPlayback('main', 'A');
  const seen = [];
  const cancelWait = api.waitPlaybackRecord(first.playbackId, ['ended', 'failed', 'cancelled'], 10000,
    (record, matched) => seen.push({ status: record.status, matched }));
  t.after(() => cancelWait?.());

  assert.equal(api.reportPlayback(first.playbackId, 'playing'), 'ok');
  assert.equal(api.playbackActiveByPet.get('main'), first.playbackId, 'playing 不是终态，仍需登记为活跃');
  assert.deepEqual(seen, [], '不能提前唤醒只等待终态的调用方');

  const second = api.createPlayback('main', 'B');
  assert.equal(first.status, 'cancelled');
  assert.equal(first.reason, 'superseded');
  assert.equal(second.status, 'accepted');
  assert.equal(api.playbackActiveByPet.get('main'), second.playbackId);
  assert.deepEqual(seen, [{ status: 'cancelled', matched: true }]);
  assert.equal(api.playbackWaiters.size, 0);
  assert.equal(api.reportPlayback(first.playbackId, 'ended'), 'ignored', '旧场迟到回执不得覆盖取消态');
  assert.equal(api.playbackActiveByPet.get('main'), second.playbackId, '旧场回执不得清掉新场');
  assert.equal(api.reportPlayback(second.playbackId, 'ended'), 'ok');
  assert.equal(api.playbackActiveByPet.has('main'), false, '终态必须清除活跃记录');
});

// 定位实际 createWalk 的 play 回调，验证同名动作也会获得新的动画序号。
test('移动：连续播放同名动画仍递增序号', () => {
  const file = parse('src/client/pet/card/motion.ts');
  const callbacks = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'createWalk') {
      const options = node.arguments[0];
      assert.ok(ts.isObjectLiteralExpression(options));
      const play = options.properties.find((prop) => prop.name?.getText(file) === 'play');
      assert.ok(play && ts.isPropertyAssignment(play), '应找到走位驱动的 play 回调');
      callbacks.push(play.initializer.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.equal(callbacks.length, 1);
  let seq = 7;
  let once = true;
  let anim = '同名移动动作';
  const play = new Function('card', 'setOnce', 'setAnim', compile('const play = ' + callbacks[0] + ';') + '\nreturn play;')(
    { actions: { bumpSeq: () => { seq += 1; } } },
    (value) => { once = value; },
    (value) => { anim = value; },
  );
  play('同名移动动作');
  assert.equal(seq, 8);
  play('同名移动动作');
  assert.equal(seq, 9, '名称及 once 未变时，动画序号仍必须更新');
  assert.equal(once, true);
  assert.equal(anim, '同名移动动作');
});
