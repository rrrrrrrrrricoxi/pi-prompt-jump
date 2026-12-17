// Native-layout regression. Synthetic content only; no sessions, services or models.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { jiti, tuiPath, tuiRoot, hostImport } from './runtime.mjs';
const { Container, Text, ScrollView, VStack } = await import(pathToFileURL(tuiPath));
const { VIEWPORT_TUI } = await import(pathToFileURL(`${tuiRoot}/dist/tui.js`));
const { renderLayoutFrame } = await import(pathToFileURL(`${tuiRoot}/dist/layout.js`));
const { UserMessageComponent, AssistantMessageComponent } = await hostImport('index.js');
const { initTheme, theme, getMarkdownTheme } = await hostImport('modes/interactive/theme/theme.js');
const { installStrip } = await jiti.import(new URL('../controller.ts', import.meta.url).pathname);
const { collectPrompts } = await jiti.import(new URL('../navigation.ts', import.meta.url).pathname);
initTheme('dark', false);
const usage = { input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0, cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0} };
function fixture(install = installStrip) {
  const document = new Container();
  let leafRenders = 0, documentRenders = 0, requests = 0;
  for (let i = 0; i < 12; i++) {
    document.addChild(new UserMessageComponent(`Invented prompt ${i + 1}`, getMarkdownTheme(), 1));
    const reply = new AssistantMessageComponent({ role:'assistant', content:[{type:'text',text:('Invented reply with 中文 and wrapping. '.repeat(12)+'\n\n').repeat(100)}], api:'fixture',provider:'fixture',model:'fixture', usage,stopReason:'stop',timestamp:0 }, false,getMarkdownTheme(),undefined,1);
    const render = reply.render;
    reply.render = function(width) { leafRenders++; return render.call(this,width); };
    document.addChild(reply);
  }
  const live = new Text('live output', 0, 0); document.addChild(live);
  const scroll = new ScrollView(document,{follow:'end',primary:true});
  const nativeUpdateLayout = scroll.updateLayout;
  const editor = new Text('draft',0,0);
  const original = new VStack([{component:scroll,basis:0,grow:1},{component:editor}]);
  let root = original;
  const render = document.render;
  document.render = function(width) { documentRenders++; return render.call(this,width); };
  const nativeRender = document.render;
  const tui = {mode:'fullscreen',[VIEWPORT_TUI]:true,terminal:{columns:206,rows:56},getMountedRoots:()=>[root],setLayoutRoot:value=>{root=value;},requestRender:()=>{requests++;}};
  const control = install(tui,theme);
  const frame = (width=206,height=56,reuse) => {tui.terminal.columns=width;return renderLayoutFrame(root,width,height,()=>{requests++;},reuse);};
  return {document,scroll,live,editor,tui,control,frame,nativeRender,nativeUpdateLayout,counts:()=>({leafRenders,documentRenders,requests})};
}
const f = fixture();
f.frame(); f.frame();
const counts = f.counts();
for (let i=0;i<20;i++) f.control.strip.render(206);
assert.equal(f.counts().documentRenders,counts.documentRenders,'strip must never render chat');
assert.equal(f.counts().leafRenders,counts.leafRenders,'strip must never render reply leaves');
for(let i=0;i<10;i++) { f.editor.setText(`draft ${i}`); f.frame(); }
assert.equal(f.counts().documentRenders-counts.documentRenders,10,'one native document render per input frame');
assert.equal(f.counts().leafRenders-counts.leafRenders,120,'one render per reply per input frame');
for (const width of [120,206,80,206]) {
  f.frame(width); f.frame(width);
  const expected=collectPrompts(f.document,width);
  assert.deepEqual(f.control.prompts(),expected.anchors,'resize anchors match rendered layout');
}
// requestViewRender uses the previous frame cache. The sticky label must still
// update on scroll without invoking document.render or any reply render.
let cachedFrame = f.frame();
f.scroll.scrollTo(0,{disableFollow:true});
cachedFrame = f.frame(206,56,cachedFrame.renderCache);
assert.match(cachedFrame.lines[0],/Invented prompt 1 /);
f.scroll.scrollTo(f.control.prompts()[5].row,{disableFollow:true});
// prompts() above intentionally refreshes for a command; measure cache-only pass.
const viewAfterPrompt = f.counts();
cachedFrame = f.frame(206,56,cachedFrame.renderCache);
assert.match(cachedFrame.lines[0],/Invented prompt 6 /);
assert.equal(f.counts().documentRenders,viewAfterPrompt.documentRenders,'view-only scroll must reuse chat');
f.scroll.scrollToEnd(); f.frame();
const beforeStream=f.control.prompts();
f.live.setText('streamed line\n'.repeat(30)); f.frame(); f.frame();
assert.deepEqual(f.control.prompts(),beforeStream,'tail streaming preserves preceding anchors');
const appended = new UserMessageComponent('New live prompt',getMarkdownTheme(),1);
f.document.addChild(appended); f.frame(); f.frame();
assert.equal(f.control.prompts().at(-1).text,'New live prompt');
assert.match(f.control.strip.render(206)[0],/Prompt \d+\/13/);
f.scroll.scrollTo(0,{disableFollow:true});
f.control.jumpTo(6);
assert.equal(f.scroll.scrollTop, f.control.prompts()[6].row,'jump targets fresh live layout');
// Collapse/expand equivalent native child-tree changes between frames.
const removed=f.document.children.splice(1,1)[0]; f.frame(); f.frame();
assert.deepEqual(f.control.prompts(),collectPrompts(f.document,206).anchors);
f.document.children.splice(1,0,removed); f.frame(); f.frame();
assert.deepEqual(f.control.prompts(),collectPrompts(f.document,206).anchors);
const stable=f.counts().requests; f.frame(); f.frame();
assert.equal(f.counts().requests,stable,'stable layout must not create render loops');
f.frame(206,6); f.live.setText('hidden header stream\n'.repeat(80)); f.frame(206,6);
const hidden=f.counts().requests; f.frame(206,6);f.frame(206,6);
assert.equal(f.counts().requests,hidden,'hidden header must not create render loops');
// Height-only resize: document.render runs before ScrollView.updateLayout.
f.scroll.scrollToEnd(); f.frame(206,56); f.frame(206,56);
f.frame(206,6); f.frame(206,6);
let resizedFrame = f.frame(206,56);
resizedFrame = f.frame(206,56,resizedFrame.renderCache);
const anchorAtTop = f.control.prompts().filter(a=>a.row<=f.scroll.scrollTop).at(-1);
assert.ok(resizedFrame.lines[0].includes(anchorAtTop.label),'header follows post-layout viewport state');
f.control.dispose(); assert.equal(f.document.render,f.nativeRender,'dispose restores exact native render');
assert.equal(f.scroll.updateLayout,f.nativeUpdateLayout,'dispose restores exact native viewport update');
console.log('PASS: native input frames render each reply once; strip adds zero chat renders; streaming, appended prompts, resize, tree changes, fresh jumps, hidden header, disposal and render-loop guards');
if (process.env.PI_PROMPT_JUMP_BASELINE) {
 const {installStrip:baseline} = await jiti.import(`${process.env.PI_PROMPT_JUMP_BASELINE}/controller.ts`);
 for (const [name,install] of [['baseline',baseline],['fixed',installStrip]]) {
  const sample=fixture(install); sample.frame(); sample.frame();
  const before=sample.counts(); const times=[];
  for(let i=0;i<20;i++) {sample.editor.setText(`draft ${i}`);const start=performance.now();sample.frame();times.push(performance.now()-start);}
  console.log(JSON.stringify({name,width:206,rows:56,prompts:12,frames:20,documentRenders:sample.counts().documentRenders-before.documentRenders,replyRenders:sample.counts().leafRenders-before.leafRenders,medianMs:times.sort((a,b)=>a-b)[10],maxMs:Math.max(...times)}));
  sample.control.dispose();
 }
}
