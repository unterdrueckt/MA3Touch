// @ts-check

const easymidi = require("easymidi");
const EventEmitter = require("events");

// easymidi channels are zero-based: 0 is MIDI channel 1, 1 is channel 2, etc.
const RX_CHANNEL = 0;
const TX_CHANNEL = 1;

/** @typedef {import('easymidi').Input} MidiInput */
/** @typedef {import('easymidi').Output} MidiOutput */
/** @typedef {'off' | 'on' | 'blink' | boolean} LedMode */
/** @typedef {0 | 1 | 2 | 3 | 4} EncoderLedMode */
/** @typedef {boolean | number} StatusLedValue */
/** @typedef {{ type: 'button', obj: HardwareButton }} NoteRoute */
/** @typedef {{ type: 'fader', obj: Fader } | { type: 'encoder', obj: Encoder } | { type: 'touch', obj: Fader }} ControlRoute */

// ==========================================
// CONFIGURATION MAPPING
// Update these IDs based on your specific X-Touch Editor setup
// ==========================================
const MAP = {
  // [CC, TouchCC]
  FADERS: {
    1: [1, 101],
    2: [2, 102],
    3: [3, 103],
    4: [4, 104],
    5: [5, 105],
    6: [6, 106],
    7: [7, 107],
    8: [8, 108],
    9: [9, 109], // MAIN
  },
  // [ModeCC, RingValueCC, PushNote]
  ENCODERS: {
    1: [10, 26, 0],
    2: [11, 27, 1],
    3: [12, 28, 2],
    4: [13, 29, 3],
    5: [14, 30, 4],
    6: [15, 31, 5],
    7: [16, 32, 6],
    8: [17, 33, 7],
    9: [18, 34, 8],
    10: [19, 35, 9],
    11: [20, 36, 10],
    12: [21, 37, 11],
    13: [22, 38, 12],
    14: [23, 39, 13],
    15: [24, 40, 14],
    16: [25, 41, 15],
  },
  // Input notes for channel buttons [Note1, Note2, Note3, Note4]
  CH_BUTTONS: {
    1: [40, 32, 24, 16],
    2: [41, 33, 25, 17],
    3: [42, 34, 26, 18],
    4: [43, 35, 27, 19],
    5: [44, 36, 28, 20],
    6: [45, 37, 29, 21],
    7: [46, 38, 30, 22],
    8: [47, 39, 31, 23],
  },
  // LED output notes by channel, ordered as buttons 1–4.
  CH_BUTTON_LED_NOTES: {
    1: [24, 16, 8, 0],
    2: [25, 17, 9, 1],
    3: [26, 18, 10, 2],
    4: [27, 19, 11, 3],
    5: [28, 20, 12, 4],
    6: [29, 21, 13, 5],
    7: [30, 22, 14, 6],
    8: [31, 23, 15, 7],
  },
  // Special Buttons [Note]
  SPECIAL: {
    1: 48, // MA/Main
    2: 49, // Prev
    3: 50, // Next
    4: 51, // Loop/ESC
    5: 52, // Record/Store
    6: 53, // Stop/Clear
    7: 54, // Play/FULL
  },
  // Separate output-note map: MA-Shift uses note 0; the other six keys use 33–38.
  SPECIAL_LED_NOTES: {
    1: 33,
    2: 34,
    3: 35,
    4: 36,
    5: 37,
    6: 38,
    7: 39,
  },
  STATUS_LEDS: {
    1: 42,
    2: 43,
  },
};

// ==========================================
// COMPONENT CLASSES
// ==========================================

/**
 * MIDI button with immediate single-click, double-click, triple-click, hold,
 * and LED handling. Events: `raw_down`, `raw_up`, `hold`, `single`, `double`, and `triple`.
 * `single` fires on every short release without waiting for the double-click window;
 * `double` and `triple` are additional events on the second and third short releases.
 */
class HardwareButton extends EventEmitter {
  /**
   * Create a button wrapper for a MIDI note.
   * @param {number} note MIDI input note number used by this button.
   * @param {MidiOutput} midiOutput MIDI output used to control the button LED.
   * @param {number | null} [ledNote=note] Output note for the LED (0–38). Use null for buttons without a controllable button LED.
   */
  constructor(note, midiOutput, ledNote = note) {
    super();
    this.note = note;
    this.ledNote = ledNote;
    this.output = midiOutput;
    /** @type {LedMode} Requested LED state, restored after each release. */
    this.ledMode = "off";
    this.autoResend = true;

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
   * Set and remember the button LED state. Button LEDs are sent on MIDI notes
   * 0–38 with velocity 0 = off, 1 = on, and 2 = blinking. The state is resent
   * after release because the hardware may turn the LED off while pressed.
   * @param {LedMode} mode `off`, `on`, `blink`, or a boolean (`true` means on).
   * @returns {void}
   */
  setLed(mode) {
    this.ledMode = mode;
    this._sendLedState();
  }

  /** Enable or disable automatic LED restoration after button presses/releases. @param {boolean} enabled @returns {void} */
  setAutoResend(enabled) {
    this.autoResend = Boolean(enabled);
  }

  /** Send the currently remembered LED state to the controller. @returns {void} */
  _sendLedState() {
    if (this.ledNote === null) return;
    let velocity = 1;
    if (this.ledMode === "on" || this.ledMode === true) velocity = 2;
    else if (this.ledMode === "blink") velocity = 3;
    this.output.send("noteon", {
      note: this.ledNote,
      velocity,
      channel: TX_CHANNEL,
    });
  }

  /** Process a MIDI button press. @returns {void} */
  _handleDown() {
    this.state = true;
    this.pressStartedAt = Date.now();
    this.emit("raw_down");

    this.isHeld = false;

    if (this.holdTimer) clearTimeout(this.holdTimer);

    this.holdTimer = setTimeout(() => {
      this.isHeld = true;
      this.clickCount = 0;
      if (this.clickTimer) clearTimeout(this.clickTimer);
      this.clickTimer = null;
      this.emit("hold");
    }, this.LONG_PRESS_TIME);
  }

  /** Process a MIDI button release. @returns {void} */
  _handleUp() {
    // Ignore duplicate or unmatched release messages.
    if (!this.state) return;

    const pressDuration =
      this.pressStartedAt === null ? 0 : Date.now() - this.pressStartedAt;

    this.state = false;
    this.pressStartedAt = null;
    this.emit("raw_up");
    if (this.autoResend && this.ledMode !== "off") {
        setTimeout(() => {
            this._sendLedState();
        }, 100);
    }

    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;

    const wasLongPress = this.isHeld || pressDuration >= this.LONG_PRESS_TIME;
    if (wasLongPress) {
      // The timer may not have run yet if the event loop was busy.
      if (!this.isHeld) this.emit("hold");
      this.isHeld = false;
      this.clickCount = 0;
      if (this.clickTimer) clearTimeout(this.clickTimer);
      this.clickTimer = null;
      return;
    }

    // Fire immediately on release; do not wait to see whether this becomes
    // a double click.
    this.emit("single");

    this.clickCount++;
    if (this.clickCount === 2) this.emit("double");
    if (this.clickCount === 3) {
      this.emit("triple");
      this.clickCount = 0;
    }

    if (this.clickTimer) clearTimeout(this.clickTimer);
    if (this.clickCount > 0) {
      this.clickTimer = setTimeout(() => {
        this.clickCount = 0;
        this.clickTimer = null;
      }, this.DOUBLE_CLICK_TIME);
    } else {
      this.clickTimer = null;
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
      this.output.send("cc", {
        controller: this.cc,
        value: safeVal,
        channel: TX_CHANNEL,
      });
      this.currentValue = safeVal;
    }
  }

  /** @returns {number} Most recently received or commanded fader value. */
  getValue() {
    return this.currentValue;
  }
  /** @returns {boolean} Whether the fader is currently touched. */
  isTouched() {
    return this.touched;
  }

  /** Update touch state and emit the `touch` event. @param {boolean} state @returns {void} */
  _handleTouch(state) {
    this.touched = state;
    this.emit("touch", state);
  }

  /** Update position and emit the `change` event. @param {number} val MIDI value from 0 to 127. @returns {void} */
  _handleMove(val) {
    this.currentValue = val;
    this.emit("change", val);
  }
}

/**
 * Rotary encoder with a push button and LED ring. Emits `turn` (direction: -1 or 1, raw value).
 * Encoder CCs 10–25 select ring mode (0 = Single, 1 = Pan, 2 = Fan, 3 = Spread,
 * 4 = Trim). Ring values are remotely controlled on CCs 26–41: 0 = all off,
 * 1–13 = LEDs on from left to right, 14–26 = LEDs blinking from left to right,
 * 27 = all on, and 28 = all blinking.
 */
class Encoder extends EventEmitter {
  /**
   * Create a rotary encoder wrapper.
   * @param {number} cc MIDI CC used for encoder movement and ring mode (10–25).
   * @param {number} ledCC Separate ring value CC (26–41).
   * @param {number} pushNote MIDI note used by the encoder push button.
   * @param {MidiOutput} midiOutput MIDI output used for LED feedback.
   */
  constructor(cc, ledCC, pushNote, midiOutput) {
    super();
    this.cc = cc;
    /** MIDI CC used to remotely set the ring LEDs (26–41), separate from mode CC. */
    this.ledCC = ledCC;
    this.output = midiOutput;
    this.button = new HardwareButton(pushNote, midiOutput, null);
    this.currentLedValue = 0;
    /** @type {EncoderLedMode} Ring mode: 0 = Single, 1 = Pan, 2 = Fan, 3 = Spread, 4 = Trim. */
    this.currentLedMode = 0;
    /** Raw ring command currently sent on `ledCC` (0–28). */
    this.currentRingCommand = 0;
    this.autoResend = true;
    /** @type {number | null} */
    this.previousTurnValue = null;
  }

  /**
   * Set the ring mode on this encoder's mode CC (10–25): 0 = Single,
   * 1 = Pan, 2 = Fan, 3 = Spread, 4 = Trim. The ring value is sent on a
   * separate CC (`ledCC`, 26–41).
   * @param {EncoderLedMode} modeIndex
   * @returns {void}
   */
  setLedMode(modeIndex) {
    /** @type {EncoderLedMode} */
    this.currentLedMode = Math.max(0, Math.min(4, modeIndex));
    this.output.send("cc", {
      controller: this.cc,
      value: this.currentLedMode,
      channel: TX_CHANNEL,
    });
    this.output.send("cc", {
      controller: this.ledCC,
      value: this.currentRingCommand,
      channel: TX_CHANNEL,
    });
  }

  /** Enable or disable automatic ring restoration after encoder turns. @param {boolean} enabled @returns {void} */
  setAutoResend(enabled) {
    this.autoResend = Boolean(enabled);
  }

  /** Send a normalized encoder value (0–100) as MIDI 0–127 on this encoder's CC. @param {number} val @returns {void} */
  setEncValue(val) {
    const percent = Math.max(0, Math.min(100, val));
    const midiValue = Math.round((percent / 100) * 127);
    this.output.send("cc", {
      controller: this.cc,
      value: midiValue,
      channel: RX_CHANNEL,
    });
  }

  /**
   * Set the ring using a percentage from 0 to 100. Solid levels map to
   * commands 1–13; blinking levels map to 14–26. Zero always turns the ring
   * off. Set `all` to use 27 (all on) or 28 (all blinking). The ring value
   * is sent on this encoder's separate ring CC (`ledCC`, 26–41).
   * @param {number} val
   * @param {boolean} [blinking=false] Blink the selected number of LEDs.
   * @param {boolean} [all=false] Set the whole ring on or blinking.
   * @returns {void}
   */
  setLedValue(val, blinking = false, all = false) {
    const percent = Math.max(0, Math.min(100, val));
    let ringValue = 0;
    if (all) {
      ringValue = blinking ? 28 : 27;
    } else if (percent > 0) {
      const steps = Math.max(1, Math.round((percent / 100) * 13));
      ringValue = blinking ? steps + 13 : steps;
    }

    this.setLedValueRaw(ringValue);
    this.currentLedValue = all ? 100 : percent;
  }

  /**
   * Send a raw ring command from 0 to 28 on this encoder's separate ring CC
   * (`ledCC`, 26–41): 0 = all off,
   * 1–13 = solid LEDs left to right, 14–26 = blinking LEDs left to right,
   * 27 = all on, and 28 = all blinking.
   * @param {number} val Ring command, clamped to 0–28.
   * @returns {void}
   */
  setLedValueRaw(val) {
    this.setLedRing(val);
  }

  /** Send a raw 0–28 command on the separate ring CC (`ledCC`). @param {number} value @returns {void} */
  setLedRing(value) {
    this.currentRingCommand = Math.max(0, Math.min(28, Math.round(value)));
    if (this.currentRingCommand === 0) this.currentLedValue = 0;
    else if (this.currentRingCommand <= 13)
      this.currentLedValue = (this.currentRingCommand / 13) * 100;
    else if (this.currentRingCommand <= 26)
      this.currentLedValue = ((this.currentRingCommand - 13) / 13) * 100;
    else this.currentLedValue = 100;
    this.output.send("cc", {
      controller: this.ledCC,
      value: this.currentRingCommand,
      channel: TX_CHANNEL,
    });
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
    else if (val > previous || (val === previous && previous === 127))
      direction = 1;

    if (direction === 0) return;
    this.emit("turn", direction, val);
    // Restore the requested ring value after the encoder is used.
    if (this.autoResend) {
      this.output.send("cc", {
        controller: this.ledCC,
        value: this.currentRingCommand,
        channel: TX_CHANNEL,
      });
    }
  }
}

/**
 * One of the two X-Touch Compact status LEDs, controlled by CC42 or CC43.
 * Values 0–63 turn the LED off; values 64–127 turn it on.
 */
class StatusLed {
  /** @param {number} cc Status LED CC (42 or 43). @param {MidiOutput} midiOutput MIDI output. */
  constructor(cc, midiOutput) {
    this.cc = cc;
    this.output = midiOutput;
    this.isOn = false;
  }

  /**
   * Set the status LED. A boolean is accepted, or a MIDI value where 0–63 is
   * off and 64–127 is on.
   * @param {StatusLedValue} value
   * @returns {void}
   */
  setLed(value) {
    this.isOn = typeof value === "boolean" ? value : value >= 64;
    this.output.send("cc", {
      controller: this.cc,
      value: this.isOn ? 127 : 0,
      channel: TX_CHANNEL,
    });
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
  constructor(deviceName = "X-TOUCH COMPACT", options = {}) {
    const inputs = easymidi.getInputs();
    const outputs = easymidi.getOutputs();
    const inputName = inputs.find((i) => i.includes(deviceName));
    const outputName = outputs.find((o) => o.includes(deviceName));

    this.virtual = Boolean(options.virtual);
    if ((!inputName || !outputName) && !this.virtual)
      throw new Error("X-Touch not found.");

    /** @type {MidiInput} */
    this.input = this.virtual
      ? new EventEmitter()
      : new easymidi.Input(inputName);
    /** @type {MidiOutput} */
    this.output = this.virtual
      ? { send() {} }
      : new easymidi.Output(outputName);
    if (this.virtual) console.log("[X-Touch] Running in virtual mode");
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
    /** @type {Record<number, StatusLed>} Status LEDs indexed from 1 to 2 (CC42 and CC43). */
    this.statusLeds = {};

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
      this._ccMap[cc] = { type: "fader", obj: f };
      this._ccMap[touchCC] = { type: "touch", obj: f };
    }

    // Encoders
    for (const [nr, [cc, ledCC, pushNote]] of Object.entries(MAP.ENCODERS)) {
      const encoderNr = Number(nr);
      const e = new Encoder(cc, ledCC, pushNote, this.output);
      this.encoders[encoderNr] = e;
      this._ccMap[cc] = { type: "encoder", obj: e };
      // Encoder push buttons have input notes, but their LEDs are the CC rings.
      this._noteMap[pushNote] = { type: "button", obj: e.button };

      // Establish a known single-ring mode; setLedMode also sends the default all-off ring value.
      e.setLedValue(0);
      e.setEncValue(0);
      e.setLedMode(0);
    }

    // Channel Buttons
    for (const [ch, notes] of Object.entries(MAP.CH_BUTTONS)) {
      const channelNr = Number(ch);
      this.chButtons[channelNr] = {};
      notes.forEach((note, index) => {
        const btnNr = index + 1;
        const ledNote = MAP.CH_BUTTON_LED_NOTES[channelNr][index];
        const b = new HardwareButton(note, this.output, ledNote);
        this.chButtons[channelNr][btnNr] = b;
        this._noteMap[note] = { type: "button", obj: b };
      });
    }

    // Special Buttons
    for (const [nr, note] of Object.entries(MAP.SPECIAL)) {
      const specialNr = Number(nr);
      const b = new HardwareButton(
        note,
        this.output,
        MAP.SPECIAL_LED_NOTES[specialNr],
      );
      this.special[specialNr] = b;
      this._noteMap[note] = { type: "button", obj: b };
    }

    for (const [nr, cc] of Object.entries(MAP.STATUS_LEDS)) {
      this.statusLeds[Number(nr)] = new StatusLed(cc, this.output);
    }
  }

  /** Connect incoming MIDI events to the mapped hardware components. @returns {void} */
  _routeMidi() {
    this.input.on("noteon", (msg) => {
      if (msg.channel !== RX_CHANNEL) return;
      const route = this._noteMap[msg.note];
      if (!route) return;
      route.obj._handleDown();
    });

    this.input.on("noteoff", (msg) => {
      if (msg.channel !== RX_CHANNEL) return;
      const route = this._noteMap[msg.note];
      if (!route) return;
      route.obj._handleUp();
    });

    this.input.on("cc", (msg) => {
      if (msg.channel !== RX_CHANNEL) return;
      const route = this._ccMap[msg.controller];
      if (!route) return;
      if (route.type === "fader") route.obj._handleMove(msg.value);
      if (route.type === "encoder") route.obj._handleTurn(msg.value);
      if (route.type === "touch") route.obj._handleTouch(msg.value > 0);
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
    const next =
      encoder.previousTurnValue === null
        ? direction > 0
          ? 64
          : 63
        : (encoder.previousTurnValue + (direction > 0 ? 1 : -1) + 128) % 128;
    encoder._handleTurn(next);
    return true;
  }
}

module.exports = XTouch;
