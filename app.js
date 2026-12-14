// @ts-check

const XTouch = require('./xtouch');
const MA3 = require('./ma3');
const http = require('http');
const fs = require('fs');
const path = require('path');

let xt;
try {
    xt = new XTouch('X-TOUCH COMPACT');
} catch (error) {
    console.warn(`[X-Touch] ${error.message} Starting virtual controller for the web emulator.`);
    xt = new XTouch('X-TOUCH COMPACT', { virtual: true });
}
// ==========================================
// GLOBAL STATE
// ==========================================
let currentPage = 1;
const storedSettings = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8')) || {}; }
    catch { return {}; }
})();
/** @type {'instant' | 'MA+' | 'no_move' | 'disabled'} */
let touchToSelect = ['instant', 'MA+', 'no_move', 'disabled'].includes(storedSettings.touchToSelect) ? storedSettings.touchToSelect : 'no_move';
let ma3Host = typeof storedSettings.ma3Host === 'string' && storedSettings.ma3Host.trim() ? storedSettings.ma3Host.trim() : '127.0.0.1';
const readPort = (value, fallback) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535 ? Number(value) : fallback;
let ma3InputPort = readPort(storedSettings.ma3InputPort, 9000);
let feedbackPort = readPort(storedSettings.feedbackPort, 9001);
let oscPluginName = typeof storedSettings.oscPluginName === 'string' ? storedSettings.oscPluginName : '';
const ma3 = new MA3(ma3Host, ma3InputPort, feedbackPort);
let isMaShift = false;
let uiMaShiftLatched = false;
let physicalMaShiftDown = false;
let oscStartupState = 'waiting';

// Set to false so holding a "Black" button shows 0% in the UI/Encoder ring WITHOUT moving the physical motor fader
// (or set to true if you want the physical X-Touch motor fader to also slam to 0% while Black is held)
const MOVE_MOTOR_FADER_ON_BLACK = false;

// Track live values and names for Special Executors 1..5
/** @type {Record<number, number>} */
const specialExecValues = { 1: 100, 2: 100, 3: 50, 4: 50, 5: 100 };
/** @type {Record<number, string>} */
const specialExecNames = { 1: '', 2: '', 3: '', 4: '', 5: '' };

// Map SpecialExecutor numbers (2..5) to Right-Middle Encoders (13..16)
/** @type {Record<number, number>} */
const SPECIAL_EXEC_TO_ENCODER = {
    3: 13,
    4: 14,
    2: 15,
    5: 16
};

// Helper to update an X-Touch encoder LED ring (0..100%)
function updateSpecialEncoderRing(enc, val) {
    const clamped = Math.max(0, Math.min(100, val));
    if (clamped === 0) {
        enc.setLedValue(0, true, true);
    } else if (clamped === 100) {
        enc.setLedValue(100, false, true);
    } else {
        enc.setLedValue(clamped, true, false);
    }
}

const ma3Initialization = ma3.initialize().catch(err => {
    console.error('[MA3] OSC startup failed:', err.message);
});

ma3.on('osc', () => {
    if (oscStartupState === 'recovering') return;
    if (oscStartupState !== 'receiving') {
        oscStartupState = 'receiving';
    }
});

(async () => {
    await new Promise(resolve => setTimeout(resolve, 2500));
    await ma3Initialization;
    if (ma3.receivedCount > 0) {
        oscStartupState = 'receiving';
        return;
    }

    oscStartupState = 'recovering';
    console.warn('[MA3] No OSC feedback during startup; cycling OSC Output and restarting the feedback plugin.');
    try { await ma3.configure(ma3Host, ma3InputPort, feedbackPort); }
    catch (err) { console.warn('[MA3] Could not reclaim the feedback port during startup recovery:', err.message); }
    if (/^[a-zA-Z0-9 _-]{1,60}$/.test(oscPluginName)) {
        try { await ma3.restartPlugin(oscPluginName); }
        catch (err) { console.warn('[MA3] Could not restart the feedback plugin:', err.message); }
    } else {
        console.warn('[MA3] No feedback plugin name is configured; skipping plugin restart.');
    }

    await new Promise(resolve => setTimeout(resolve, 3000));
    if (ma3.receivedCount > 0) {
        oscStartupState = 'receiving';
    } else {
        oscStartupState = 'error';
        console.error('[MA3] error: no OSC packets received after startup recovery.');
    }
})();

// Coordinate selection across overlapping fader touches.
/** @type {Set<number>} */
const activeFaderTouches = new Set();
let instantSelectionMade = false;
/** @type {number | null} */
let noMoveSelectionCandidate = null;

// Track live values for #201-#208 faders and #401-#408 executor knobs
/** @type {Record<number, number>} */
const execFaderValues = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
/** @type {Record<number, number>} */
const execKnobValues = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };

// Track LED state, Key assignment, and Selectable status per executor
/** @type {Record<number, 'off' | 'on' | 'blink'>} */
const execLedStates = {};
/** @type {Record<number, string>} */
const execKeyFunctions = {};
/** @type {Record<number, boolean>} */
const execSelectable = {};

// Track momentary Black / Flash overrides per channel (1..8)
/** @type {Record<number, 'black' | 'flash' | null>} */
const channelOverrideMode = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null, 7: null, 8: null };

// Helper to safely select an executor only if it is selectable (e.g. Sequence, not Group Master)
function trySelectExec(execNum) {
    // if (execSelectable[execNum] === false) {
    //     return;
    // }
    ma3.selectExec(execNum);
}

function getUiState() {
    return {
        page: currentPage,
        touchToSelect,
        ma3Host,
        ma3InputPort,
        feedbackPort,
        oscPluginName,
        osc: {
            listening: ma3.feedbackListening,
            outputEnabled: ma3.outputEnabled,
            error: oscStartupState === 'error',
            status: oscStartupState,
            receivedCount: ma3.receivedCount,
            lastMessageAt: ma3.lastMessageAt,
            lastAddress: ma3.lastAddress,
            lastError: ma3.lastError
        },
        maShift: isMaShift,
        virtual: xt.virtual,
        faders: Object.fromEntries(Object.entries(xt.faders).map(([i, f]) => {
            const ch = Number(i);
            let val = f.getValue();
            if (ch >= 1 && ch <= 8) {
                if (channelOverrideMode[ch] === 'black') val = 0;
                else if (channelOverrideMode[ch] === 'flash') val = 127;
            }
            return [i, { value: val, touched: f.isTouched() }];
        })),
        encoders: Object.fromEntries(Object.entries(xt.encoders).map(([i, e]) => [i, { value: e.currentLedValue, mode: e.currentLedMode, led: e.button.ledMode, pressed: e.button.state }])),
        buttons: Object.fromEntries(Object.entries(xt.chButtons).flatMap(([ch, row]) => Object.entries(row).map(([idx, b]) => [`${ch}-${idx}`, { led: b.ledMode, pressed: b.state }]))),
        special: Object.fromEntries(Object.entries(xt.special).map(([i, b]) => [i, { led: b.ledMode, pressed: b.state }]))
    };
}

// The small browser UI runs on the same process and talks to these endpoints.
const WEB_ROOT = path.join(__dirname, 'web');
const webServer = http.createServer((req, res) => {
    const sendJson = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
    };
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(200, getUiState());
    if (req.method === 'POST' && url.pathname === '/api/settings') {
        let body = '';
        req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
        req.on('end', async () => {
            try {
                const settings = JSON.parse(body);
                const validPluginName = value => typeof value === 'string' && (value === '' || /^[a-zA-Z0-9 _-]{1,60}$/.test(value));
                const hostOk = typeof settings.ma3Host === 'string' && /^[a-zA-Z0-9.-]{1,253}$/.test(settings.ma3Host.trim());
                const portOk = value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535;
                if (!['instant', 'MA+', 'no_move', 'disabled'].includes(settings.touchToSelect) || !validPluginName(settings.oscPluginName) || !hostOk || !portOk(settings.ma3InputPort) || !portOk(settings.feedbackPort) || Number(settings.ma3InputPort) === Number(settings.feedbackPort)) return sendJson(400, { error: 'Invalid settings. OSC ports must differ.' });
                const oscConfigChanged = ma3Host !== settings.ma3Host.trim() || ma3InputPort !== Number(settings.ma3InputPort) || feedbackPort !== Number(settings.feedbackPort);
                touchToSelect = settings.touchToSelect;
                oscPluginName = settings.oscPluginName.trim();
                ma3Host = settings.ma3Host.trim();
                ma3InputPort = Number(settings.ma3InputPort);
                feedbackPort = Number(settings.feedbackPort);
                await ma3Initialization;
                if (oscConfigChanged || !ma3.feedbackListening) await ma3.configure(ma3Host, ma3InputPort, feedbackPort);
                fs.writeFileSync(path.join(__dirname, 'settings.json'), JSON.stringify({ touchToSelect, ma3Host, ma3InputPort, feedbackPort, oscPluginName }, null, 2) + '\n');
                sendJson(200, getUiState());
            } catch (error) { sendJson(400, { error: error.message || 'Invalid JSON' }); }
        });
        return;
    }
    if (req.method === 'POST' && url.pathname === '/api/control') {
        let body = '';
        req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
        req.on('end', () => {
            try {
                const action = JSON.parse(body);
                const n = Number(action.index);
                let ok = false;
                if (action.type === 'shift' && action.phase === 'toggle') {
                    uiMaShiftLatched = !uiMaShiftLatched;
                    isMaShift = uiMaShiftLatched || physicalMaShiftDown;
                    ok = true;
                } else if (action.type === 'fader' && Number.isInteger(n) && n >= 1 && n <= 9) {
                    if (action.phase === 'touch') { xt.faders[n]._handleTouch(Boolean(action.pressed)); ok = true; }
                    else if (action.phase === 'move') ok = xt.simulateFader(n, action.value);
                } else if (action.type === 'channel' && Number.isInteger(n) && n >= 1 && n <= 8 && [1,2,3,4].includes(Number(action.button))) {
                    ok = xt.simulateButton(xt.chButtons[n][Number(action.button)], Boolean(action.pressed));
                } else if (action.type === 'special' && Number.isInteger(n) && n >= 1 && n <= 7) {
                    ok = xt.simulateButton(xt.special[n], Boolean(action.pressed));
                } else if (action.type === 'encoder' && Number.isInteger(n) && n >= 1 && n <= 16) {
                    if (action.phase === 'turn' && [-1,1].includes(Number(action.direction))) ok = xt.simulateEncoder(n, Number(action.direction));
                    else if (action.phase === 'press') ok = xt.simulateButton(xt.encoders[n].button, Boolean(action.pressed));
                }
                if (!ok) return sendJson(400, { error: 'Invalid control action' });
                sendJson(200, getUiState());
            } catch { sendJson(400, { error: 'Invalid JSON' }); }
        });
        return;
    }
    if (req.method === 'POST' && url.pathname === '/api/osc/action') {
        let body = '';
        req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
        req.on('end', async () => {
            try {
                const action = JSON.parse(body);
                await ma3Initialization;
                if (action.action === 'output' && typeof action.enabled === 'boolean') {
                    await ma3.setOutputEnabled(action.enabled);
                    return sendJson(200, getUiState());
                }
                if (action.action === 'rebind') {
                    await ma3.configure(ma3Host, ma3InputPort, feedbackPort);
                    return sendJson(200, getUiState());
                }
                if (action.action === 'restart-plugin' && /^[a-zA-Z0-9 _-]{1,60}$/.test(oscPluginName)) {
                    await ma3.restartPlugin(oscPluginName);
                    return sendJson(200, getUiState());
                }
                sendJson(400, { error: 'Set a plugin name or choose a valid OSC action.' });
            } catch (error) { sendJson(400, { error: error.message || 'Invalid OSC action' }); }
        });
        return;
    }
    const requested = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method !== 'GET' || !['index.html', 'app.js', 'style.css'].includes(requested)) return sendJson(404, { error: 'Not found' });
    const file = path.join(WEB_ROOT, requested);
    const types = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'style.css': 'text/css; charset=utf-8' };
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(500); res.end('Web UI files unavailable'); return; }
        res.writeHead(200, { 'Content-Type': types[requested], 'Cache-Control': 'no-store' });
        res.end(data);
    });
});
const webPort = Number(process.env.WEB_PORT || 3000);
webServer.listen(webPort, '0.0.0.0', () => console.log(`[Web UI] http://localhost:${webPort}`));

// Row mapping: #1=10X (Bottom), #2=20X, #3=30X, #4=40X (Top)
const ROW_OFFSET = { 1: 100, 2: 200, 3: 300, 4: 400 };
const ROW_FROM_PREFIX = { 1: 1, 2: 2, 3: 3, 4: 4 };

// Apply or release momentary Black (0%) / Flash (100%) visual override on a channel
function handleExecButtonOverride(ch, execNum, pressed) {
    const keyFunc = execKeyFunctions[execNum] || '';
    if (keyFunc !== 'Black' && keyFunc !== 'Flash' && keyFunc !== 'Swap') return;

    if (pressed) {
        if (keyFunc === 'Black') {
            channelOverrideMode[ch] = 'black';
            xt.encoders[ch].setLedValue(0);
            if (MOVE_MOTOR_FADER_ON_BLACK && !xt.faders[ch].isTouched()) {
                xt.faders[ch].setValue(0);
            }
        } else {
            channelOverrideMode[ch] = 'flash';
            xt.encoders[ch].setLedValue(100);
            if (MOVE_MOTOR_FADER_ON_BLACK && !xt.faders[ch].isTouched()) {
                xt.faders[ch].setValue(127);
            }
        }
    } else {
        channelOverrideMode[ch] = null;
        xt.encoders[ch].setLedValue(Math.max(0, Math.min(100, execKnobValues[ch] || 0)));
        if (MOVE_MOTOR_FADER_ON_BLACK && !xt.faders[ch].isTouched()) {
            const restoredMidi = Math.round(((execFaderValues[ch] || 0) / 100) * 127);
            xt.faders[ch].setValue(restoredMidi);
        }
    }
}

console.log('=== MA3 X-TOUCH BRIDGE ACTIVE ===');

// ==========================================
// 1. LEFT AREA: 8 EXECUTOR CHANNELS
// ==========================================
for (let ch = 1; ch <= 8; ch++) {

    // --- A. Motor Faders (#201 - #208) ---
    const fader = xt.faders[ch];
    const exec200 = 200 + ch;
    let touchStartValue = fader.getValue();
    let movedWhileTouched = false;

    fader.on('change', (midiVal) => {
        if (fader.isTouched() && midiVal !== touchStartValue) {
            movedWhileTouched = true;
        }

        const percent = (midiVal / 127) * 100;
        execFaderValues[ch] = percent;
        ma3.send(`/Page${currentPage}/Fader${exec200}`, percent);
    });

    fader.on('touch', (isTouched) => {
        if (isTouched) {
            touchStartValue = fader.getValue();
            movedWhileTouched = false;
            activeFaderTouches.add(exec200);

            if (touchToSelect === 'instant' && !instantSelectionMade) {
                trySelectExec(exec200);
                instantSelectionMade = true;
            }
            if (touchToSelect === 'MA+' && isMaShift && !instantSelectionMade) {
                trySelectExec(exec200);
                instantSelectionMade = true;
            }
            return;
        }

        if (touchToSelect === 'no_move' && !movedWhileTouched) {
            noMoveSelectionCandidate = exec200;
        }
        movedWhileTouched = false;
        activeFaderTouches.delete(exec200);

        if (activeFaderTouches.size === 0) {
            if (touchToSelect === 'no_move' && noMoveSelectionCandidate !== null) {
                trySelectExec(noMoveSelectionCandidate);
            }
            noMoveSelectionCandidate = null;
            instantSelectionMade = false;
        }
    });

    // --- B. Top Channel Encoders (#401 - #408) ---
    const enc = xt.encoders[ch];
    const exec400 = 400 + ch;
    enc.setLedMode(2); // Fan mode

    enc.on('turn', (dir) => {
        const step = isMaShift ? dir * 5 : dir * 2;
        execKnobValues[ch] = Math.max(0, Math.min(100, (execKnobValues[ch] || 0) + step));

        ma3.send(`/Page${currentPage}/Fader${exec400}`, execKnobValues[ch]);
        ma3.send(`/Page${currentPage}/Encoder${exec400}`, dir);
    });

    // Encoder Push Button (#40X Key)
    enc.button.on('raw_down', () => {
        ma3.pressExecKey(currentPage, exec400, true);
        handleExecButtonOverride(ch, exec400, true);
    });
    enc.button.on('raw_up', () => {
        ma3.pressExecKey(currentPage, exec400, false);
        handleExecButtonOverride(ch, exec400, false);
    });

    // --- C. 4 Flash/Exec Buttons per Channel (#40X, #30X, #20X, #10X) ---
    for (let btnIdx = 1; btnIdx <= 4; btnIdx++) {
        const button = xt.chButtons[ch][btnIdx];
        const execNum = ROW_OFFSET[btnIdx] + ch;

        button.on('raw_down', () => {
            ma3.pressExecKey(currentPage, execNum, true);
            handleExecButtonOverride(ch, execNum, true);
            if (execKeyFunctions[execNum] !== 'Empty') {
                button.setLed('on');
            }
        });

        button.on('raw_up', () => {
            ma3.pressExecKey(currentPage, execNum, false);
            handleExecButtonOverride(ch, execNum, false);
            button.setLed(execLedStates[execNum] || 'off');
        });
    }
}

// ==========================================
// 2. MAIN / SELECTION AREA: Fader 9 -> SpecialExecutor 1
// ==========================================
const mainFader = xt.faders[9];

mainFader.on('touch', (isTouched) => {
    if (isTouched) {
        activeFaderTouches.add(209);
        return;
    }
    activeFaderTouches.delete(209);
});

mainFader.on('change', (midiVal) => {
    const percent = Math.round((midiVal / 127) * 100);
    specialExecValues[1] = percent;
    ma3.setSpecialExec(1, percent);
});

// ==========================================
// 3. RIGHT TOP: 4 MA3 ENCODER WHEELS (Encoders 9 - 12)
// ==========================================
for (let i = 1; i <= 4; i++) {
    const hwEncoderIndex = 8 + i;
    const enc = xt.encoders[hwEncoderIndex];
    enc.setLedMode(1);

    enc.on('turn', (dir) => {
        const step = isMaShift ? dir * 5 : dir;
        ma3.sendEncoder(i, step);
    });

    enc.button.on('single', () => {
        if (isMaShift) ma3.cmd(`Default Encoder ${i}`);
    });
}

// ==========================================
// 4. RIGHT MIDDLE: SPECIAL EXECUTOR ENCODERS (Encoders 13 - 16)
//    Encoder 13 -> SpecialExecutor 3
//    Encoder 14 -> SpecialExecutor 4
//    Encoder 15 -> SpecialExecutor 2
//    Encoder 16 -> SpecialExecutor 5
// ==========================================
for (const [seStr, hwEncIdx] of Object.entries(SPECIAL_EXEC_TO_ENCODER)) {
    const seNum = Number(seStr);
    const enc = xt.encoders[hwEncIdx];
    const initVal = specialExecValues[seNum] ?? 0;

    enc.setLedMode(2); // Fan mode
    enc.setEncValue(initVal);
    updateSpecialEncoderRing(enc, initVal);

    enc.on('turn', (dir) => {
        const step = isMaShift ? dir * 5 : dir * 2;
        specialExecValues[seNum] = Math.max(0, Math.min(100, (specialExecValues[seNum] || 0) + step));
        updateSpecialEncoderRing(enc, specialExecValues[seNum]);
        ma3.setSpecialExec(seNum, specialExecValues[seNum]);
    });

    enc.button.on('raw_down', () => {
        ma3.pressSpecialExec(seNum);
    });
}

// ==========================================
// 5. PROG AREA: SPECIAL BUTTONS (#1 - #7)
// ==========================================

// #1 - MA / SHIFT
xt.special[1].on('raw_down', () => {
    console.log('[MA3 Shift] Pressed');
    physicalMaShiftDown = true;
    isMaShift = uiMaShiftLatched || physicalMaShiftDown;
});
xt.special[1].on('raw_up', () => {
    console.log('[MA3 Shift] Released');
    physicalMaShiftDown = false;
    isMaShift = uiMaShiftLatched || physicalMaShiftDown;
});

xt.special[1].on('single', () => ma3.cmd('Menu "CommandControl"'));

// #2 - PREV
xt.special[2].on('single', () => ma3.cmd(isMaShift ? 'Previous Step' : 'Previous'));
xt.special[2].on('hold', () => ma3.cmd('Previous Page'));

// #3 - NEXT
xt.special[3].on('single', () => ma3.cmd(isMaShift ? 'Next Step' : 'Next'));
xt.special[3].on('hold', () => ma3.cmd('Next Page'));

// #4 - Oops
xt.special[4].on('single', () => { if (isMaShift) { ma3.cmd('Oops'); } else { ma3.pressHardkey("ESC"); } });
xt.special[4].on('hold', () => ma3.cmd('Menu "OopsOverlay"'));

// #5 - STORE
xt.special[5].on('single', () => ma3.pressHardkey(isMaShift ? 'UPDATE' : 'STORE'));
xt.special[5].on('hold', () => ma3.cmd('Menu "StoreOverlay"'));

// #6 - CLEAR
xt.special[6].on('single', () => { if (isMaShift) { ma3.pressHardkey("ESC"); } else { ma3.cmd('ClearActive'); } });
xt.special[6].on('double', () => ma3.cmd('ClearActive'));
xt.special[6].on('triple', () => ma3.cmd('ClearAll'));
xt.special[6].on('hold', () => ma3.cmd('ClearAll'));

// #7 - FULL
xt.special[7].on('single', () => ma3.cmd(isMaShift ? 'Menu "CommandControl"' : 'Full'));
xt.special[7].on('hold', () => ma3.cmd('Menu "MenuSelector"'));

// ==========================================
// 6. INBOUND FEEDBACK & PAGE RECALL (MA3 -> X-TOUCH)
// ==========================================

// A. Page Sync from Lua Broadcaster
ma3.on('page', (newPage) => {
    if (currentPage !== newPage) {
        currentPage = newPage;
        console.log(`[MA3 Sync] Active Page is now Page ${currentPage}`);
    }
});

// B. Command Key LEDs (Clear, Esc)
ma3.on('key', (keyName, state) => {
    const ledMode = state === 1 ? 'on' : 'off';
    if (keyName === 'clear') xt.special[6].setLed(ledMode);
});

// C. Recall Motor Faders (#201-#208) & Encoder Rings (#401-#408)
ma3.on('exec_fader', (execNum, value) => {
    const midiVal = Math.round((value / 100) * 127);

    // Row 200 -> Motor Faders 1-8
    if (execNum >= 201 && execNum <= 208) {
        const ch = execNum - 200;
        execFaderValues[ch] = value;
        if (!xt.faders[ch].isTouched() && !channelOverrideMode[ch]) {
            xt.faders[ch].setValue(midiVal);
        }
    }
    // Row 400 -> Encoder Rings 1-8
    else if (execNum >= 401 && execNum <= 408) {
        const ch = execNum - 400;
        execKnobValues[ch] = value;
        if (!channelOverrideMode[ch]) {
            xt.encoders[ch].setLedValue(Math.max(0, Math.min(100, value)));
        }
    }
});

// D. Recall Executor Button LEDs (#101-#408)
ma3.on('exec_led', (execNum, state) => {
    const prefix = Math.floor(execNum / 100); // 1, 2, 3, or 4
    const ch = execNum % 100;                 // 1..8
    const btnIdx = ROW_FROM_PREFIX[prefix];

    if (ch >= 1 && ch <= 8 && btnIdx) {
        /** @type {'off' | 'on' | 'blink'} */
        const mode = state === 2 ? 'blink' : (state === 1 ? 'on' : 'off');
        execLedStates[execNum] = mode;
        xt.chButtons[ch][btnIdx].setLed(mode);
    }
});

// D2. Track per-slot Key Function & Selectable Flag
ma3.on('exec_key', (execNum, keyFunc) => {
    execKeyFunctions[execNum] = keyFunc;
});

ma3.on('exec_selectable', (execNum, canSelect) => {
    execSelectable[execNum] = canSelect;
});

// E. Real-Time Special Executor Feedback (1 -> Main Fader 9; 2,3,4,5 -> Encoders 15,13,14,16)
ma3.on('special_value', (specialNum, value) => {
    const clamped = Math.max(0, Math.min(100, value));
    specialExecValues[specialNum] = clamped;

    // SpecialExecutor 1 -> Main Fader 9
    if (specialNum === 1) {
        if (!mainFader.isTouched()) {
            const midiVal = Math.round((clamped / 100) * 127);
            mainFader.setValue(midiVal);
        }
        return;
    }

    // SpecialExecutors 2, 3, 4, 5 -> Encoders 15, 13, 14, 16
    const hwEncIdx = SPECIAL_EXEC_TO_ENCODER[specialNum];
    if (hwEncIdx && xt.encoders[hwEncIdx]) {
        updateSpecialEncoderRing(xt.encoders[hwEncIdx], clamped);
    }
});

ma3.on('special_name', (specialNum, name) => {
    specialExecNames[specialNum] = name;
});