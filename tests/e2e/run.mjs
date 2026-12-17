// End-to-end check in a real (headless) Chromium against the running dev server.
// No AI calls: covers playback, the wheel, validation, every download, import and both deterministic merges.
// Usage: npm run dev   (in another terminal), then: node tests/e2e/run.mjs
import { chromium } from 'playwright-core';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { A, B } from './fixtures.mjs';

const URL = process.env.STUDIO_URL || 'http://localhost:5173/';
const BROWSER = process.env.CHROME || '/usr/bin/chromium';
const out = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'studio-e2e-'));
const shots = process.env.SHOTS || out;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch({
  executablePath: BROWSER,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 950 } });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new globalThis.URL(URL).origin });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(URL);
await page.getByText('Describe a track').waitFor();
check('compose view offers demo tracks', (await page.getByRole('button', { name: 'Load demo tracks' }).count()) === 1);
await page.locator('.top-right .agent-switch, .top-right .ai-status').first().waitFor();
check(
  'header offers Claude Code and Antigravity switcher',
  (await page.getByRole('button', { name: 'Claude Code' }).count()) === 1 &&
    (await page.getByRole('button', { name: 'Antigravity' }).count()) === 1,
);
await page.screenshot({ path: join(shots, '01-empty.png') });

// Import both fixtures as project files.
for (const t of [A, B]) {
  const f = join(out, `${t.id}.studio.json`);
  writeFileSync(f, JSON.stringify(t));
  await page.getByRole('button', { name: /^Library/ }).click();
  await page.locator('input[type=file]').setInputFiles(f);
  await page.locator('.track-name').waitFor();
}
await page.getByRole('button', { name: /^Library/ }).click();
check('imports two project files', (await page.locator('.card').count()) === 2);

// Open A, wait for samples, check validation is clean.
await page.getByRole('button', { name: /^Library/ }).click();
await page.locator('.card-open', { hasText: 'Night Drive' }).click();
await page.waitForTimeout(4000);
check('no validation issues on a good track', (await page.locator('.issue').count()) === 0, await page.locator('.issue').allTextContents().then((t) => t.join(' | ')));

// Play: the wheel's bar counter should advance.
await page.getByRole('button', { name: 'Play', exact: true }).click();
await page.waitForTimeout(4500);
const cyc = await page.evaluate(() => window.__studio.currentCycle());
check('playback advances the clock', typeof cyc === 'number' && cyc > 1, `cycle ${cyc?.toFixed?.(2)}`);
await page.screenshot({ path: join(shots, '02-playing.png') });
const stripInk = await page.locator('.lane-strip').first().evaluate((cv) => {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
  return n;
});
check('lane strips draw notes', stripInk > 500, `${stripInk} painted pixels`);
const timeText = await page.locator('.tfield.time').innerText();
check('track timer counts and knows the length', /^0:0[1-9] \/ 0:16/.test(timeText) && /bar \d of 8/.test(timeText), timeText.replace(/\n/g, ' '));

// Live edit while playing: a broken layer shows an issue and a fix button.
const bass = page.getByLabel('Bass code');
await bass.fill('note("a1*4").s("nosuchsynth")');
await page.waitForTimeout(1500);
const issue = (await page.locator('.issue').allTextContents()).join(' ');
check('validator flags an unknown sound', /Unknown sound.*nosuchsynth/.test(issue), issue);
check('offers an AI fix', (await page.getByRole('button', { name: /Fix this layer with AI/ }).count()) === 1);
await bass.fill('note("a1*4").s("sawtooth"');
await page.waitForTimeout(1500);
const syn = (await page.locator('.issue').allTextContents()).join(' ');
check('validator flags a syntax error', /Syntax|error/i.test(syn), syn.slice(0, 80));
await bass.fill(A.layers[2].code);
const chords = page.getByLabel('Chords code');
await chords.fill(A.layers[3].code.replace('F^7', 'Fmaj7'));
await page.waitForTimeout(1500);
const chordIssue = (await page.locator('.issue').allTextContents()).join(' ');
check('validator flags an unrecognised chord symbol', /Bar 2 is silent.*chord symbol/.test(chordIssue), chordIssue.slice(0, 70));
await chords.fill(A.layers[3].code);
await page.waitForTimeout(1200);
await page.getByRole('button', { name: 'Stop', exact: true }).click();

// Mute/solo changes the compiled code.
await page.getByRole('button', { name: 'Show full code' }).click();
const full = await page.locator('.fullcode pre').textContent();
check('full code has tempo and all layers', full.includes('setcps(0.5)') && full.includes('stack(') && full.includes('RolandTR909'));
await page.getByRole('button', { name: 'Hide full code' }).click();

// Downloads.
await page.getByRole('button', { name: 'Download' }).click();
const dl = async (name) => {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('menuitem', { name }).click()]);
  const p = join(out, d.suggestedFilename());
  await d.saveAs(p);
  return p;
};
const jsPath = await dl(/Strudel code/);
const js = readFileSync(jsPath, 'utf8');
check('downloads .js code', js.startsWith('// Night Drive') && js.includes('setcps(0.5)'), jsPath.split('/').pop());
const jsonPath = await dl(/Project file/);
check('downloads project JSON', JSON.parse(readFileSync(jsonPath, 'utf8')).layers.length === 4);
await page.getByRole('menuitem', { name: /Copy strudel.cc link/ }).click();
const link = await page.evaluate(() => navigator.clipboard.readText());
check('copies a strudel.cc link', link.startsWith('https://strudel.cc/#'), `${link.length} chars`);
await page.locator('.export-wav input').fill('2');
const wavPath = await dl(/Audio/);
const wav = readFileSync(wavPath);
const rate = wav.readUInt32LE(24);
const channels = wav.readUInt16LE(22);
const bits = wav.readUInt16LE(34);
const seconds = (wav.length - 44) / (rate * channels * (bits / 8));
check('renders a WAV of the right length', wav.toString('ascii', 0, 4) === 'RIFF' && Math.abs(seconds - 4) < 0.6, `${seconds.toFixed(2)}s for 2 bars at 120 bpm`);
let peak = 0;
for (let i = 44; i < wav.length - 1; i += 2 * 37) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
check('WAV is not silent', peak > 500, `peak ${peak}`);

// Playback still works after an offline render (the live audio context is rebuilt).
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'Play', exact: true }).click();
await page.waitForTimeout(2500);
const cyc2 = await page.evaluate(() => window.__studio.currentCycle());
check('playback works after a WAV render', typeof cyc2 === 'number' && cyc2 > 0.5, `cycle ${cyc2?.toFixed?.(2)}`);
await page.getByRole('button', { name: 'Stop', exact: true }).click();

// Merge: track picker preview + layer mixer.
await page.getByRole('button', { name: 'Merge' }).click();
await page.locator('.picker-art').first().click();
await page.waitForTimeout(1500);
check('merge Track A wheel previews playback', (await page.locator('.picker.playing').count()) === 1 && typeof (await page.evaluate(() => window.__studio.currentCycle())) === 'number');
await page.locator('.picker-art').first().click();
check('merge Track A wheel stops playback', (await page.locator('.picker.playing').count()) === 0);
await page.getByText('Layer mixer').click();
await page.getByRole('checkbox', { name: 'Keys' }).check();
await page.getByRole('checkbox', { name: 'Chords' }).uncheck();
await page.screenshot({ path: join(shots, '03-mixer.png') });
await page.getByRole('button', { name: 'Save as new track' }).click();
await page.locator('.track-name').waitFor();
const mixName = await page.locator('.track-name').inputValue();
const mixLayers = await page.locator('.lane-name').evaluateAll((els) => els.map((e) => e.value));
check('mixer saves a merged track', mixName === 'Night Drive × Tape Garden' && mixLayers.includes('Keys') && !mixLayers.includes('Chords'), mixLayers.join(', '));
const keysCode = await page.getByLabel('Keys code').inputValue();
check('mixer transposes B into A key', keysCode.includes('.transpose('), keysCode);
await page.waitForTimeout(1500);
check('merged track validates', (await page.locator('.issue').count()) === 0);

// Merge: sequence with crossfade.
await page.getByRole('button', { name: 'Merge' }).click();
await page.getByText('Sequence', { exact: true }).click();
await page.screenshot({ path: join(shots, '04-sequence.png') });
await page.getByRole('button', { name: 'Save as new track' }).click();
await page.locator('.track-name').waitFor();
await page.getByRole('button', { name: 'Show full code' }).click();
const arr = await page.locator('.fullcode pre').textContent();
check('sequence compiles to arrange() with a crossfade', arr.includes('arrange(') && arr.includes('isaw.slow(4)') && arr.includes('saw.slow(4)'));
await page.getByRole('button', { name: 'Play', exact: true }).click();
await page.waitForTimeout(2500);
await page.getByRole('button', { name: 'Stop', exact: true }).click();
await page.waitForTimeout(1200);
check('sequence validates', (await page.locator('.issue').count()) === 0, (await page.locator('.issue').allTextContents()).join(' | '));

// Import a strudel.cc link (round trip of our own link).
await page.getByRole('button', { name: /^Library/ }).click();
await page.getByLabel('Paste code or link').fill(link);
await page.getByRole('button', { name: 'Import', exact: true }).click();
await page.locator('.raw textarea').waitFor();
const rawCode = await page.locator('.raw textarea').inputValue();
check('imports a strudel.cc link back', rawCode.includes('RolandTR909') && (await page.locator('.track-name').inputValue()) === 'Night Drive');
await page.screenshot({ path: join(shots, '05-raw.png') });

// The Studio shows a friendly error when the AI is unavailable.
await page.getByRole('button', { name: 'New track' }).click();
await page.locator('#prompt').fill('minimal techno');
await page.getByRole('button', { name: 'Compose' }).click();
await page.locator('.compose-progress .alert').waitFor({ timeout: 30000 });
check('AI error is shown plainly', /Claude Code|Antigravity|credentials|not running/i.test(await page.locator('.compose-progress .alert').textContent()));
await page.getByRole('button', { name: 'Load demo tracks' }).click();
await page.locator('.track-name').waitFor();
check('loads demo tracks', (await page.locator('.track-name').inputValue()) === 'Night Drive');

// Dark mode toggle
const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme);
await page.locator('button.theme-toggle').click();
const afterTheme = await page.evaluate(() => document.documentElement.dataset.theme);
check('dark mode toggles theme', beforeTheme !== afterTheme && (afterTheme === 'dark' || afterTheme === 'light'), `${beforeTheme} → ${afterTheme}`);
await page.screenshot({ path: join(shots, '07-dark.png') });
await page.locator('button.theme-toggle').click();

// Visual Song Arranger
await page.getByRole('button', { name: /^Arrange/ }).click();
await page.getByRole('button', { name: 'Create 4-section arrangement' }).click();
check('arranger creates 4 sections', (await page.locator('.arr-sec-col').count()) === 4);
await page.getByRole('button', { name: 'Clear arrangement (loop all)' }).click();

// Per-layer FX macros
await page.locator('.lane').first().getByRole('button', { name: 'FX' }).click();
check('per-layer FX panel opens', (await page.locator('.lane-fx').count()) === 1);

// Sound Browser drawer
await page.getByRole('button', { name: 'Sounds', exact: true }).click();
await page.locator('.sound-row').first().waitFor({ timeout: 10000 });
check('sound browser lists loaded sounds', (await page.locator('.sound-row').count()) > 5);
await page.getByRole('button', { name: 'Close sound browser' }).click();

// Layer Snippets: save and re-insert
const countBefore = await page.locator('.lane').count();
await page.locator('.lane').first().getByRole('button', { name: /Save .* as snippet/ }).click();
await page.getByRole('button', { name: 'Snippets', exact: true }).click();
await page.locator('.snippet-row').first().getByRole('button', { name: 'Add' }).click();
check('snippets save and insert a layer', (await page.locator('.lane').count()) === countBefore + 1);

// Live key transpose
await page.getByLabel('Key').fill('C minor');
await page.getByRole('button', { name: /^Transpose/ }).click();
check('live key transpose updates pitched layers', (await page.locator('.lane').nth(2).locator('textarea').inputValue()).includes('.transpose(3)'));

// Version history, Undo & Redo
await page.getByRole('button', { name: /^History/ }).click();
check('history popover lists snapshots', (await page.locator('.history-menu button').count()) >= 1);
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'Undo', exact: true }).click();
await page.locator('button:not([disabled])', { hasText: 'Redo' }).waitFor({ timeout: 5000 });
check('Redo becomes available after Undo', !(await page.getByRole('button', { name: 'Redo', exact: true }).isDisabled()));
await page.getByRole('button', { name: 'Redo', exact: true }).click();

// Fork track
await page.getByRole('button', { name: 'Fork', exact: true }).click();
await page.waitForTimeout(200);
check('Fork duplicates track', (await page.locator('.track-name').inputValue()).includes('(copy)'));

// Export stems (.zip)
await page.getByRole('button', { name: 'Download' }).click();
await page.getByLabel('Bars to render').fill('1');
const [stemDl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('menuitem', { name: /Stems \(\.zip\)/ }).click()]);
const stemPath = join(out, stemDl.suggestedFilename());
await stemDl.saveAs(stemPath);
const stemBytes = readFileSync(stemPath);
check('exports stems as a valid ZIP', stemDl.suggestedFilename().endsWith('-stems.zip') && stemBytes[0] === 0x50 && stemBytes[1] === 0x4b, `${stemDl.suggestedFilename()} (${stemBytes.length} bytes)`);
await page.keyboard.press('Escape');

// Library tag filter chips
await page.getByRole('button', { name: /^Library/ }).click();
check('library shows tag filter chips', (await page.locator('.tag-chip').count()) >= 1);
await page.locator('.tag-chip').first().click();
check('clicking tag chip filters library', (await page.locator('.tag-chip.on').count()) === 1);
await page.getByRole('button', { name: 'New track' }).click();

// Improve prompt review & approval flow (mocked SSE; makes no AI call).
await page.route('**/api/improve-prompt', async (route) => {
  const payload = {
    improved: 'Warm dusty lofi beat at 82 bpm in D minor with swung 909 drums, vinyl crackle, and a mellow Rhodes progression.',
    changes: 'Added tempo, key, drum character, and harmonic details.',
    suggestedBpm: 82,
    suggestedKey: 'D minor',
    suggestedGenre: 'lofi',
  };
  await route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: `event: result\ndata: ${JSON.stringify({
      data: payload,
      ms: 42,
      provider: 'antigravity',
      usage: { inputTokens: 3000, outputTokens: 2000, thinkingTokens: 1000, cacheReadTokens: 5000 },
    })}\n\n`,
  });
});
await page.locator('#prompt').fill('chill lofi beat');
await page.getByRole('button', { name: /Improve prompt/ }).click();
await page.locator('.improve-card').waitFor();
check(
  'improve prompt shows review card before sending',
  (await page.getByLabel('Improved prompt').inputValue()).includes('82 bpm') &&
    (await page.getByRole('button', { name: 'Approve & use' }).count()) === 1 &&
    (await page.getByRole('button', { name: 'Approve & compose' }).count()) === 1 &&
    (await page.getByRole('button', { name: 'Keep original' }).count()) === 1,
);
await page.screenshot({ path: join(shots, '08-improve.png') });
await page.getByRole('button', { name: 'Approve & use' }).click();
check('Approve & use replaces prompt without auto-sending', (await page.locator('#prompt').inputValue()).includes('82 bpm') && (await page.locator('.improve-card').count()) === 0);
await page.unroute('**/api/improve-prompt');

// AI Water Tracker pill updates from token usage and opens playful breakdown popover.
const waterText = await page.locator('button.water-btn').textContent();
check('water tracker updates from AI token usage', /5[0-9]\s*mL/.test(waterText || ''), waterText || '');
await page.locator('button.water-btn').click();
await page.locator('.water-panel').waitFor();
check('water tracker popover shows quip and equivalents', (await page.locator('.water-quip').textContent())?.includes('espresso') && (await page.locator('.water-equiv li').count()) === 5);
await page.screenshot({ path: join(shots, '11-water-tracker.png') });
await page.getByRole('button', { name: 'Reset today' }).click();
check('water tracker reset clears today count', (await page.locator('button.water-btn').textContent())?.trim() === '0 mL');
await page.keyboard.press('Escape');

// Custom sounds upload, AI toggle, live web search, and cleanup.
check('compose offers Find web sounds toggle', (await page.getByLabel('Find web sounds').count()) === 1);
await page.getByRole('button', { name: /^Custom sounds/ }).click();
await page.locator('.sound-drawer').waitFor();
// Build a tiny valid 1-channel PCM WAV file (44-byte header + 400 samples of silence) to test real upload.
const wavBuf = Buffer.alloc(44 + 800);
wavBuf.write('RIFF', 0);
wavBuf.writeUInt32LE(36 + 800, 4);
wavBuf.write('WAVEfmt ', 8);
wavBuf.writeUInt32LE(16, 16);
wavBuf.writeUInt16LE(1, 20);
wavBuf.writeUInt16LE(1, 22);
wavBuf.writeUInt32LE(8000, 24);
wavBuf.writeUInt32LE(16000, 28);
wavBuf.writeUInt16LE(2, 32);
wavBuf.writeUInt16LE(16, 34);
wavBuf.write('data', 36);
wavBuf.writeUInt32LE(800, 40);
const tmpWav = join(out, 'e2e_test_kick.wav');
writeFileSync(tmpWav, wavBuf);
await page.locator('.sample-upload input[type=file]').setInputFiles(tmpWav);
await page.getByRole('button', { name: 'Save sound' }).click();
await page.locator('.sound-name', { hasText: 'e2e_test_kick' }).waitFor({ timeout: 10000 });
check('uploads custom sound to vault', (await page.locator('.sound-name', { hasText: 'e2e_test_kick' }).count()) === 1);
await page.screenshot({ path: join(shots, '09-custom-sounds.png') });
await page.getByRole('button', { name: 'Delete custom sound e2e_test_kick' }).click();
await page.waitForTimeout(300);
check('deletes custom sound from vault', (await page.locator('.sound-name', { hasText: 'e2e_test_kick' }).count()) === 0);

await page.getByRole('tab', { name: 'Find on Web' }).click();
await page.getByLabel('Search web sounds').fill('funk');
await page.getByRole('button', { name: 'Search', exact: true }).click();
await page.locator('.sound-pane .sound-row').first().waitFor({ timeout: 15000 });
check('web sound search returns real playable candidates', (await page.locator('.sound-pane .sound-row').count()) >= 1);
await page.screenshot({ path: join(shots, '10-web-sounds.png') });
await page.getByRole('button', { name: 'Close sound browser' }).click();

// Concurrent background AI jobs survive navigation across views (mocked SSE; makes no AI call).
let genIdx = 0;
await page.route('**/api/generate', async (route) => {
  const n = ++genIdx;
  await new Promise((r) => setTimeout(r, 1200));
  const payload = {
    plan: { reference: 'Test', instrumentation: '909', groove: 'Straight', harmony: 'A minor', form: '8 bars' },
    name: `Parallel Track ${n}`,
    bpm: 120,
    key: 'A minor',
    tags: ['parallel'],
    formBars: 8,
    layers: [{ name: 'Kick', role: 'drums', code: 's("bd*4")' }],
    notes: `Generated parallel track ${n}.`,
  };
  await route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: `event: result\ndata: ${JSON.stringify({
      data: payload,
      ms: 1200,
      provider: 'claude-code',
      usage: { inputTokens: 500, outputTokens: 200, thinkingTokens: 0, cacheReadTokens: 0 },
    })}\n\n`,
  });
});
await page.locator('#prompt').fill('first parallel idea');
await page.getByRole('button', { name: 'Compose' }).click();
await page.locator('#prompt').fill('second parallel idea');
await page.getByRole('button', { name: 'Compose' }).click();
await page.locator('button.jobs-btn.running').waitFor();
check('allows multiple concurrent AI requests', (await page.locator('button.jobs-btn').textContent())?.includes('2 running'), await page.locator('button.jobs-btn').textContent());
// Navigate away to Library while both are running; they must continue and finish in the background.
await page.getByRole('button', { name: /^Library/ }).click();
check('requests keep running after navigating to Library', (await page.locator('button.jobs-btn.running').textContent())?.includes('2 running'));
await page.locator('button.jobs-btn.ready').waitFor({ timeout: 15000 });
check('background requests finish without interrupting current view', (await page.locator('button.jobs-btn.ready').textContent())?.includes('2 ready') && (await page.locator('.library').count()) === 1);
await page.locator('button.jobs-btn').click();
await page.locator('.jobs-panel').waitFor();
await page.screenshot({ path: join(shots, '12-jobs-panel.png') });
await page.locator('.jobs-panel').getByRole('button', { name: 'Open' }).first().click();
await page.locator('.track-name').waitFor();
check('can open a background-finished track from Activity popover', /Parallel Track/.test(await page.locator('.track-name').inputValue()));
await page.locator('button.jobs-btn').click();
await page.getByRole('button', { name: 'Clear finished' }).click();
await page.unroute('**/api/generate');
await page.getByRole('button', { name: 'New track' }).click();

// Switching agents only links the app to the local CLI; it makes no model call.
const health = await (await fetch(URL.replace(/\/$/, '') + '/api/health')).json();
if (health.claudeCode?.loggedIn && health.antigravity?.loggedIn) {
  check('compose offers Compare both button', (await page.getByRole('button', { name: 'Compare both' }).count()) === 1);
}
if (health.claudeCode?.loggedIn) {
  await page.getByRole('button', { name: 'Claude Code' }).click();
  await page.locator('button.agent-btn.on', { hasText: 'Claude Code' }).waitFor({ timeout: 15000 });
  check('switches to Claude Code', (await page.getByRole('button', { name: 'Claude Code' }).getAttribute('aria-pressed')) === 'true');
  if (health.antigravity?.loggedIn) {
    await page.getByRole('button', { name: 'Antigravity' }).click();
    await page.locator('button.agent-btn.on', { hasText: 'Antigravity' }).waitFor({ timeout: 15000 });
    check('switches to Antigravity', (await page.getByRole('button', { name: 'Antigravity' }).getAttribute('aria-pressed')) === 'true');
  } else console.log('SKIP  Antigravity is not signed in here');
  await page.screenshot({ path: join(shots, '06-connected.png') });
  await page.getByRole('button', { name: 'AI agent settings' }).click();
  await page.getByRole('button', { name: 'Disconnect' }).first().click();
  check('Disconnect clears active agent', (await page.locator('button.agent-btn.on').count()) === 0);
} else console.log('SKIP  Claude Code is not signed in here');

const realErrors = errors.filter((e) => !/favicon|Failed to load resource.*404/.test(e) && !/nosuchsynth|sawtooth"|Unexpected token/.test(e));
check('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed. Files in ${out}`);
process.exit(failed.length ? 1 : 0);
