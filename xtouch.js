// @ts-check

const easymidi = require('easymidi');
const EventEmitter = require('events');

/** @typedef {import('easymidi').Input} MidiInput */
/** @typedef {import('easymidi').Output} MidiOutput */
/** @typedef {'off' | 'on' | 'blink' | boolean} LedMode */
/** @typedef {{ type: 'button', obj: HardwareButton }} NoteRoute */
/** @typedef {{ type: 'fader', obj: Fader } | { type: 'encoder', obj: Encoder } | { type: 'touch', obj: Fader }} ControlRoute */

// ==========================================
// CONFIGURATION MAPPING
// Update these IDs based on your specific X-Touch Editor setup
// ==========================================
const MAP = {
    // [CC, TouchCC]
    FADERS: {
        1: [1, 101], 2: [2, 102], 3: [3, 103], 4: [4, 104],
        5: [5, 105], 6: [6, 106], 7: [7, 107], 8: [8, 108],
        9: [9, 109] // MAIN
    },
    // [CC, PushNote]
    ENCODERS: {
        1: [10, 0],   2: [11, 1],   3: [12, 2],   4: [13, 3],
        5: [14, 4],   6: [15, 5],   7: [16, 6],   8: [17, 7],
        9: [18, 8],  10: [19, 9],  11: [20, 10], 12: [21, 11],
        13: [22, 12], 14: [23, 13], 15: [24, 14], 16: [25, 15]
    },
    // Flash buttons per channel [Note1, Note2, Note3, Note4]
    CH_BUTTONS: {
        1: [40, 32, 24, 16],
        2: [41, 33, 25, 17],
        3: [42, 34, 26, 18],
        4: [43, 35, 27, 19],
        5: [44, 36, 28, 20],
        6: [45, 37, 29, 21],
        7: [46, 38, 30, 22],
        8: [47, 39, 31, 23]
    },
    // Special Buttons [Note]
    SPECIAL: {
        1: 48, // MA/Main
        2: 49, // Prev
        3: 50, // Next
        4: 51, // Loop/ESC
        5: 52, // Record/Store
        6: 53, // Stop/Clear
        7: 54  // Play/FULL
    }
};

// ==========================================
// COMPONENT CLASSES
// ==========================================

/**
 * MIDI button with immediate single-click, double-click notification, hold,
 * and LED handling. Events: `raw_down`, `raw_up`, `hold`, `single`, and `double`.
 * `single` fires on every short release without waiting for the double-click window;
 * `double` is an additional event on the second short release.
 */
class HardwareButton extends EventEmitter {
    /**
     * Create a button wrapper for a MIDI note.
     * @param {number} note MIDI note number used by this button.
     * @param {MidiOutput} midiOutput MIDI output used to control the button LED.
     */
    constructor(note, midiOutput) {
        super();
        this.note = note;
        this.output = midiOutput;
        /** @type {LedMode} Requested LED state, restored after each release. */
        this.ledMode = 'off';
        
        this.state = false;
        this.clickCount = 0;
        /** @type {number | null} Timestamp when the current press began. */
        this.pressStartedAt = null;
        /** @type {ReturnType<typeof setTimeout> | null} */
        this.clickTimer = null;
        /** @type {ReturnType<typeof setTimeout> | null} */
        this.holdTimer = null;
        this.isHeld = false;

        this.DOUBLE_CLICK_TIME = 250;
        this.LONG_PRESS_TIME = 500;
    }

    /**
     * Set and remember the button LED state. The state is resent after release
     * because the hardware may turn the LED off while the button is pressed.
     * @param {LedMode} mode `off`, `on`, `blink`, or a boolean (`true` means on).
     * @returns {void}
     */
    setLed(mode) {
        this.ledMode = mode;
        this._sendLedState();
    }

    /** Send the currently remembered LED state to the controller. @returns {void} */
    _sendLedState() {
        let velocity = 0;
        if (this.ledMode === 'on' || this.ledMode === true) velocity = 127;
        else if (this.ledMode === 'blink') velocity = 1;
        
        this.output.send('noteon', { note: this.note, velocity, channel: 0 });
    }

    /** Process a MIDI button press. @returns {void} */
    _handleDown() {
        this.state = true;
        this.pressStartedAt = Date.now();
        this.emit('raw_down');

        this.isHeld = false;

        if (this.holdTimer) clearTimeout(this.holdTimer);

        this.holdTimer = setTimeout(() => {
            this.isHeld = true;
            this.clickCount = 0;
            if (this.clickTimer) clearTimeout(this.clickTimer);
            this.clickTimer = null;
            this.emit('hold');
        }, this.LONG_PRESS_TIME);
    }

    /** Process a MIDI button release. @returns {void} */
    _handleUp() {
        // Ignore duplicate or unmatched release messages.
        if (!this.state) return;

        const pressDuration = this.pressStartedAt === null
            ? 0
            : Date.now() - this.pressStartedAt;

        this.state = false;
        this.pressStartedAt = null;
        this.emit('raw_up');
        this._sendLedState();

        if (this.holdTimer) clearTimeout(this.holdTimer);
        this.holdTimer = null;

        const wasLongPress = this.isHeld || pressDuration >= this.LONG_PRESS_TIME;
        if (wasLongPress) {
            // The timer may not have run yet if the event loop was busy.
            if (!this.isHeld) this.emit('hold');
            this.isHeld = false;
            this.clickCount = 0;
            if (this.clickTimer) clearTimeout(this.clickTimer);
            this.clickTimer = null;
            return;
        }

        // Fire immediately on release; do not wait to see whether this becomes
        // a double click.
        this.emit('single');

        if (this.clickCount === 0) {
            this.clickCount = 1;
            this.clickTimer = setTimeout(() => {
                this.clickCount = 0;
                this.clickTimer = null;
            }, this.DOUBLE_CLICK_TIME);
        } else {
            if (this.clickTimer) clearTimeout(this.clickTimer);
            this.clickTimer = null;
            this.emit('double');
            this.clickCount = 0;
        }
    }
}

/** Motor fader that tracks position and touch state. Events: `change` (value) and `touch` (boolean). */
class Fader extends EventEmitter {
    /**
     * Create a motor fader wrapper.
     * @param {number} cc MIDI CC used for the fader position.
     * @param {number} touchCC MIDI CC used for the touch state (0 = released, nonzero = touched).
     * @param {MidiOutput} midiOutput MIDI output used to move the motor.
     */
    constructor(cc, touchCC, midiOutput) {
        super();
        this.cc = cc;
        this.touchCC = touchCC;
        this.output = midiOutput;
        this.currentValue = 0;
        this.touched = false;
    }

    /** Move the motor to a MIDI value unless the fader is being touched. @param {number} val Value from 0 to 127. @returns {void} */
    setValue(val) {
        if (!this.touched) {
            const safeVal = Math.max(0, Math.min(127, val));
            this.output.send('cc', { controller: this.cc, value: safeVal, channel: 0 });
            this.currentValue = safeVal;
        }
    }

    /** @returns {number} Most recently received or commanded fader value. */
    getValue() { return this.currentValue; }
    /** @returns {boolean} Whether the fader is currently touched. */
    isTouched() { return this.touched; }

    /** Update touch state and emit the `touch` event. @param {boolean} state @returns {void} */
    _handleTouch(state) {
        this.touched = state;
        this.emit('touch', state);
    }

    /** Update position and emit the `change` event. @param {number} val MIDI value from 0 to 127. @returns {void} */
    _handleMove(val) {
        this.currentValue = val;
        this.emit('change', val);
    }
}

/** Rotary encoder with a push button and LED ring. Emits `turn` (direction: -1 or 1, raw value). */
class Encoder extends EventEmitter {
    /**
     * Create a rotary encoder wrapper.
     * @param {number} cc MIDI CC used for encoder movement and LED feedback.
     * @param {number} pushNote MIDI note used by the encoder push button.
     * @param {MidiOutput} midiOutput MIDI output used for LED feedback.
     */
    constructor(cc, pushNote, midiOutput) {
        super();
        this.cc = cc;
        this.output = midiOutput;
        this.button = new HardwareButton(pushNote, midiOutput);
        this.currentLedValue = 0;
        this.currentLedMode = 0; // 0:Single, 1:Pan, 2:Fan, 3:Spread, 4:Trim
        /** @type {number | null} */
        this.previousTurnValue = null;
    }

    /** Set the encoder LED ring mode (0–4). Values are clamped to that range. @param {number} modeIndex @returns {void} */
    setLedMode(modeIndex) {
        this.currentLedMode = Math.max(0, Math.min(4, modeIndex));
        this.setLedValue(this.currentLedValue); // Refresh with new mode
    }

    /** Set the encoder LED ring value (0–127). Values are clamped to that range. @param {number} val @returns {void} */
    setLedValue(val) {
        this.currentLedValue = Math.max(0, Math.min(127, val));
        
        if (this.currentLedValue === 0 && this.currentLedMode !== 1) {
            this.output.send('cc', { controller: this.cc, value: 0, channel: 0 });
            return;
        }

        // Calculate offset based on mode (0, 16, 32, 48, 64)
        const offset = this.currentLedMode * 16;
        // Map 0-127 to 1-13 LEDs
        const step = Math.max(1, Math.round((this.currentLedValue / 127) * 13));
        
        this.output.send('cc', { controller: this.cc, value: offset + step, channel: 0 });
    }

    /** Update the absolute encoder position and emit `turn` when direction changes. @param {number} val MIDI value from 0 to 127. @returns {void} */
    _handleTurn(val) {
        const previous = this.previousTurnValue;
        this.previousTurnValue = val;

        // The first absolute position establishes a baseline; subsequent
        // positions indicate direction. Repeated endpoint values represent
        // movement across the 0/127 boundary.
        if (previous === null) return;

        let direction = 0;
        if (val < previous || (val === previous && previous === 0)) direction = -1;
        else if (val > previous || (val === previous && previous === 127)) direction = 1;

        if (direction === 0) return;
        this.emit('turn', direction, val);
    }
}

// ==========================================
// MAIN XTOUCH ENGINE
// ==========================================

/**
 * X-Touch Compact controller interface.
 * Access faders, encoders, channel buttons, and special buttons through the
 * corresponding indexed properties initialized by the constructor.
 */
class XTouch {
    /**
     * Connect to the first matching X-Touch MIDI input and output.
     * @param {string} [deviceName='X-TOUCH COMPACT'] Substring used to find the MIDI ports.
     * @throws {Error} If a matching input or output port cannot be found.
     */
    constructor(deviceName = 'X-TOUCH COMPACT', options = {}) {
        const inputs = easymidi.getInputs();
        const outputs = easymidi.getOutputs();
        const inputName = inputs.find(i => i.includes(deviceName));
        const outputName = outputs.find(o => o.includes(deviceName));

        this.virtual = Boolean(options.virtual);
        if ((!inputName || !outputName) && !this.virtual) throw new Error("X-Touch not found.");

        /** @type {MidiInput} */
        this.input = this.virtual ? new EventEmitter() : new easymidi.Input(inputName);
        /** @type {MidiOutput} */
        this.output = this.virtual ? { send() {} } : new easymidi.Output(outputName);
        if (this.virtual) console.log('[X-Touch] Running in virtual mode');
        else console.log(`[X-Touch] API Bound to ${inputName}`);

        // Hardware Collections
        /** @type {Record<number, Fader>} Faders indexed from 1 to 9. */
        this.faders = {};
        /** @type {Record<number, Encoder>} Encoders indexed from 1 to 16. */
        this.encoders = {};
        /** @type {Record<number, Record<number, HardwareButton>>} Buttons indexed by channel, then button number. */
        this.chButtons = {};
        /** @type {Record<number, HardwareButton>} Special buttons indexed from 1 to 7. */
        this.special = {};

        // internal routing dictionaries
        /** @type {Record<number, NoteRoute>} */
        this._noteMap = {};
        /** @type {Record<number, ControlRoute>} */
        this._ccMap = {};

        this._buildHardware();
        this._routeMidi();
    }

    /** Build component instances and MIDI lookup maps. @returns {void} */
    _buildHardware() {
        // Faders
        for (const [nr, [cc, touchCC]] of Object.entries(MAP.FADERS)) {
            const faderNr = Number(nr);
            const f = new Fader(cc, touchCC, this.output);
            this.faders[faderNr] = f;
            this._ccMap[cc] = { type: 'fader', obj: f };
            this._ccMap[touchCC] = { type: 'touch', obj: f };
        }

        // Encoders
        for (const [nr, [cc, pushNote]] of Object.entries(MAP.ENCODERS)) {
            const encoderNr = Number(nr);
            const e = new Encoder(cc, pushNote, this.output);
            this.encoders[encoderNr] = e;
            this._ccMap[cc] = { type: 'encoder', obj: e };
            this._noteMap[pushNote] = { type: 'button', obj: e.button };
        }

        // Channel Buttons
        for (const [ch, notes] of Object.entries(MAP.CH_BUTTONS)) {
            const channelNr = Number(ch);
            this.chButtons[channelNr] = {};
            notes.forEach((note, index) => {
                const btnNr = index + 1;
                const b = new HardwareButton(note, this.output);
                this.chButtons[channelNr][btnNr] = b;
                this._noteMap[note] = { type: 'button', obj: b };
            });
        }

        // Special Buttons
        for (const [nr, note] of Object.entries(MAP.SPECIAL)) {
            const specialNr = Number(nr);
            const b = new HardwareButton(note, this.output);
            this.special[specialNr] = b;
            this._noteMap[note] = { type: 'button', obj: b };
        }
    }

    /** Connect incoming MIDI events to the mapped hardware components. @returns {void} */
    _routeMidi() {
        this.input.on('noteon', (msg) => {
            const route = this._noteMap[msg.note];
            if (!route) return;
            route.obj._handleDown();
        });

        this.input.on('noteoff', (msg) => {
            const route = this._noteMap[msg.note];
            if (!route) return;
            route.obj._handleUp();
        });

        this.input.on('cc', (msg) => {
            const route = this._ccMap[msg.controller];
            if (!route) return;
            if (route.type === 'fader') route.obj._handleMove(msg.value);
            if (route.type === 'encoder') route.obj._handleTurn(msg.value);
            if (route.type === 'touch') route.obj._handleTouch(msg.value > 0);
        });
    }

    /** Simulate a physical fader move or touch from the web emulator. */
    simulateFader(index, value) {
        const fader = this.faders[index];
        if (!fader) return false;
        fader._handleMove(Math.max(0, Math.min(127, Math.round(value))));
        return true;
    }

    /** Simulate a physical button press/release from the web emulator. */
    simulateButton(button, pressed) {
        if (!button) return false;
        if (pressed) button._handleDown();
        else button._handleUp();
        return true;
    }

    /** Simulate an encoder turn from the web emulator. */
    simulateEncoder(index, direction) {
        const encoder = this.encoders[index];
        if (!encoder) return false;
        const next = encoder.previousTurnValue === null
            ? (direction > 0 ? 64 : 63)
            : (encoder.previousTurnValue + (direction > 0 ? 1 : -1) + 128) % 128;
        encoder._handleTurn(next);
        return true;
    }
}

// ==========================================
// USAGE EXAMPLE / TESTER
// ==========================================
// if (require.main === module) {
//     const xt = new XTouch();

//     if(true) {
//         for (let i = 1; i <= 9; i++) {
//             let fader = xt.faders[i];
            
//             // Log the movement
//             fader.on('change', (val) => {
//                 console.log(`Fader ${i} moved: ${val}`);
//             });
            
//             // Snap back to 0 when finger is removed
//             fader.on('touch', (state) => {
//                 console.log(`Fader ${i} touched: ${state}`);
//                 if (state === false) { 
//                     fader.setValue(0); 
//                 }
//             });
            
//             fader.setValue(0); // Set physical motor on startup
//         }   
//     }

//     if(true) {
//         for (let i = 1; i <= 16; i++) {
//             let enc = xt.encoders[i];
//             enc.on('turn', (dir, raw) => console.log(`Encoder ${i} turned: ${dir > 0 ? 'Right' : 'Left'} (Raw: ${raw})`));
//             enc.button.on('raw_up', () => console.log(`Encoder ${i} Button: RAW_UP Click`));
//             enc.button.on('raw_down', () => console.log(`Encoder ${i} Button: RAW_DOWN Click`));
//             enc.button.on('hold', () => console.log(`Encoder ${i} Button: HOLD`));
//             enc.button.on('double', () => console.log(`Encoder ${i} Button: DOUBLE CLICK`));
//             enc.button.on('single', () => console.log(`Encoder ${i} Button: SINGLE CLICK`));
//             enc.setLedMode(2);
//             enc.setLedValue(64);
//         }
//     }

//     /** Wait for the requested number of milliseconds. @param {number} ms @returns {Promise<void>} */
//     const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

//     /**
//      * Turn on each channel button LED in sequence, then clear that channel.
//      * @returns {Promise<void>} Resolves when all LEDs have been walked.
//      * @throws {Error} Rejects if a configured button is missing or MIDI output fails.
//      */
//     async function testChannelButtonLeds() {
//         for (let ch = 1; ch <= 8; ch++) {
//             for (let btn = 1; btn <= 4; btn++) {
//                 const button = xt.chButtons[ch]?.[btn];
//                 if (!button) {
//                     throw new Error(`Missing X-Touch button mapping for channel ${ch}, button ${btn}.`);
//                 }
//                 button.setLed('on');
//                 await delay(250);
//             }
//             for (let btn = 1; btn <= 4; btn++) {
//                 const button = xt.chButtons[ch]?.[btn];
//                 if (!button) {
//                     throw new Error(`Missing X-Touch button mapping for channel ${ch}, button ${btn}.`);
//                 }
//                 button.setLed('off');
//             }
//         }
//     }

//     // Run with XTOUCH_TEST_BUTTON_LEDS=1 to walk every channel button LED.
//     if (process.env.XTOUCH_TEST_BUTTON_LEDS === '1') {
        
//     }

// // Test all Channel Buttons
//     for (let ch = 1; ch <= 8; ch++) {
//         for (let btn = 1; btn <= 4; btn++) {
//             xt.chButtons[ch][btn].on('raw_down', () => console.log(`CH ${ch} BTN ${btn}: Pressed`));
//             xt.chButtons[ch][btn].on('single', () => console.log(`CH ${ch} BTN ${btn}: SINGLE`));
//             xt.chButtons[ch][btn].on('hold', () => console.log(`CH ${ch} BTN ${btn}: HOLD`));
//         }
//     }

//     // Test all Special Buttons
//     for (let i = 1; i <= 7; i++) {
//         xt.special[i].on('raw_down', () => console.log(`SPECIAL ${i}: Pressed`));
//         xt.special[i].on('double', () => console.log(`SPECIAL ${i}: DOUBLE`));
//     }

//     // Run test for Special Button 1
//     xt.special[1].on('single', () => {
//         testChannelButtonLeds().catch(err => console.error('Button LED test failed:', err));
//     })
// }

module.exports = XTouch;
