import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createMenuActions } from '../src/client/pet/menu-actions.ts';
import { createWalk } from '../src/client/pet/motion/walk.ts';
import { createOwnAnimation } from '../src/client/pet/animation/animation.ts';

// 运行 Android 入口里的真实辅助定时器，不启动 DOM 注入和整个玩法。
function chaseControl(findFrontVideo) {
  const source = readFileSync(new URL('./baifan-entry.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('baifan-entry.ts', source, ts.ScriptTarget.Latest, true);
  const fn = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'startChaseLoopControl');
  assert.ok(fn, '应找到实际的追饭视频控制入口');
  const code = ts.transpileModule(fn.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  let tick;
  let chasing = false;
  const start = new Function('window', 'show', 'findFrontVideo', 'let chaseLoopTimer = 0;\n' + code + '\nreturn startChaseLoopControl;')(
    { setInterval: (callback) => { tick = callback; return 1; } },
    { isChasing: () => chasing, facing: () => 'left' },
    findFrontVideo,
  );
  start();
  assert.equal(typeof tick, 'function');
  return { tick, setChasing: (value) => { chasing = value; } };
}

function video() {
  const classes = new Set();
  const listeners = new Map();
  return {
    style: {}, src: '', loop: false, duration: 10, currentTime: 0,
    classList: { add: (x) => classes.add(x), remove: (x) => classes.delete(x), contains: (x) => classes.has(x) },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
    fire: (name) => listeners.get(name)?.(),
    load() {}, pause() {}, play: () => Promise.resolve(),
  };
}

for (const name of ['螃蟹走路', '原地漂浮踏步', '原地左转奔跑', '侧身急躁跑']) {
  test('移动朝向与位移一致：' + name, (t) => {
    const previousRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (callback) => { frame = callback; return 1; };
    t.after(() => { globalThis.requestAnimationFrame = previousRaf; });
    let frame;
    for (const path of ['menu', 'auto']) {
      for (const facing of ['left', 'right']) {
        const videos = [video(), video()];
        const root = { style: { left: '400px', top: '200px' } };
        const moves = { default: { minDist: 100, maxDist: 100, margin: 16, leadSec: 0.2, tailSec: 0.3 }, actions: [{ name }] };
        const animations = { idle: ['idle'], turn: [], drag: [], clicks: [], moves, categories: [], events: {} };
        let walk;
        let current = 'idle';
        const ownAnim = createOwnAnimation({
          videoA: () => videos[0], videoB: () => videos[1],
          cfg: () => ({ id: 'main', animations }), currentAnim: () => current,
          workStatus: () => null, facing: () => facing, report() {}, clearCuePlayback() {},
          onFrontReady: (el) => walk.start(el), onEnded() {}, isDragging: () => false, initiallyFrozen: false,
          loader: { load: (_url, handlers) => handlers.onObjectUrl('blob:test'), release() {}, abortAll() {} },
        });
        walk = createWalk({
          root: () => root, center: () => ({ x: 500, y: 250 }),
          metrics: () => ({ size: 200, halfW: 100, halfH: 50, sideAllow: 0 }),
          moves: () => moves, facing: () => facing, viewport: () => ({ width: 1000, height: 500 }),
          isFlying: () => false,
          play: (anim) => { current = anim; ownAnim.switchTo(anim, true, null); },
          setBox() {}, commit() {},
        });
        if (path === 'menu') {
          createMenuActions({
            petId: 'main', animations: () => animations, isFacingRight: () => facing === 'right', faceLeft() {},
            tryMove: walk.tryMove, stopMove: walk.stop, stopThrow() {}, playOnce() {}, resetPosition() {},
            openChat() {}, openTodo() {}, openNote() {}, report() {}, applyMerged() {}, warn() {},
          }).run({ label: name, anim: name });
        } else {
          assert.equal(walk.tryMove(), name);
        }
        videos[1].fire('loadeddata');
        const front = ownAnim.frontVideo();
        assert.equal(front, videos[1]);
        const expectedMirror = facing === 'right' ? 'scaleX(-1)' : '';
        assert.equal(front.style.transform, expectedMirror, '主渲染器应先正确设置朝向');
        front.currentTime = 5;
        frame();
        const dx = Number.parseFloat(root.style.left) - 400;
        assert.equal(Math.sign(dx), facing === 'right' ? 1 : -1, '移动规划应沿当前朝向行进');

        // 重现主渲染器之后、每 500ms 运行的非追饭分支。
        chaseControl(() => front).tick();
        assert.equal(front.style.transform, expectedMirror, path + '/' + facing + '：空闲辅助定时器不得把视频翻回反向');
        ownAnim.dispose();
      }
    }
  });
}

test('追饭继续控制自己的镜像，退出后保留主渲染器设置的朝向', () => {
  let front = video();
  const control = chaseControl(() => front);
  control.setChasing(true);
  front.style.transform = 'scaleX(-1)';
  control.tick();
  assert.equal(front.style.transform, '');
  assert.equal(front.loop, true);
  control.setChasing(false);
  front = video();
  front.style.transform = 'scaleX(-1)';
  control.tick();
  assert.equal(front.loop, false);
  assert.equal(front.style.transform, 'scaleX(-1)');
});
